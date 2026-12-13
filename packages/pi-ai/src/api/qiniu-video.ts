import type { ImageClientCredentials } from '../providers/image-adapter.js'
import type { FalVideoQueueTicket } from './fal-queue.js'
import type { VideoQueueClient, VideoQueueResult } from './video-queue.js'
import { createFalQueueClient, readFalVideoResult } from './fal-queue.js'
import { queueEndpoint } from './qiniu-queue.js'

export type QiniuKlingVideoInput = {
  prompt: string
  negativePrompt?: string
  duration?: 5 | 10
  cfgScale?: number
} & ({
  type: 'text'
  aspectRatio?: '16:9' | '9:16' | '1:1'
} | {
  type: 'image'
  mode?: 'standard' | 'pro'
  imageUrl: string
  tailImageUrl?: string
})

export interface QiniuVideoClientOptions extends ImageClientCredentials {
  baseUrl?: string
}

export type QiniuKling26VideoInput = ({
  prompt: string
  negativePrompt?: string
  duration?: 5 | 10
  generateAudio?: boolean
} & ({
  type: 'text'
  aspectRatio?: '16:9' | '9:16' | '1:1'
  cfgScale?: number
} | {
  type: 'image'
  imageUrl: string
  tailImageUrl?: string
})) | {
  type: 'motion-control'
  mode?: 'standard' | 'pro'
  prompt?: string
  imageUrl: string
  videoUrl: string
  characterOrientation: 'image' | 'video'
  keepOriginalSound?: boolean
}

type KlingO1Element = { elementId: string | number } | { frontalImageUrl: string, referenceImageUrls?: readonly string[] }
type KlingO1Duration = 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
type KlingO1Ratio = '16:9' | '9:16' | '1:1'

export type QiniuKlingO1VideoInput = {
  prompt: string
  mode?: 'standard' | 'pro'
  elements?: readonly KlingO1Element[]
} & ({
  type: 'text'
  duration?: 5 | 10
  aspectRatio?: KlingO1Ratio
  imageUrls?: readonly string[]
} | {
  type: 'reference'
  duration?: KlingO1Duration
  aspectRatio?: KlingO1Ratio
  imageUrls?: readonly string[]
} | {
  type: 'image'
  duration?: KlingO1Duration
  imageUrl: string
  tailImageUrl?: string
} | {
  type: 'video-reference'
  duration?: 5 | 10
  aspectRatio?: KlingO1Ratio
  videoUrl: string
  imageUrls?: readonly string[]
  keepAudio?: boolean
} | {
  type: 'video-edit'
  videoUrl: string
  imageUrls?: readonly string[]
  keepAudio?: boolean
})

export const qiniuSeedance25FlashModel = 'bytedance/doubao-seedance-2-5-flash-261115'

export type QiniuSeedance25FlashVideoInput = {
  prompt: string
  duration?: number | 'auto'
  resolution?: '480p' | '720p'
  generateAudio?: boolean
  autoCreateAssets?: boolean
} & ({
  type: 'text'
  aspectRatio?: 'auto' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16' | '21:9'
} | {
  type: 'image'
  imageUrl: string
  tailImageUrl?: string
} | {
  type: 'reference'
  aspectRatio?: 'auto' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16' | '21:9'
  imageUrls?: readonly string[]
  videoUrls?: readonly string[]
  audioUrls?: readonly string[]
})

export type QiniuWanVideoModel = 'alibaba/wan-3.0' | 'alibaba/wan-3.0-prime'

export interface QiniuWanVideoReference {
  type: 'reference_image' | 'reference_video' | 'reference_audio' | 'file' | 'link'
  url: string
}

export type QiniuWanVideoInput = {
  duration?: number
  resolution?: '480P' | '720P' | '1080P'
  aspectRatio?: 'adaptive' | '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16'
  audio?: boolean
  promptExtend?: boolean
  watermark?: boolean
} & ({
  type: 'text'
  prompt: string
} | {
  type: 'image'
  prompt?: string
  imageUrl: string
} | {
  type: 'start-end'
  prompt?: string
  imageUrl: string
  tailImageUrl: string
} | {
  type: 'reference'
  prompt?: string
  media: readonly QiniuWanVideoReference[]
})

function wanVideoRequest(input: QiniuWanVideoInput): Record<string, unknown> {
  let media: readonly { type: string, url: string }[] | undefined
  if (input.type === 'text' && !input.prompt.trim())
    throw new Error('Wan text-to-video requires a prompt')
  if (input.type === 'image' || input.type === 'start-end') {
    media = [
      { type: 'first_frame', url: input.imageUrl },
    ]
    if (input.type === 'start-end') {
      media = [
        ...media,
        { type: 'last_frame', url: input.tailImageUrl },
      ]
    }
  }
  if (input.type === 'reference') {
    if (!input.media.length)
      throw new Error('Wan reference-to-video requires at least one reference')
    media = input.media
  }
  if (media?.some(item => !item.url.trim()))
    throw new Error('Wan video requires a URL for each media item')
  if (input.duration !== undefined && (!Number.isInteger(input.duration) || (input.duration !== -1 && (input.duration < 2 || input.duration > 30))))
    throw new Error('Wan video duration must be -1 (automatic) or an integer from 2 to 30 seconds')
  return {
    prompt: input.prompt,
    media,
    duration: input.duration,
    resolution: input.resolution,
    ratio: input.aspectRatio,
    audio: input.audio,
    prompt_extend: input.promptExtend,
    watermark: input.watermark,
  }
}

export function createQiniuVideoClient(config: QiniuVideoClientOptions & { model: QiniuWanVideoModel }): VideoQueueClient<QiniuWanVideoInput, FalVideoQueueTicket>
export function createQiniuVideoClient(config: QiniuVideoClientOptions & { model: 'kling-v2-6' }): VideoQueueClient<QiniuKling26VideoInput, FalVideoQueueTicket>
export function createQiniuVideoClient(config: QiniuVideoClientOptions & { model: 'kling-video-o1' }): VideoQueueClient<QiniuKlingO1VideoInput, FalVideoQueueTicket>
export function createQiniuVideoClient(config: QiniuVideoClientOptions & { model: typeof qiniuSeedance25FlashModel }): VideoQueueClient<QiniuSeedance25FlashVideoInput, FalVideoQueueTicket>
export function createQiniuVideoClient(config: QiniuVideoClientOptions & { model?: undefined }): VideoQueueClient<QiniuKlingVideoInput, FalVideoQueueTicket>
export function createQiniuVideoClient(config: QiniuVideoClientOptions & { model?: QiniuWanVideoModel | 'kling-v2-6' | 'kling-video-o1' | typeof qiniuSeedance25FlashModel }): VideoQueueClient<QiniuKlingVideoInput, FalVideoQueueTicket> | VideoQueueClient<QiniuKling26VideoInput, FalVideoQueueTicket> | VideoQueueClient<QiniuWanVideoInput, FalVideoQueueTicket> | VideoQueueClient<QiniuKlingO1VideoInput, FalVideoQueueTicket> | VideoQueueClient<QiniuSeedance25FlashVideoInput, FalVideoQueueTicket> {
  if (config.model === qiniuSeedance25FlashModel)
    return createSeedance25FlashVideoClient(config)
  if (config.model === 'kling-video-o1')
    return createKlingO1VideoClient(config)
  if (config.model === 'kling-v2-6')
    return createKling26VideoClient(config)
  return config.model === undefined
    ? createKlingVideoClient(config)
    : createWanVideoClient(config, config.model)
}

function qiniuVideoQueue(config: QiniuVideoClientOptions, authorization: 'Key' | 'Bearer'): ReturnType<typeof createFalQueueClient> {
  const apiKey = config.apiKey.trim()
  if (!apiKey)
    throw new Error('Modelink API key is required')
  return createFalQueueClient({
    baseUrl: queueEndpoint(config.baseUrl).href,
    fetch: config.fetch,
    headers: { authorization: `${authorization} ${apiKey}` },
  }, 'Video')
}

function qiniuVideoResults(queue: ReturnType<typeof qiniuVideoQueue>): Omit<VideoQueueClient<never, FalVideoQueueTicket>, 'submit'> {
  function readResult(response: unknown): VideoQueueResult {
    return readFalVideoResult(response && typeof response === 'object' && !('video' in response) && 'result' in response
      ? response.result
      : response, 'Modelink')
  }
  return {
    getStatus: queue.getStatus,
    getResult: async (ticket, signal) => readResult(await queue.getResult(ticket, signal)),
    waitForResult: async (ticket, options) => readResult(await queue.waitForResult(ticket, options)),
  }
}

function createWanVideoClient(config: QiniuVideoClientOptions, model: QiniuWanVideoModel): VideoQueueClient<QiniuWanVideoInput, FalVideoQueueTicket> {
  if (model !== 'alibaba/wan-3.0' && model !== 'alibaba/wan-3.0-prime')
    throw new Error('Unknown Modelink Wan video model')
  const queue = qiniuVideoQueue(config, 'Bearer')
  return {
    async submit(input, options) {
      return queue.submit(`${model}/${input.type}-to-video`, wanVideoRequest(input), { ...options, requestRoute: model })
    },
    ...qiniuVideoResults(queue),
  }
}

function createSeedance25FlashVideoClient(config: QiniuVideoClientOptions): VideoQueueClient<QiniuSeedance25FlashVideoInput, FalVideoQueueTicket> {
  const queue = qiniuVideoQueue(config, 'Key')
  const route = 'bytedance/seedance-2.5'
  return {
    async submit(input, options) {
      const { prompt, duration } = input
      if (!prompt.trim())
        throw new Error('Seedance 2.5 Flash requires a prompt')
      if (typeof duration === 'number' && (!Number.isInteger(duration) || duration < 4 || duration > 30))
        throw new Error('Seedance 2.5 Flash duration must be 4–30 seconds or auto')

      const payload = {
        prompt,
        resolution: input.resolution,
        duration: duration?.toString(),
        generate_audio: input.generateAudio,
        auto_create_assets: input.autoCreateAssets,
      }
      const submitOptions = { ...options, requestRoute: route }
      if (input.type === 'image') {
        if (!input.imageUrl.trim())
          throw new Error('Seedance 2.5 Flash requires a first frame')
        return queue.submit(`${route}/flash/image-to-video`, {
          ...payload,
          image_url: input.imageUrl,
          end_image_url: input.tailImageUrl,
        }, submitOptions)
      }
      if (input.type === 'reference') {
        const { imageUrls, videoUrls, audioUrls } = input
        if (!imageUrls?.length && !videoUrls?.length && !audioUrls?.length)
          throw new Error('Seedance 2.5 Flash requires at least one reference')
        if ((imageUrls?.length ?? 0) > 10 || (videoUrls?.length ?? 0) > 5 || (audioUrls?.length ?? 0) > 5)
          throw new Error('Seedance 2.5 Flash accepts at most 10 images, 5 videos and 5 audio references')
        return queue.submit(`${route}/flash/reference-to-video`, {
          ...payload,
          aspect_ratio: input.aspectRatio,
          image_urls: imageUrls,
          video_urls: videoUrls,
          audio_urls: audioUrls,
        }, submitOptions)
      }
      return queue.submit(`${route}/flash/text-to-video`, {
        ...payload,
        aspect_ratio: input.aspectRatio,
      }, submitOptions)
    },
    ...qiniuVideoResults(queue),
  }
}

const klingVideoRoute = 'fal-ai/kling-video'

const klingO1Routes = {
  'text': 'text-to-video',
  'image': 'image-to-video',
  'reference': 'reference-to-video',
  'video-reference': 'video-to-video/reference',
  'video-edit': 'video-to-video/edit',
} as const

function createKlingO1VideoClient(config: QiniuVideoClientOptions): VideoQueueClient<QiniuKlingO1VideoInput, FalVideoQueueTicket> {
  const queue = qiniuVideoQueue(config, 'Key')
  return {
    async submit(input, options) {
      if (!input.prompt.trim())
        throw new Error('Kling Video O1 requires a prompt')
      const imageUrls = 'imageUrls' in input
        ? input.imageUrls
        : undefined
      const referenceCount = (imageUrls?.length ?? 0) + (input.elements?.length ?? 0)
      if (input.type === 'reference' && (referenceCount < 1 || referenceCount > 7))
        throw new Error('Kling Video O1 requires 1–7 reference images or elements')
      if (input.type === 'image' && !input.imageUrl.trim())
        throw new Error('Kling Video O1 image-to-video requires a start image')
      if ('videoUrl' in input && !input.videoUrl.trim())
        throw new Error('Kling Video O1 requires a source video')
      const payload = {
        prompt: input.prompt,
        elements: input.elements?.map(element => 'elementId' in element
          ? { element_id: element.elementId }
          : { frontal_image_url: element.frontalImageUrl, reference_image_urls: element.referenceImageUrls }),
        duration: 'duration' in input
          ? input.duration?.toString()
          : undefined,
        aspect_ratio: 'aspectRatio' in input
          ? input.aspectRatio
          : undefined,
        image_urls: imageUrls,
        start_image_url: input.type === 'image'
          ? input.imageUrl
          : undefined,
        end_image_url: input.type === 'image'
          ? input.tailImageUrl
          : undefined,
        video_url: 'videoUrl' in input
          ? input.videoUrl
          : undefined,
        keep_audio: 'keepAudio' in input
          ? input.keepAudio
          : undefined,
      }
      return queue.submit(`${klingVideoRoute}/o1/${input.mode ?? 'pro'}/${klingO1Routes[input.type]}`, payload, {
        ...options,
        requestRoute: klingVideoRoute,
      })
    },
    ...qiniuVideoResults(queue),
  }
}

function createKling26VideoClient(config: QiniuVideoClientOptions): VideoQueueClient<QiniuKling26VideoInput, FalVideoQueueTicket> {
  const queue = qiniuVideoQueue(config, 'Key')
  const route = `${klingVideoRoute}/v2.6`
  return {
    async submit(input, options) {
      const submitOptions = { ...options, requestRoute: klingVideoRoute }
      if (input.type === 'motion-control') {
        if (!input.imageUrl.trim() || !input.videoUrl.trim() || !['image', 'video'].includes(input.characterOrientation))
          throw new Error('Kling 2.6 motion control requires an image, video and character orientation')
        return queue.submit(`${route}/${input.mode ?? 'pro'}/motion-control`, {
          prompt: input.prompt,
          image_url: input.imageUrl,
          video_url: input.videoUrl,
          character_orientation: input.characterOrientation,
          keep_original_sound: input.keepOriginalSound,
        }, submitOptions)
      }
      if (!input.prompt.trim())
        throw new Error('Kling 2.6 video generation requires a prompt')
      const payload = {
        prompt: input.prompt,
        negative_prompt: input.negativePrompt,
        duration: input.duration?.toString(),
        generate_audio: input.generateAudio,
      }
      if (input.type === 'text') {
        return queue.submit(`${route}/pro/text-to-video`, {
          ...payload,
          aspect_ratio: input.aspectRatio,
          cfg_scale: input.cfgScale,
        }, submitOptions)
      }
      if (!input.imageUrl.trim())
        throw new Error('Kling 2.6 image-to-video requires a start image')
      return queue.submit(`${route}/pro/image-to-video`, {
        ...payload,
        start_image_url: input.imageUrl,
        end_image_url: input.tailImageUrl,
      }, submitOptions)
    },
    ...qiniuVideoResults(queue),
  }
}

function createKlingVideoClient(config: QiniuVideoClientOptions): VideoQueueClient<QiniuKlingVideoInput, FalVideoQueueTicket> {
  const queue = qiniuVideoQueue(config, 'Key')
  const requestRoute = klingVideoRoute
  return {
    async submit(input, options) {
      const payload = {
        prompt: input.prompt,
        negative_prompt: input.negativePrompt,
        duration: input.duration?.toString(),
        cfg_scale: input.cfgScale,
      }
      const submitOptions = { ...options, requestRoute }
      if (input.type === 'text') {
        return queue.submit(`${requestRoute}/v2.5-turbo/pro/text-to-video`, {
          ...payload,
          aspect_ratio: input.aspectRatio,
        }, submitOptions)
      }
      return queue.submit(`${requestRoute}/v2.5-turbo/${input.mode ?? 'pro'}/image-to-video`, {
        ...payload,
        image_url: input.imageUrl,
        tail_image_url: input.tailImageUrl,
      }, submitOptions)
    },
    ...qiniuVideoResults(queue),
  }
}
