import type { ImageModel } from '@earendil-works/pi-ai'
import data from './data/fal-ai.json' with { type: 'json' }

const models = data as {
  'fal-image-queue': Record<string, ImageModel<'fal-image-queue'>>
}

export const FAL_QUEUE_IMAGE_MODELS = Object.values(models['fal-image-queue'])
