import type { ImageUsage } from './image-usage.js'
import type { VolcengineImage, VolcengineImageResponse, VolcengineImagesClientOptions } from './volcengine-images.js'
import { volcengineLayerCost } from './volcengine-image-usage.js'
import { createVolcengineImagesClient } from './volcengine-images.js'

export interface VolcengineLayerRequest {
  image: string
  prompt?: string
  size?: 'auto' | '1K' | '1.5K' | '2K'
  maxImages?: number
  textRecognition?: boolean
  responseFormat?: 'url' | 'b64_json'
  watermark?: boolean
}

export interface VolcengineLayer extends VolcengineImage {
  z_index: number
}

export interface VolcengineLayerResult extends Omit<VolcengineImageResponse, 'data' | 'usage'> {
  usage?: Record<string, unknown> & { cost?: ImageUsage['cost'] }
  base: VolcengineLayer
  layers: VolcengineLayer[]
}

export interface VolcengineLayerClient {
  decomposeImage: (input: VolcengineLayerRequest, signal?: AbortSignal) => Promise<VolcengineLayerResult>
}

function validateLayerInput(image: string, maxImages?: number): void {
  if (maxImages !== undefined && (!Number.isSafeInteger(maxImages) || maxImages < 2 || maxImages > 100))
    throw new RangeError('maxImages must be an integer between 2 and 100')
  if (/^data:image\/(?:png|jpeg);base64,[\d+/=a-z]+$/i.test(image))
    return
  if (!/^https?:\/\//i.test(image))
    throw new Error('Image must be a public URL or a PNG/JPEG data URI')
  const url = new URL(image)
  if (url.username || url.password)
    throw new Error('Image URL must not contain credentials')
}

function sortedLayers(data: VolcengineImage[]): VolcengineLayer[] {
  const indexed = data.map((image) => {
    if (image.z_index === undefined)
      throw new Error('Volcengine layer is missing its stacking index')
    return { ...image, z_index: image.z_index }
  }).sort((a, b) => a.z_index - b.z_index)
  if (indexed[0]?.z_index !== 0 || new Set(indexed.map(layer => layer.z_index)).size !== indexed.length)
    throw new Error('Volcengine returned an invalid layer order')
  return indexed
}

export function createVolcengineLayerClient(config: VolcengineImagesClientOptions & { model: string }): VolcengineLayerClient {
  const client = createVolcengineImagesClient(config)
  return {
    async decomposeImage(input, signal) {
      validateLayerInput(input.image, input.maxImages)
      const response = await client.generate({
        model: config.model,
        prompt: input.prompt,
        image: input.image,
        size: input.size,
        watermark: input.watermark,
        output_format: 'png',
        response_format: input.responseFormat ?? 'url',
        layer_decomposition: true,
        layer_decomposition_options: input.maxImages === undefined && input.textRecognition === undefined
          ? undefined
          : { max_images: input.maxImages, text_recognition: input.textRecognition },
      }, signal)
      const { data, ...metadata } = response
      const [base, ...layers] = sortedLayers(data)
      const cost = volcengineLayerCost(config.endpoint, config.model, response)
      if (cost) {
        return {
          ...metadata,
          base,
          layers,
          usage: { ...metadata.usage, cost },
        }
      }
      return { ...metadata, base, layers }
    },
  }
}
