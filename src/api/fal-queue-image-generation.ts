import type { ImageApi, ImageModel, ImagesOptions } from '@earendil-works/pi-ai'
import type { ImageQueueClient, ImageQueueOptions, ImageQueueTicket, ImageQueueWaitOptions } from './fal-queue-images.js'
import type { ImageGenerationRequest } from './image-input.js'
import type { ImageGenerationResult, ImageUsage } from './image-usage.js'
import { createImageQueueClient } from './fal-queue-images.js'
import { imageReferences } from './image-input.js'

export interface QueueImageInput {
  prompt: string
  references: string[]
}

export function imageUrls(value: unknown): string[] {
  if (!value || typeof value !== 'object' || !('images' in value) || !Array.isArray(value.images) || !value.images.length)
    throw new Error('Image queue did not return images')
  return value.images.map((image: unknown) => {
    if (!image || typeof image !== 'object' || !('url' in image) || typeof image.url !== 'string')
      throw new Error('Image queue returned an invalid image URL')
    return image.url
  })
}

type QueueImagesConfig<Request> = Omit<ImageQueueWaitOptions, 'signal'> & Pick<ImageQueueOptions, 'mediaOrigins' | 'allowMediaUrl'> & {
  authorization: 'Bearer' | 'Key' | ((modelId: string) => 'Bearer' | 'Key')
  usage?: (response: unknown, model: ImageModel<ImageApi>, headers: Headers | undefined) => ImageUsage | undefined
  payload: (input: QueueImageInput, options: ImagesOptions | undefined, model: ImageModel<ImageApi>, request: Request) => Record<string, unknown>
  routes?: (modelId: string, edit: boolean) => { route: string, requestRoute: string } | undefined
}

function imageQueue(config: Pick<QueueImagesConfig<never>, 'authorization' | 'mediaOrigins' | 'allowMediaUrl'>, model: ImageModel<ImageApi>, options: ImagesOptions | undefined, onResultHeaders?: (headers: Headers) => void): ReturnType<typeof createImageQueueClient> {
  if (!options?.apiKey?.trim())
    throw new Error('Image queue API key is required')
  const headers = new Headers()
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value !== null)
      headers.set(name, value)
  }
  const authorization = typeof config.authorization === 'function'
    ? config.authorization(model.id)
    : config.authorization
  headers.set('authorization', `${authorization} ${options.apiKey.trim()}`)
  const onResponse = options.onResponse
  return createImageQueueClient({
    baseUrl: model.baseUrl,
    fetch: options.fetch,
    headers,
    mediaOrigins: config.mediaOrigins,
    allowMediaUrl: config.allowMediaUrl,
    onResponse: onResponse
      ? response => onResponse({
        status: response.status,
        headers: Object.fromEntries(response.headers),
      }, model)
      : undefined,
  }, onResultHeaders)
}

function imageSubmission<Request extends ImageGenerationRequest>(config: QueueImagesConfig<Request>, model: ImageModel<ImageApi>, request: Request, options: ImagesOptions | undefined): { route: string, requestRoute: string, payload: Record<string, unknown> } {
  const input = {
    prompt: request.prompt,
    references: imageReferences(request),
  }
  const edit = input.references.length > 0
  const { route, requestRoute } = config.routes?.(model.id, edit) ?? {
    route: edit
      ? `${model.id}/edit`
      : model.id,
    requestRoute: model.id,
  }
  return {
    route,
    requestRoute,
    payload: config.payload(input, options, model, request),
  }
}

interface ImageQueueOperations<Request> extends Pick<ReturnType<typeof createImageQueueClient>, 'getStatus' | 'getResult'>, Pick<ImageQueueClient, 'downloadImage'> {
  submit: (request: Request) => Promise<ImageQueueTicket>
}

export function imageQueueOperations<Request extends ImageGenerationRequest>(config: QueueImagesConfig<Request>, model: ImageModel<ImageApi>, options: ImagesOptions): ImageQueueOperations<Request> {
  const queue = imageQueue(config, model, options)
  return {
    submit(request: Request) {
      const { route, requestRoute, payload } = imageSubmission(config, model, request, options)
      return queue.submit(route, payload, { requestRoute, signal: options.signal })
    },
    getStatus: queue.getStatus,
    getResult: queue.getResult,
    downloadImage: queue.downloadImage,
  }
}

export function queuedImages<Request extends ImageGenerationRequest = ImageGenerationRequest>(config: QueueImagesConfig<Request>): (
  model: ImageModel<ImageApi>,
  input: Request,
  options?: ImagesOptions,
) => Promise<ImageGenerationResult> {
  return async (model, request, options) => {
    const result: ImageGenerationResult = {
      api: model.api,
      provider: model.provider,
      model: model.id,
      output: [],
      stopReason: 'stop',
      timestamp: Date.now(),
    }
    try {
      const { route, requestRoute, payload } = imageSubmission(config, model, request, options)
      let resultHeaders: Headers | undefined
      const queue = imageQueue(config, model, options, (headers) => {
        resultHeaders = headers
      })
      const replacement = await options?.onPayload?.(payload, model)
      const ticket = await queue.submit(route, replacement ?? payload, {
        requestRoute,
        signal: options?.signal,
      })
      result.responseId = ticket.requestId
      const response = await queue.result(ticket, { ...config, signal: options?.signal })
      const urls = imageUrls(response)
      const usage = replacement == null
        ? config.usage?.(response, model, resultHeaders)
        : undefined
      if (usage)
        result.usage = usage
      for (const url of urls)
        result.output.push(await queue.downloadImage(url, options?.signal))
    }
    catch (error) {
      result.output = []
      result.stopReason = options?.signal?.aborted ? 'aborted' : 'error'
      result.errorMessage = error instanceof Error
        ? error.message
        : 'Image queue generation failed'
    }
    return result
  }
}
