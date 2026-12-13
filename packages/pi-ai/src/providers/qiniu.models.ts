import type { ImageModel, Model } from '@earendil-works/pi-ai'
import data from './data/qiniu.json' with { type: 'json' }

type QiniuChatCatalogEntry<TApi extends 'openai-completions' | 'openai-responses'> = Omit<Model<TApi>, 'contextWindow' | 'maxTokens'>

const models = data as {
  'openai-completions': Record<string, QiniuChatCatalogEntry<'openai-completions'>>
  'openai-responses': Record<string, QiniuChatCatalogEntry<'openai-responses'>>
  'qiniu-image-queue': Record<string, ImageModel<'qiniu-image-queue'>>
  'image-volcengine': Record<string, ImageModel<'image-volcengine'>>
}

export const QINIU_QUEUE_IMAGE_MODELS = Object.values(models['qiniu-image-queue'])

export const MODELINK_VOLCENGINE_IMAGE_MODELS = Object.values(models['image-volcengine'])

export const QINIU_CHAT_MODELS = {
  ...models['openai-completions'],
  ...models['openai-responses'],
}
