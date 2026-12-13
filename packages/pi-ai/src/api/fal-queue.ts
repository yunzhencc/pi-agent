import type { VideoQueueResult } from './video-queue.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { isRecord } from '@earendil-works/pi-ai/api/json-request'
import { readResponseBytes, requestSignal } from './http.js'

interface FalQueueOptions {
  baseUrl: string
  headers?: Headers | Record<string, string>
  fetch?: typeof globalThis.fetch
  onResponse?: (response: Response) => void | Promise<void>
}

interface FalQueueTicket {
  requestId: string
  statusUrl: string
  resultUrl: string
}

export type { FalQueueTicket as FalVideoQueueTicket }

interface FalQueueWaitOptions {
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
  onResultHeaders?: (headers: Headers) => void
}

class QueueHttpError extends Error {
  constructor(readonly status: number, kind: string) {
    super(`${kind} queue request returned HTTP ${status}`)
  }
}

export function httpUrl(value: string, kind = 'Image'): URL {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error(`Invalid ${kind.toLowerCase()} queue URL`)
  return url
}

function routePath(route: string, kind: string): string {
  if (!/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(route))
    throw new Error(`Invalid ${kind.toLowerCase()} queue route`)
  return route
}

function record(value: unknown, kind: string): Record<string, unknown> {
  if (!isRecord(value))
    throw new Error(`${kind} queue returned an invalid response`)
  return value
}

type FalQueueStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

function taskStatus(value: unknown, kind: string): FalQueueStatus {
  const { status, error, detail } = record(value, kind)
  if (status === 'IN_QUEUE')
    return 'queued'
  if (status === 'IN_PROGRESS')
    return 'running'
  if (status === 'CANCELLED')
    return 'cancelled'
  if (status === 'FAILED' || error)
    return 'failed'
  if (status === 'COMPLETED') {
    return detail == null
      ? 'completed'
      : 'failed'
  }
  throw new Error(`${kind} queue returned an unknown task status`)
}

function transient(error: unknown): boolean {
  return error instanceof QueueHttpError && (error.status === 429 || error.status >= 500)
}

interface FalQueueClient {
  submit: (route: string, payload: unknown, options?: { requestRoute?: string, signal?: AbortSignal }) => Promise<FalQueueTicket>
  getStatus: (ticket: FalQueueTicket, signal?: AbortSignal) => Promise<FalQueueStatus>
  getResult: (ticket: FalQueueTicket, signal?: AbortSignal) => Promise<unknown>
  waitForResult: (ticket: FalQueueTicket, options?: FalQueueWaitOptions) => Promise<unknown>
}

export function createFalQueueClient(options: FalQueueOptions, kind = 'Image'): FalQueueClient {
  const base = httpUrl(options.baseUrl, kind)
  if (base.search)
    throw new Error(`${kind} queue base URL must not have a query`)
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/`
  const transport = options.fetch ?? globalThis.fetch

  function queueUrl(value: string): URL {
    const url = httpUrl(new URL(value, base).href, kind)
    if (url.origin !== base.origin || (!url.pathname.startsWith(base.pathname) || /%2f|%5c/i.test(url.pathname)))
      throw new Error(`${kind} queue returned an unexpected endpoint`)
    return url
  }

  async function json(url: URL, signal: AbortSignal, body?: string, onHeaders?: (headers: Headers) => void): Promise<unknown> {
    signal.throwIfAborted()
    const headers = new Headers(options.headers)
    if (body !== undefined)
      headers.set('content-type', 'application/json')
    const response = await transport(url, {
      method: body === undefined
        ? 'GET'
        : 'POST',
      body,
      headers,
      signal,
      redirect: 'error',
    })
    await options.onResponse?.(response)
    if (!response.ok) {
      await response.body?.cancel()
      throw new QueueHttpError(response.status, kind)
    }
    onHeaders?.(response.headers)
    return JSON.parse((await readResponseBytes(response, 1024 * 1024)).toString('utf8'))
  }

  async function readEventually(url: URL, signal: AbortSignal, interval: number, onHeaders?: (headers: Headers) => void): Promise<unknown> {
    while (true) {
      try {
        return await json(url, signal, undefined, onHeaders)
      }
      catch (error) {
        if (!transient(error))
          throw error
        await sleep(interval, undefined, { signal })
      }
    }
  }

  return {
    async submit(route, payload, { requestRoute = route, signal } = {}) {
      const fallback = routePath(requestRoute, kind)
      const body = JSON.stringify(payload)
      if (body === undefined)
        throw new Error(`${kind} queue requires a JSON payload`)
      const response = record(await json(queueUrl(routePath(route, kind)), requestSignal(60_000, signal), body), kind)
      const id = response.request_id
      if (typeof id !== 'string' || !/^[\w-][\w.-]*$/.test(id))
        throw new Error(`${kind} queue did not return a valid request ID`)
      const path = `${fallback}/requests/${id}`
      return {
        requestId: id,
        statusUrl: queueUrl(typeof response.status_url === 'string'
          ? response.status_url
          : `${path}/status`).href,
        resultUrl: queueUrl(typeof response.response_url === 'string'
          ? response.response_url
          : path).href,
      }
    },
    async getStatus(ticket, signal) {
      return taskStatus(await json(queueUrl(ticket.statusUrl), requestSignal(60_000, signal)), kind)
    },
    async getResult(ticket, signal) {
      return json(queueUrl(ticket.resultUrl), requestSignal(60_000, signal))
    },
    async waitForResult(ticket, { signal, pollIntervalMs = 1000, timeoutMs = 180_000, onResultHeaders } = {}) {
      if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs <= 0)
        throw new RangeError('pollIntervalMs must be a positive integer')
      const statusUrl = queueUrl(ticket.statusUrl)
      const resultUrl = queueUrl(ticket.resultUrl)
      const waitSignal = requestSignal(timeoutMs, signal)
      while (true) {
        const status = taskStatus(await readEventually(statusUrl, waitSignal, pollIntervalMs), kind)
        if (status === 'completed')
          return readEventually(resultUrl, waitSignal, pollIntervalMs, onResultHeaders)
        if (status === 'failed' || status === 'cancelled')
          throw new Error(`${kind} queue task failed`)
        await sleep(pollIntervalMs, undefined, { signal: waitSignal })
      }
    },
  }
}

export function readFalVideoResult(response: unknown, provider: string): VideoQueueResult {
  if (!response || typeof response !== 'object' || !('video' in response)
    || !response.video || typeof response.video !== 'object' || !('url' in response.video)
    || typeof response.video.url !== 'string') {
    throw new Error(`${provider} did not return a video URL`)
  }
  const url = URL.parse(response.video.url)
  if (!url || url.protocol !== 'https:' || url.username || url.password)
    throw new Error(`${provider} returned an invalid video URL`)
  return { url: response.video.url }
}
