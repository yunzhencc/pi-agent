import type { ImageModel } from '@earendil-works/pi-ai'
import data from './data/volcengine.json' with { type: 'json' }

const models = data as {
  'image-volcengine': Record<string, ImageModel<'image-volcengine'>>
  'video-volcengine': Record<string, string>
}

export const VOLCENGINE_IMAGE_MODELS = Object.values(models['image-volcengine'])

export const VOLCENGINE_VIDEO_MODELS: Readonly<Record<string, string>> = Object.freeze(models['video-volcengine'])
