import type { GenerationDetails, GenerationInput } from '@/shared/api'
import type { ImageSettings } from '@/shared/model'
import { videoModeLabels } from '@/shared/model'

export const imageGenerationModeLabels = {
  single: '单图',
  series: '组图',
} satisfies Record<NonNullable<ImageSettings['generationMode']>, string>

export const imageBackgroundLabels = {
  auto: '自动',
  opaque: '保留背景',
  transparent: '透明背景',
} satisfies Record<NonNullable<ImageSettings['background']>, string>

export interface GenerationArtifact {
  mode: 'image' | 'video'
  file: string
}

export interface ArtifactPreview {
  prompt: string
  details?: GenerationDetails
  artifacts: readonly GenerationArtifact[]
  index: number
}

export function generationSummary(input: GenerationInput): string {
  const settings = input.settings
  const ratio = settings.aspectRatio === 'auto' || settings.aspectRatio === 'adaptive'
    ? '自适应'
    : settings.aspectRatio
  const count = `${settings.count}×`
  if (input.mode === 'image') {
    const { background, generationMode } = input.settings
    return [
      generationMode && imageGenerationModeLabels[generationMode],
      ratio,
      input.settings.size,
      background && background !== 'auto'
        ? imageBackgroundLabels[background]
        : undefined,
      count,
    ].filter(Boolean).join(' · ')
  }
  const mode = input.videoMode
  return [
    mode && videoModeLabels[mode],
    mode === 'edit' || mode === 'image' || mode === 'start-end'
      ? undefined
      : ratio,
    input.settings.resolution,
    mode === 'edit'
      ? undefined
      : `${input.settings.duration}s`,
    count,
  ].filter(Boolean).join(' · ')
}
