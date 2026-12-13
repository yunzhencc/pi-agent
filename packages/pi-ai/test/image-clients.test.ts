import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import { createFalImageClient, createQiniuImageClient, createVolcengineImageClient } from '../src/index.js'

const referenceUrl = 'https://example.com/reference.png?signature=ab%2Fcd'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII='
const references = [
  { url: referenceUrl },
  { data: png, mimeType: 'image/png' },
]

describe('direct image generation clients', () => {
  it.each([
    {
      create: createFalImageClient,
      endpoint: 'https://queue.fal.run/fal-ai/flux-2/edit',
      authorization: 'Key test',
      media: 'https://v3.fal.media/image.png',
    },
    {
      create: createQiniuImageClient,
      endpoint: 'https://api.qnaigc.com/queue/google/nano-banana-2.1/edit',
      authorization: 'Bearer test',
      media: 'https://aitoken-image.qnaigc.com/image.png',
    },
  ])('sends mixed references directly to $endpoint', async ({ create, endpoint, authorization, media }) => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: 'request-1' }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(Response.json({
        images: [
          { url: media },
        ],
      }))
      .mockResolvedValueOnce(new Response(Buffer.from(png, 'base64'), {
        headers: { 'content-type': 'image/png' },
      }))
    const client = create({ apiKey: 'test', fetch })
    expect(await client.generateImages({ prompt: '白底', references, size: '1K' })).toMatchObject({
      stopReason: 'stop',
      responseId: 'request-1',
    })
    const [url, init] = fetch.mock.calls[0]
    expect(String(url)).toBe(endpoint)
    expect(new Headers(init?.headers).get('authorization')).toBe(authorization)
    expect(JSON.parse(init?.body as string)).toMatchObject({
      image_urls: [referenceUrl, `data:image/png;base64,${png}`],
    })
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(String(fetch.mock.calls.at(-1)?.[0])).toBe(media)
  })

  it('sends the same mixed inputs through the Volcengine synchronous protocol', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      data: [
        { b64_json: png, output_format: 'png' },
      ],
    }))
    const client = createVolcengineImageClient({ target: 'modelink', apiKey: 'test', fetch })
    expect(await client.generateImages({ prompt: '白底', references, size: '1K' })).toMatchObject({
      stopReason: 'stop',
      output: [
        { type: 'image', data: png },
      ],
    })
    const [url, init] = fetch.mock.calls[0]
    expect(String(url)).toBe('https://api.qnaigc.com/volcengine/v3/images/generations')
    expect(JSON.parse(init?.body as string)).toMatchObject({
      image: [referenceUrl, `data:image/png;base64,${png}`],
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects a non-HTTP reference without submitting', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const client = createFalImageClient({ apiKey: 'test', fetch })
    expect(await client.generateImages({
      prompt: '白底',
      references: [
        { url: 'file:///tmp/image.png' },
      ],
    })).toMatchObject({ stopReason: 'error', errorMessage: 'Invalid reference image URL' })
    expect(fetch).not.toHaveBeenCalled()
  })
})
