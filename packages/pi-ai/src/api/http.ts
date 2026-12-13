import { Buffer } from 'node:buffer'

export async function readResponseBytes(response: Response, limit: number): Promise<Buffer> {
  const stream = response.body?.getReader()
  if (!stream)
    throw new Error('HTTP response body is empty')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { value, done } = await stream.read()
      if (done)
        return Buffer.concat(chunks, length)
      length += value.byteLength
      if (length > limit) {
        await stream.cancel()
        throw new Error('HTTP response exceeded the size limit')
      }
      chunks.push(value)
    }
  }
  finally {
    stream.releaseLock()
  }
}

export function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal
    ? AbortSignal.any([signal, timeout])
    : timeout
}
