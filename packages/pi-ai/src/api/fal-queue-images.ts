import type { VideoQueueStatus } from './video-queue.js'
import { createFalQueueClient, httpUrl } from './fal-queue.js'
import { readResponseBytes, requestSignal } from './http.js'

export interface ImageQueueOptions {
  baseUrl: string
  headers?: Headers | Record<string, string>
  mediaOrigins?: readonly string[]
  allowMediaUrl?: (url: URL) => boolean
  fetch?: typeof globalThis.fetch
  onResponse?: (response: Response) => void | Promise<void>
}

export interface ImageQueueTicket {
  requestId: string
  statusUrl: string
  resultUrl: string
}

export interface ImageQueueWaitOptions {
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
}

export interface ImageQueueImage {
  type: 'image'
  mimeType: string
  data: string
}

export interface ImageQueueClient {
  submit: (route: string, payload: unknown, options?: { requestRoute?: string, signal?: AbortSignal }) => Promise<ImageQueueTicket>
  result: (ticket: ImageQueueTicket, options?: ImageQueueWaitOptions) => Promise<unknown>
  downloadImage: (url: string, signal?: AbortSignal) => Promise<ImageQueueImage>
}

interface StagedImageQueueClient extends ImageQueueClient {
  getStatus: (ticket: ImageQueueTicket, signal?: AbortSignal) => Promise<VideoQueueStatus>
  getResult: (ticket: ImageQueueTicket, signal?: AbortSignal) => Promise<unknown>
}

export function createImageQueueClient(options: ImageQueueOptions, onResultHeaders?: (headers: Headers) => void): StagedImageQueueClient {
  const queue = createFalQueueClient(options)
  const transport = options.fetch ?? globalThis.fetch
  const media = new Set(options.mediaOrigins?.map(value => httpUrl(value).origin) ?? [httpUrl(options.baseUrl).origin])
  return {
    submit: queue.submit,
    getStatus: queue.getStatus,
    getResult: queue.getResult,
    result: (ticket, wait) => queue.waitForResult(ticket, { ...wait, onResultHeaders }),
    async downloadImage(value, signal) {
      const url = httpUrl(value)
      if (!media.has(url.origin) && !options.allowMediaUrl?.(url))
        throw new Error('Image queue returned an unexpected media origin')
      const response = await transport(url, {
        signal: requestSignal(30_000, signal),
        redirect: 'error',
      })
      await options.onResponse?.(response)
      const mimeType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      if (!response.ok || !mimeType || !/^image\/(?:png|jpeg|webp|gif|avif)$/.test(mimeType)) {
        await response.body?.cancel()
        throw new Error('Image queue returned an invalid image')
      }
      const data = await readResponseBytes(response, 24 * 1024 * 1024)
      if (!data.length)
        throw new Error('Image queue returned an empty image')
      return {
        type: 'image',
        data: data.toString('base64'),
        mimeType,
      }
    },
  }
}
