import type { ImagesContext } from '@earendil-works/pi-ai'
import { contentText } from '@earendil-works/pi-ai'

export type ImageReference
  = | { url: string, data?: never, mimeType?: never }
    | { data: string, mimeType: string, url?: never }

export interface ImageGenerationRequest {
  prompt: string
  references?: readonly ImageReference[]
}

export function fromPiImagesContext(context: ImagesContext): ImageGenerationRequest {
  return {
    prompt: contentText(context.input),
    references: context.input.filter(item => item.type === 'image').map(({ data, mimeType }) => ({ data, mimeType })),
  }
}

export function imageReferences(input: ImageGenerationRequest): string[] {
  if (!input.prompt.trim())
    throw new Error('A text prompt is required')
  return (input.references ?? []).map((reference) => {
    if (reference.url !== undefined) {
      const url = new URL(reference.url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        throw new Error('Invalid reference image URL')
      return reference.url
    }
    const { mimeType, data } = reference
    if (!/^image\/(?:jpeg|png|webp|gif|avif)$/.test(mimeType) || !/^[\d+/=a-z]+$/i.test(data))
      throw new Error('Invalid Base64 reference image')
    return `data:${mimeType};base64,${data}`
  })
}
