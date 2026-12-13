import type { FalVideoQueueTicket } from './fal-queue.js'
import type { VideoQueueClient } from './video-queue.js'
import { createFalQueueClient, readFalVideoResult } from './fal-queue.js'

export interface FalWanTextToVideoInput {
  prompt: string
  resolution?: '480p' | '580p' | '720p'
  aspectRatio?: '16:9' | '9:16'
}

export interface FalVideoClientOptions {
  apiKey: string
  fetch?: typeof globalThis.fetch
  baseUrl?: string
}

export function createFalVideoClient(config: FalVideoClientOptions): VideoQueueClient<FalWanTextToVideoInput, FalVideoQueueTicket> {
  const apiKey = config.apiKey.trim()
  if (!apiKey)
    throw new Error('fal.ai API key is required')
  const queue = createFalQueueClient({
    baseUrl: config.baseUrl ?? 'https://queue.fal.run',
    fetch: config.fetch,
    headers: { authorization: `Key ${apiKey}` },
  }, 'Video')
  return {
    submit: ({ prompt, resolution, aspectRatio }, options) => queue.submit('fal-ai/wan-t2v', {
      prompt,
      resolution,
      aspect_ratio: aspectRatio,
    }, options),
    getStatus: queue.getStatus,
    getResult: async (ticket, signal) => readFalVideoResult(await queue.getResult(ticket, signal), 'fal.ai'),
    waitForResult: async (ticket, options) => readFalVideoResult(await queue.waitForResult(ticket, options), 'fal.ai'),
  }
}
