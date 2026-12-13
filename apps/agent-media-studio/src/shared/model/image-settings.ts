import type { VolcengineImageBackground } from 'pi-ai-adapters/volcengine'

export const klingImageModel = 'kling/kling-image-4.0'

export interface ImageSettings {
  size: string
  aspectRatio: string
  count: number
  generationMode?: 'single' | 'series'
  background?: VolcengineImageBackground
}

interface ImageOptions<Value> {
  values: readonly Value[]
  defaultValue: Value
}

export type ImageCapabilities = {
  [Key in keyof ImageSettings]: ImageOptions<NonNullable<ImageSettings[Key]>>
}

const seedream55Ratios = [
  '1:1',
  '9:16',
  '16:9',
  '3:4',
  '4:3',
  '3:2',
  '2:3',
  '21:9',
]
const ratios = [...seedream55Ratios, '4:5', '5:4']
const geminiRatios = [
  'auto',
  ...ratios.filter(ratio => ratio !== '21:9'),
]

export function imageCapabilities(model: string, { acceptLegacyRatios = false } = {}): ImageCapabilities {
  const size = {
    values: ['1K', '2K', '4K'],
    defaultValue: '1K',
  }
  const count = {
    values: [1, 2, 4],
    defaultValue: 1,
  }
  if (model === klingImageModel) {
    return {
      size: {
        values: ['2K', '4K', '8K'],
        defaultValue: '2K',
      },
      aspectRatio: {
        values: ['auto', ...seedream55Ratios],
        defaultValue: 'auto',
      },
      count,
      generationMode: {
        values: ['single', 'series'],
        defaultValue: 'single',
      },
    }
  }
  if (model.startsWith('bytedance/')) {
    const seedream55 = model === 'bytedance/doubao-seedream-5.5'
    return {
      size: {
        values: ['1K', '1.5K', '2K'],
        defaultValue: '2K',
      },
      aspectRatio: {
        values: seedream55 && !acceptLegacyRatios
          ? seedream55Ratios
          : ['auto', ...ratios],
        defaultValue: seedream55 ? '16:9' : 'auto',
      },
      count,
      ...(seedream55 && {
        background: {
          values: ['auto', 'opaque', 'transparent'],
          defaultValue: 'auto',
        },
      }),
    }
  }
  if (model.startsWith('openai/')) {
    return {
      size,
      aspectRatio: { values: ratios, defaultValue: '1:1' },
      count,
    }
  }

  return {
    size: model === 'google/nano-banana-2-lite'
      ? {
          ...size,
          values: ['1K'],
        }
      : size,
    aspectRatio: {
      values: model === 'google/nano-banana-2.1'
        ? [
            'auto',
            ...ratios,
            '1:4',
            '4:1',
            '1:8',
            '8:1',
          ]
        : geminiRatios,
      defaultValue: 'auto',
    },
    count,
  }
}

function allowedValue<Value>(field: ImageOptions<Value>, value: unknown): Value {
  return field.values.find(candidate => candidate === value) ?? field.defaultValue
}

export function normalizeImageSettings(capabilities: ImageCapabilities, previous: Partial<Record<keyof ImageSettings, unknown>> = {}): ImageSettings {
  const generationMode = capabilities.generationMode && allowedValue(capabilities.generationMode, previous.generationMode)
  const count = allowedValue(capabilities.count, previous.count)
  return {
    size: allowedValue(capabilities.size, previous.size),
    aspectRatio: allowedValue(capabilities.aspectRatio, previous.aspectRatio),
    count: generationMode === 'series' && count === 1
      ? 2
      : count,
    ...(generationMode && { generationMode }),
    ...(capabilities.background && previous.background !== undefined && {
      background: allowedValue(capabilities.background, previous.background),
    }),
  }
}
