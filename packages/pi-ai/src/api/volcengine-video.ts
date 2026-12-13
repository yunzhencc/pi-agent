import type { ImageClientCredentials } from '../providers/image-adapter.js'
import type { VideoQueueClient, VideoQueueResult, VideoQueueStatus, VideoQueueTicket } from './video-queue.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { isRecord } from '@earendil-works/pi-ai/api/json-request'
import { VOLCENGINE_VIDEO_MODELS } from '../providers/volcengine.models.js'
import { httpUrl } from './fal-queue.js'
import { readResponseBytes, requestSignal } from './http.js'

export interface VolcengineVideoClientOptions extends ImageClientCredentials {
  endpoint?: string
  model?: string
}

export interface VolcengineVideoReference {
  type: 'image' | 'video' | 'audio'
  url: string
}

export type VolcengineVideoInput = {
  model?: string
  duration?: number
  resolution?: '480p' | '720p' | '1080p' | '4k'
  aspectRatio?: 'adaptive' | '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16'
  generateAudio?: boolean
  watermark?: boolean
} & ({
  type: 'text'
  prompt: string
} | {
  type: 'image'
  prompt?: string
  imageUrl: string
  tailImageUrl?: string
} | {
  type: 'reference'
  prompt?: string
  media: readonly VolcengineVideoReference[]
  taskType?: 'auto' | 'reference' | 'edit' | 'extend'
})

const statuses = {
  queued: 'queued',
  creating_assets: 'queued',
  running: 'running',
  succeeded: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
  expired: 'failed',
} as const

class ArkVideoHttpError extends Error {
  constructor(readonly status: number) {
    super(`Volcengine video request returned HTTP ${status}`)
  }
}

function taskId(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-][\w.-]*$/.test(value))
    throw new Error('Invalid Volcengine video task ID')
  return value
}

function statusOf(task: Record<string, unknown>): VideoQueueStatus {
  const { status } = task
  if (typeof status !== 'string' || !Object.hasOwn(statuses, status))
    throw new Error('Volcengine returned an unknown video task status')
  return statuses[status as keyof typeof statuses]
}

function resultOf(task: Record<string, unknown>): VideoQueueResult {
  if (statusOf(task) !== 'completed')
    throw new Error(`Volcengine video task is ${String(task.status)}`)
  const value = isRecord(task.content)
    ? task.content.video_url
    : undefined
  const url = typeof value === 'string'
    ? URL.parse(value)
    : null
  if (!url || url.protocol !== 'https:' || url.username || url.password || typeof value !== 'string')
    throw new Error('Volcengine did not return a valid video URL')
  return { url: value }
}

function contentOf(input: VolcengineVideoInput): Record<string, unknown>[] {
  const content: Record<string, unknown>[] = []
  if (input.prompt?.trim())
    content.push({ type: 'text', text: input.prompt })
  if (input.type === 'image') {
    if (!input.imageUrl.trim() || (input.tailImageUrl !== undefined && !input.tailImageUrl.trim()))
      throw new Error('Volcengine video requires a URL for each frame')
    content.push({
      type: 'image_url',
      image_url: { url: input.imageUrl },
      role: 'first_frame',
    })
    if (input.tailImageUrl) {
      content.push({
        type: 'image_url',
        image_url: { url: input.tailImageUrl },
        role: 'last_frame',
      })
    }
  }
  if (input.type === 'reference') {
    if (!input.media.length || input.media.some(item => !item.url.trim()))
      throw new Error('Volcengine reference video requires media URLs')
    for (const item of input.media) {
      const type = `${item.type}_url`
      content.push({
        type,
        [type]: { url: item.url },
        role: `reference_${item.type}`,
      })
    }
  }
  if (!content.length)
    throw new Error('Volcengine text-to-video requires a prompt')
  return content
}

export function createVolcengineVideoClient(config: VolcengineVideoClientOptions): VideoQueueClient<VolcengineVideoInput> {
  const apiKey = config.apiKey.trim()
  if (!apiKey)
    throw new Error('Volcengine video API key is required')
  const endpoint = httpUrl(config.endpoint ?? 'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks', 'Video')
  if (endpoint.search)
    throw new Error('Volcengine video endpoint must not have a query')
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '')
  const model = config.model ?? Object.keys(VOLCENGINE_VIDEO_MODELS)[0]
  const transport = config.fetch ?? globalThis.fetch

  async function request(url: URL, signal?: AbortSignal, body?: string): Promise<Record<string, unknown>> {
    const requestAbort = requestSignal(60_000, signal)
    requestAbort.throwIfAborted()
    const response = await transport(url, {
      method: body === undefined
        ? 'GET'
        : 'POST',
      headers: { 'authorization': `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body,
      signal: requestAbort,
      redirect: 'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new ArkVideoHttpError(response.status)
    }
    const result: unknown = JSON.parse((await readResponseBytes(response, 1024 * 1024)).toString('utf8'))
    if (!isRecord(result))
      throw new Error('Volcengine returned an invalid video response')
    return result
  }

  function query(ticket: VideoQueueTicket, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const url = new URL(endpoint)
    url.pathname += `/${taskId(ticket.requestId)}`
    return request(url, signal)
  }

  return {
    async submit(input, options) {
      const response = await request(endpoint, options?.signal, JSON.stringify({
        model: input.model ?? model,
        content: contentOf(input),
        duration: input.duration,
        resolution: input.resolution,
        ratio: input.aspectRatio,
        generate_audio: input.generateAudio,
        watermark: input.watermark,
        omni_reference_task_type: input.type === 'reference'
          ? input.taskType
          : undefined,
      }))
      return {
        requestId: taskId(response.id),
      }
    },
    async getStatus(ticket, signal) {
      return statusOf(await query(ticket, signal))
    },
    async getResult(ticket, signal) {
      return resultOf(await query(ticket, signal))
    },
    async waitForResult(ticket, { signal, pollIntervalMs = 1000, timeoutMs = 180_000 } = {}) {
      if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs <= 0)
        throw new RangeError('pollIntervalMs must be a positive integer')
      const waitSignal = requestSignal(timeoutMs, signal)
      while (true) {
        try {
          const task = await query(ticket, waitSignal)
          const status = statusOf(task)
          if (status !== 'queued' && status !== 'running')
            return resultOf(task)
        }
        catch (error) {
          if (!(error instanceof ArkVideoHttpError) || (error.status !== 429 && error.status < 500))
            throw error
        }
        await sleep(pollIntervalMs, undefined, { signal: waitSignal })
      }
    },
  }
}
