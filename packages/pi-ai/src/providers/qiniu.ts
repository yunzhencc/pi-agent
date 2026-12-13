import type { ImageModel, ImagesOptions, Provider } from '@earendil-works/pi-ai'
import type { QueueImageInput } from '../api/fal-queue-image-generation.js'
import type { ImageQueueImage, ImageQueueTicket, ImageQueueWaitOptions } from '../api/fal-queue-images.js'
import type { VideoQueueStatus } from '../api/video-queue.js'
import type { GenerateImagesRequest, ImageClientCredentials, ImageGenerationClient } from './image-adapter.js'
import { envApiKeyAuth } from '@earendil-works/pi-ai'
import { imageQueueOperations, imageUrls, queuedImages } from '../api/fal-queue-image-generation.js'
import { qiniuImageUsage } from '../api/qiniu-image-usage.js'
import { queueEndpoint } from '../api/qiniu-queue.js'
import { imageAdapter } from './image-adapter.js'
import { QINIU_QUEUE_IMAGE_MODELS } from './qiniu.models.js'

export interface QiniuImageProviderOptions extends Omit<ImageQueueWaitOptions, 'signal'> {
  id?: string
  baseUrl?: string
  mediaOrigins?: readonly string[]
}

export type QiniuKlingImageSettings
  = | { mode: 'single', count: number }
    | { mode: 'series', count: number | 'auto' }

export interface QiniuGenerateImagesRequest extends GenerateImagesRequest {
  kling?: QiniuKlingImageSettings
}

const api = 'qiniu-image-queue'
const klingImageModel = 'kling/kling-image-4.0'

function gptImageSize(options?: ImagesOptions): { width: number, height: number } | undefined {
  const { size, aspectRatio } = options ?? {}
  if (!size && (!aspectRatio || aspectRatio === 'auto'))
    return
  const longEdge = { '1K': 1024, '2K': 2048, '4K': 3840 }[size ?? '1K']
  if (!longEdge)
    throw new Error('Qiniu image resolution must be 1K, 2K or 4K')
  const ratio = /^(\d{1,3}):(\d{1,3})$/.exec(aspectRatio && aspectRatio !== 'auto'
    ? aspectRatio
    : '1:1')
  const width = Number(ratio?.[1])
  const height = Number(ratio?.[2])
  const longest = Math.max(width, height)
  if (!ratio || Math.min(width, height) <= 0 || longest > 3 * Math.min(width, height))
    throw new Error('Qiniu GPT Image aspect ratio must be between 1:3 and 3:1')
  const scale = Math.min(longEdge / longest, Math.sqrt(8_294_400 / (width * height)))
  const dimensions = { width: Math.floor(width * scale / 16) * 16, height: Math.floor(height * scale / 16) * 16 }
  if (dimensions.width * dimensions.height < 655_360) {
    const minimumScale = Math.sqrt(655_360 / (width * height))
    dimensions.width = Math.ceil(width * minimumScale / 16) * 16
    dimensions.height = Math.ceil(height * minimumScale / 16) * 16
  }
  return {
    width: Math.max(dimensions.width, Math.ceil(dimensions.height / 48) * 16),
    height: Math.max(dimensions.height, Math.ceil(dimensions.width / 48) * 16),
  }
}

function imageRoutes(modelId: string, edit: boolean): { route: string, requestRoute: string } | undefined {
  if (modelId === klingImageModel) {
    const route = edit ? 'kling/v4/image-to-image' : 'kling/v4/text-to-image'
    return { route, requestRoute: route }
  }
  const variant = /^(openai\/gpt-image-2\.[56])-(flare|sunburst)$/.exec(modelId)
  if (variant)
    return { route: `${variant[1]}/${variant[2]}/${edit ? 'edit' : 'text-to-image'}`, requestRoute: variant[1] }
}

function imagePayload({ prompt, references }: QueueImageInput, options: ImagesOptions | undefined, fixedResolution: boolean): Record<string, unknown> {
  const resolution = options?.size
  if (fixedResolution && resolution !== undefined && resolution !== '1K')
    throw new Error('Qiniu Gemini 3.1 Flash Lite only supports 1K')
  if (resolution !== undefined && !['1K', '2K', '4K'].includes(resolution))
    throw new Error('Qiniu image resolution must be 1K, 2K or 4K')
  return {
    prompt,
    num_images: 1,
    ...(options?.aspectRatio
      ? { aspect_ratio: options?.aspectRatio }
      : {}),
    ...(resolution && !fixedResolution
      ? { resolution }
      : {}),
    ...(references.length
      ? { image_urls: references }
      : {}),
  }
}

function klingImageCount(settings: QiniuKlingImageSettings | undefined): Record<string, unknown> {
  if (settings === undefined)
    return { num_images: 1 }
  const { mode, count } = settings
  if (mode === 'series' && (count === 'auto' || (Number.isInteger(count) && count >= 2 && count <= 10)))
    return { result_type: 'series', series_amount: count }
  if (mode === 'single' && Number.isInteger(count) && count >= 1 && count <= 9)
    return { result_type: 'single', num_images: count }
  throw new Error('Kling Image 4.0 count must be an integer from 1 to 9 for single mode or 2 to 10 or auto for series mode')
}

function klingImagePayload({ prompt, references }: QueueImageInput, options: ImagesOptions | undefined, settings: QiniuKlingImageSettings | undefined): Record<string, unknown> {
  const resolution = options?.size?.toUpperCase()
  if (resolution !== undefined && !['2K', '4K', '8K'].includes(resolution))
    throw new Error('Kling Image 4.0 resolution must be 2K, 4K or 8K')
  if (references.length > 10 || references.some(reference => reference.startsWith('data:')))
    throw new Error('Kling Image 4.0 accepts at most 10 reference images via public HTTP or HTTPS URLs')
  return {
    prompt,
    ...klingImageCount(settings),
    resolution,
    aspect_ratio: options?.aspectRatio,
    ...(references.length && { image_urls: references }),
  }
}

function qiniuModels(config: QiniuImageProviderOptions): ImageModel<'qiniu-image-queue'>[] {
  const id = config.id ?? QINIU_QUEUE_IMAGE_MODELS[0].provider
  const endpoint = queueEndpoint(config.baseUrl)
  return QINIU_QUEUE_IMAGE_MODELS.map(model => ({
    ...model,
    provider: id,
    baseUrl: endpoint.href,
  }))
}

function qiniuQueueConfig(config: QiniuImageProviderOptions): Parameters<typeof queuedImages<QiniuGenerateImagesRequest>>[0] {
  const endpoint = queueEndpoint(config.baseUrl)
  return {
    ...config,
    authorization: modelId => modelId === klingImageModel
      ? 'Key'
      : 'Bearer',
    usage: (response, model) => qiniuImageUsage(response, model.id, model.baseUrl),
    mediaOrigins: config.mediaOrigins ?? [
      endpoint.origin,
      'https://aitoken-image.qnaigc.com',
      'https://aitoken-video.qnaigc.com',
    ],
    routes: imageRoutes,
    payload: (input, options, model, request) => {
      if (model.id === klingImageModel)
        return klingImagePayload(input, options, request.kling)
      if (request.kling !== undefined)
        throw new Error('Kling image settings require the Kling Image 4.0 model')
      if (!model.id.startsWith('openai/gpt-image-'))
        return imagePayload(input, options, model.id === 'google/nano-banana-2-lite')
      const size = gptImageSize(options)
      return {
        prompt: input.prompt,
        num_images: 1,
        ...(size
          ? { image_size: size }
          : {}),
        ...(input.references.length
          ? { image_urls: input.references }
          : {}),
      }
    },
  }
}

function qiniuAdapter(config: QiniuImageProviderOptions): ReturnType<typeof imageAdapter<QiniuGenerateImagesRequest>> {
  return imageAdapter<QiniuGenerateImagesRequest>({
    id: config.id ?? QINIU_QUEUE_IMAGE_MODELS[0].provider,
    name: 'Qiniu Image Queue',
    baseUrl: queueEndpoint(config.baseUrl).href,
    auth: {
      apiKey: envApiKeyAuth('Qiniu API key', ['QINIU_API_KEY']),
    },
    models: qiniuModels(config),
  }, api, queuedImages<QiniuGenerateImagesRequest>(qiniuQueueConfig(config)))
}

interface QiniuImageQueueClient {
  submit: (request: QiniuGenerateImagesRequest, signal?: AbortSignal) => Promise<ImageQueueTicket>
  getStatus: (ticket: ImageQueueTicket, signal?: AbortSignal) => Promise<VideoQueueStatus>
  getResult: (ticket: ImageQueueTicket, signal?: AbortSignal) => Promise<string[]>
  downloadImage: (url: string, signal?: AbortSignal) => Promise<ImageQueueImage>
}

export function createQiniuImageQueueClient(config: QiniuImageProviderOptions & ImageClientCredentials, modelId: string): QiniuImageQueueClient {
  const model = qiniuModels(config).find(item => item.id === modelId)
  if (!model)
    throw new Error(`Unknown image model: ${modelId}`)
  const operations = (options?: { signal?: AbortSignal, size?: string, aspectRatio?: string }): ReturnType<typeof imageQueueOperations<QiniuGenerateImagesRequest>> => imageQueueOperations(
    qiniuQueueConfig(config),
    model,
    { apiKey: config.apiKey, fetch: config.fetch, ...options },
  )
  return {
    submit: (request: QiniuGenerateImagesRequest, signal?: AbortSignal) => operations({ signal, size: request.size, aspectRatio: request.aspectRatio }).submit(request),
    getStatus: (ticket: ImageQueueTicket, signal?: AbortSignal) => operations().getStatus(ticket, signal),
    async getResult(ticket: ImageQueueTicket, signal?: AbortSignal) {
      return imageUrls(await operations().getResult(ticket, signal))
    },
    downloadImage: (url: string, signal?: AbortSignal) => operations().downloadImage(url, signal),
  }
}

export function createQiniuImageProvider(config: QiniuImageProviderOptions = {}): Provider {
  return qiniuAdapter(config).provider()
}

export function createQiniuImageClient(config: QiniuImageProviderOptions & ImageClientCredentials): ImageGenerationClient<QiniuGenerateImagesRequest> {
  return qiniuAdapter(config).client(config)
}

export type { QiniuKling26VideoInput, QiniuKlingO1VideoInput, QiniuKlingVideoInput, QiniuSeedance25FlashVideoInput, QiniuVideoClientOptions, QiniuWanVideoInput, QiniuWanVideoModel, QiniuWanVideoReference } from '../api/qiniu-video.js'
export { createQiniuVideoClient, qiniuSeedance25FlashModel } from '../api/qiniu-video.js'

export { QINIU_CHAT_MODELS } from './qiniu.models.js'
