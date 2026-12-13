import type { ImagesOptions, Provider } from '@earendil-works/pi-ai'
import type { QueueImageInput } from '../api/fal-queue-image-generation.js'
import type { ImageQueueWaitOptions } from '../api/fal-queue-images.js'
import type { ImageClientCredentials, ImageGenerationClient } from './image-adapter.js'
import { envApiKeyAuth } from '@earendil-works/pi-ai'
import { queuedImages } from '../api/fal-queue-image-generation.js'
import { imageUsage } from '../api/image-usage.js'
import { FAL_QUEUE_IMAGE_MODELS } from './fal-ai.models.js'
import { imageAdapter } from './image-adapter.js'

export interface FalImageProviderOptions extends Omit<ImageQueueWaitOptions, 'signal'> {
  id?: string
  baseUrl?: string
  mediaOrigins?: readonly string[]
}

const api = 'fal-image-queue'

function imageSize(options?: ImagesOptions): { width: number, height: number } | undefined {
  let { size, aspectRatio } = options ?? {}
  if (aspectRatio === 'auto')
    aspectRatio = undefined
  if (!size && !aspectRatio)
    return
  size ??= '1K'
  if (size !== '1K' && size !== '2K')
    throw new Error('FLUX.2 size must be 1K or 2K')
  const ratio = /^(\d{1,3}):(\d{1,3})$/.exec(aspectRatio ?? '1:1')
  if (!ratio || Number(ratio[1]) === 0 || Number(ratio[2]) === 0)
    throw new Error('FLUX.2 aspect ratio must be a positive width:height ratio')
  const width = Number(ratio[1])
  const height = Number(ratio[2])
  const pixels = size === '1K'
    ? 1024
    : 2048
  const scale = pixels / Math.max(width, height)
  const dimensions = {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  }
  if (Math.min(dimensions.width, dimensions.height) < 512)
    throw new Error('FLUX.2 image dimensions must be between 512 and 2048 pixels')
  return dimensions
}

function falPayload({ prompt, references }: QueueImageInput, options?: ImagesOptions): Record<string, unknown> {
  const size = imageSize(options)
  return {
    prompt,
    num_images: 1,
    ...(size
      ? { image_size: size }
      : {}),
    ...(references.length
      ? { image_urls: references }
      : {}),
  }
}

function falMediaUrl(url: URL): boolean {
  return url.protocol === 'https:' && !url.port
    && (url.hostname === 'fal.media' || url.hostname.endsWith('.fal.media'))
}

function falAdapter(config: FalImageProviderOptions): ReturnType<typeof imageAdapter> {
  const id = config.id ?? FAL_QUEUE_IMAGE_MODELS[0].provider
  const baseUrl = config.baseUrl ?? FAL_QUEUE_IMAGE_MODELS[0].baseUrl
  const models = FAL_QUEUE_IMAGE_MODELS.map(model => ({ ...model, provider: id, baseUrl }))
  return imageAdapter({
    id,
    name: 'fal.ai Image Queue',
    baseUrl,
    auth: {
      apiKey: envApiKeyAuth('fal.ai API key', ['FAL_KEY']),
    },
    models,
  }, api, queuedImages({
    ...config,
    authorization: 'Key',
    allowMediaUrl: config.mediaOrigins === undefined
      ? falMediaUrl
      : undefined,
    payload: falPayload,
    usage: (_, model, headers) => {
      const units = headers?.get('x-fal-billable-units')
      if (model.id === 'fal-ai/flux-2' && /^https:\/\/queue\.fal\.run\/?$/.test(model.baseUrl)
        && units && /^\d+(?:\.\d+)?$/.test(units) && Number.isFinite(Number(units))) {
        return imageUsage(0, Number(units) * 0.012)
      }
    },
  }))
}

export function createFalImageProvider(config: FalImageProviderOptions = {}): Provider {
  return falAdapter(config).provider()
}

export function createFalImageClient(config: FalImageProviderOptions & ImageClientCredentials): ImageGenerationClient {
  return falAdapter(config).client(config)
}

export type { FalVideoQueueTicket } from '../api/fal-queue.js'
export type { FalVideoClientOptions, FalWanTextToVideoInput } from '../api/fal-video.js'
export { createFalVideoClient } from '../api/fal-video.js'
