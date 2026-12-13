import type { Provider } from '@earendil-works/pi-ai'
import type { ImageGenerationRequest } from '../api/image-input.js'
import type { ImageGenerationResult } from '../api/image-usage.js'
import type { VolcengineImageRequest, VolcengineImagesClientOptions } from '../api/volcengine-images.js'
import type { VolcengineLayerClient } from '../api/volcengine-layers.js'
import type { GenerateImagesRequest, ImageClientCredentials, ImageGenerationClient } from './image-adapter.js'
import { envApiKeyAuth } from '@earendil-works/pi-ai'
import { imageReferences } from '../api/image-input.js'
import { volcengineImageUsage } from '../api/volcengine-image-usage.js'
import { createVolcengineImagesClient } from '../api/volcengine-images.js'
import { createVolcengineLayerClient as createLayerClient } from '../api/volcengine-layers.js'
import { imageAdapter } from './image-adapter.js'
import { MODELINK_VOLCENGINE_IMAGE_MODELS } from './qiniu.models.js'
import { VOLCENGINE_IMAGE_MODELS } from './volcengine.models.js'

export type { VolcengineLayer, VolcengineLayerClient, VolcengineLayerRequest, VolcengineLayerResult } from '../api/volcengine-layers.js'
export { createVolcengineVideoClient } from '../api/volcengine-video.js'
export type { VolcengineVideoClientOptions, VolcengineVideoInput, VolcengineVideoReference } from '../api/volcengine-video.js'
export { VOLCENGINE_VIDEO_MODELS } from './volcengine.models.js'

const api = 'image-volcengine'
const targets = {
  ark: {
    name: 'Volcengine Ark',
    models: VOLCENGINE_IMAGE_MODELS,
    env: ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
  },
  modelink: {
    name: 'Qiniu Modelink',
    models: MODELINK_VOLCENGINE_IMAGE_MODELS,
    env: ['MODELINK_API_KEY', 'QINIU_API_KEY'],
  },
}

export interface VolcengineProviderOptions {
  target?: keyof typeof targets
  endpoint?: string
  model?: string
  timeoutMs?: number
}

export interface VolcengineLayerClientOptions extends VolcengineProviderOptions, Omit<VolcengineImagesClientOptions, 'endpoint' | 'timeoutMs'> {}

export type VolcengineImageBackground = NonNullable<VolcengineImageRequest['background']>

export interface VolcengineGenerateImagesRequest extends GenerateImagesRequest {
  background?: VolcengineImageBackground
}

export function createVolcengineLayerClient(config: VolcengineLayerClientOptions): VolcengineLayerClient {
  const target = targets[config.target ?? 'ark']
  return createLayerClient({
    ...config,
    endpoint: config.endpoint ?? target.models[0].baseUrl,
    model: config.model ?? target.models[0].id,
  })
}

function volcengineAdapter(config: VolcengineProviderOptions): ReturnType<typeof imageAdapter<VolcengineGenerateImagesRequest>> {
  const target = targets[config.target ?? 'ark']
  const endpoint = config.endpoint ?? target.models[0].baseUrl
  const models = config.model === undefined
    ? target.models.map(model => ({ ...model, baseUrl: endpoint }))
    : [
        { ...target.models[0], id: config.model, baseUrl: endpoint },
      ]
  return imageAdapter<VolcengineGenerateImagesRequest>({
    id: target.models[0].provider,
    name: target.name,
    baseUrl: endpoint,
    auth: {
      apiKey: envApiKeyAuth(`${target.name} API key`, target.env),
    },
    models,
  }, api, async (model, input, options): Promise<ImageGenerationResult> => {
    const result: ImageGenerationResult = {
      api: model.api,
      provider: model.provider,
      model: model.id,
      output: [],
      stopReason: 'stop',
      timestamp: Date.now(),
    }
    try {
      const references = imageReferences(input)
      const background = imageBackgroundPayload(model.id, input, references)
      if (options?.aspectRatio && options.aspectRatio !== 'auto')
        throw new Error('Use size in WIDTHxHEIGHT format to set an explicit aspect ratio')
      const headers = new Headers()
      for (const [name, value] of Object.entries(options?.headers ?? {})) {
        if (value !== null)
          headers.set(name, value)
      }
      const onResponse = options?.onResponse
      const client = createVolcengineImagesClient({
        endpoint,
        apiKey: options?.apiKey ?? '',
        timeoutMs: config.timeoutMs,
        fetch: options?.fetch,
        headers,
        onResponse: onResponse
          ? response => onResponse({
            status: response.status,
            headers: Object.fromEntries(response.headers),
          }, model)
          : undefined,
      })
      const seedream4 = model.id.startsWith('doubao-seedream-4-0-')
      const payload = {
        model: model.id,
        prompt: input.prompt,
        image: references.length > 1
          ? references
          : references[0],
        size: options?.size,
        ...background,
        output_format: seedream4 ? undefined : 'png',
        response_format: 'b64_json',
      } as const
      const replacement = await options?.onPayload?.(payload, model)
      const request = (replacement ?? payload) as VolcengineImageRequest
      const response = await client.generate(request, options?.signal)
      const usage = replacement == null
        ? volcengineImageUsage(endpoint, request, response)
        : undefined
      if (usage)
        result.usage = usage
      result.responseId = response.requestId
      result.output = response.data.map((image) => {
        if (!image.b64_json)
          throw new Error('Volcengine did not return Base64 image data')
        return {
          type: 'image',
          mimeType: image.output_format === 'jpeg' || (seedream4 && image.output_format === undefined && image.b64_json.startsWith('/9j/'))
            ? 'image/jpeg'
            : 'image/png',
          data: image.b64_json,
        }
      })
    }
    catch (error) {
      result.stopReason = options?.signal?.aborted ? 'aborted' : 'error'
      result.errorMessage = error instanceof Error
        ? error.message
        : 'Volcengine image generation failed'
    }
    return result
  })
}

export function createVolcengineImageProvider(config: VolcengineProviderOptions = {}): Provider {
  return volcengineAdapter(config).provider()
}

export function createVolcengineImageClient(config: VolcengineProviderOptions & ImageClientCredentials): ImageGenerationClient<VolcengineGenerateImagesRequest> {
  return volcengineAdapter(config).client(config)
}

function imageBackgroundPayload(model: string, input: ImageGenerationRequest | VolcengineGenerateImagesRequest, references: readonly string[]): Pick<VolcengineImageRequest, 'background'> {
  const background = 'background' in input
    ? input.background
    : undefined
  if (background === undefined)
    return {}
  if (background !== 'auto' && background !== 'opaque' && background !== 'transparent')
    throw new Error('Seedream background must be auto, opaque or transparent')
  const legacy = /seedream-5[.-]0[.-](?:pro|flash)(?:-|$)/.test(model)
  if (/seedream-(?:4[.-]|5[.-]0[.-]lite(?:-|$))/.test(model) || (legacy && background === 'auto'))
    throw new Error('This Seedream model does not support the selected background mode')
  if (legacy && background === 'transparent' && references.length !== 1)
    throw new Error('Transparent backgrounds on Seedream 5.0 require one reference image with an alpha channel')
  return { background }
}
