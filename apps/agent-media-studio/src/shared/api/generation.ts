import type { ImageSettings, VideoMode, VideoSettings } from '../model'

export type GenerationInput = {
  prompt: string
  model: string
  provider?: string
  references?: string[]
  referencePositions?: ReferencePosition[]
} & ({
  mode: 'image'
  settings: ImageSettings
} | {
  mode: 'video'
  videoMode?: VideoMode
  sourceVideo?: string
  sourceVideos?: string[]
  settings: VideoSettings
})

export const maxGenerationReferences = 4
export const maxReferenceFileBytes = 20 * 1024 * 1024

export const maxSourceVideoBytes = 7 * 1024 * 1024
export const localVideoSource = /^[a-f0-9-]{36}\.(mp4|mov)$/

export function validVideoSource(source: unknown): source is string {
  if (typeof source !== 'string' || source.length > 4096)
    return false
  if (localVideoSource.test(source))
    return true
  const url = URL.canParse(source)
    ? new URL(source)
    : undefined
  return !!url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
}

export interface ReferencePosition {
  offset: number
  referenceIndex: number
}

export function validReferencePositions(prompt: string, references: readonly string[], positions: unknown): positions is ReferencePosition[] {
  if (!Array.isArray(positions))
    return false
  let end = 0
  const seen = new Set<number>()
  for (const position of positions) {
    if (!position || typeof position !== 'object')
      return false
    const { offset, referenceIndex } = position
    if (!Number.isSafeInteger(offset) || offset < end || !Number.isSafeInteger(referenceIndex) || referenceIndex < 0 || referenceIndex >= references.length)
      return false
    const label = `图片${referenceIndex + 1}`
    if (!prompt.startsWith(label, offset))
      return false
    seen.add(referenceIndex)
    end = offset + label.length
  }
  return seen.size === references.length
}

export interface GenerationDetails {
  input: GenerationInput
  modelName: string
}
