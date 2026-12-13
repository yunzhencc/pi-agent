import { isRecord } from '@earendil-works/pi-ai/api/json-request'
import { readResponseBytes, requestSignal } from './http.js'

export interface VolcengineImageRequest {
  model: string
  prompt?: string
  image?: string | readonly string[]
  size?: string
  response_format?: 'url' | 'b64_json'
  output_format?: 'png' | 'jpeg'
  background?: 'auto' | 'opaque' | 'transparent'
  watermark?: boolean
  layer_decomposition?: boolean
  layer_decomposition_options?: {
    max_images?: number
    text_recognition?: boolean
  }
}

export interface VolcengineImage {
  url?: string
  b64_json?: string
  size?: string
  output_format?: 'png' | 'jpeg'
  background?: 'opaque' | 'transparent'
  z_index?: number
  name?: string
  description?: string
  bounding_box?: {
    absolute?: readonly [number, number, number, number]
    normalized?: readonly [number, number, number, number]
  }
  text_recognition?: {
    text: string
    lines?: readonly Record<string, unknown>[]
  }
}

export interface VolcengineImageResponse {
  data: VolcengineImage[]
  created?: number
  model?: string
  requestId?: string
  usage?: Record<string, unknown>
}

export interface VolcengineImagesClientOptions {
  endpoint: string
  apiKey: string
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
  headers?: Headers | Record<string, string>
  onResponse?: (response: Response) => void | Promise<void>
}

export interface VolcengineImagesClient {
  generate: (input: VolcengineImageRequest, signal?: AbortSignal) => Promise<VolcengineImageResponse>
}

function coordinates(value: unknown): boolean {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isSafeInteger)
}

function validBoundingBox(value: unknown): boolean {
  return isRecord(value)
    && (value.absolute === undefined || coordinates(value.absolute))
    && (value.normalized === undefined || coordinates(value.normalized))
}

function validRecognition(value: unknown): boolean {
  return isRecord(value) && typeof value.text === 'string'
    && (value.lines === undefined || (Array.isArray(value.lines) && value.lines.every(isRecord)))
}

function imageFromResponse(input: unknown): VolcengineImage {
  if (!isRecord(input) || input.error || (!input.url && !input.b64_json))
    throw new Error('Volcengine returned a missing or failed image')
  const value = Object.fromEntries(Object.entries(input).filter(([, field]) => field !== null))
  const stringFields = [
    'url',
    'b64_json',
    'size',
    'name',
    'description',
  ]
  if (stringFields.some(name => value[name] !== undefined && typeof value[name] !== 'string'))
    throw new Error('Volcengine returned invalid image fields')
  if (value.z_index !== undefined && (typeof value.z_index !== 'number' || !Number.isSafeInteger(value.z_index) || value.z_index < 0))
    throw new Error('Volcengine returned an invalid layer index')
  if (value.output_format !== undefined && value.output_format !== 'png' && value.output_format !== 'jpeg')
    throw new Error('Volcengine returned an invalid image format')
  if (value.background !== undefined && value.background !== 'opaque' && value.background !== 'transparent')
    throw new Error('Volcengine returned an invalid image background')
  if (value.bounding_box !== undefined && !validBoundingBox(value.bounding_box))
    throw new Error('Volcengine returned an invalid layer bounding box')
  if (value.text_recognition !== undefined && !validRecognition(value.text_recognition))
    throw new Error('Volcengine returned invalid OCR data')
  return value
}

export function createVolcengineImagesClient(options: VolcengineImagesClientOptions): VolcengineImagesClient {
  const endpoint = new URL(options.endpoint)
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw new Error('Invalid Volcengine image endpoint')
  const key = options.apiKey.trim()
  if (!key)
    throw new Error('Volcengine image API key is required')
  const headers = new Headers(options.headers)
  headers.set('authorization', `Bearer ${key}`)
  headers.set('content-type', 'application/json')
  const transport = options.fetch ?? globalThis.fetch

  return {
    async generate(input, signal) {
      const timeout = requestSignal(options.timeoutMs ?? 180_000, signal)
      timeout.throwIfAborted()
      const response = await transport(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
        signal: timeout,
        redirect: 'error',
      })
      await options.onResponse?.(response)
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`Volcengine image request returned HTTP ${response.status}`)
      }
      const body: unknown = JSON.parse((await readResponseBytes(response, 64 * 1024 * 1024)).toString('utf8'))
      if (!isRecord(body) || body.error || !Array.isArray(body.data) || !body.data.length)
        throw new Error('Volcengine returned no image data')
      return {
        data: body.data.map(imageFromResponse),
        created: typeof body.created === 'number'
          ? body.created
          : undefined,
        model: typeof body.model === 'string'
          ? body.model
          : undefined,
        requestId: response.headers.get('x-request-id') ?? response.headers.get('x-tt-logid') ?? undefined,
        usage: isRecord(body.usage)
          ? body.usage
          : undefined,
      }
    },
  }
}
