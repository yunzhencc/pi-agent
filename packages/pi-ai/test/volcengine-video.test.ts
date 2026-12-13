import type { VolcengineVideoInput } from '../src/index.js'
import { describe, expect, it, vi } from 'vitest'
import { createVolcengineVideoClient, VOLCENGINE_VIDEO_MODELS } from '../src/index.js'

const endpoint = 'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks'
const image = 'https://example.com/frame.png'
const video = 'https://example.com/clip.mp4'
const audio = 'https://example.com/sound.mp3'
const result = {
  status: 'succeeded',
  content: { video_url: video },
}

describe('volcengine Seedance video client', () => {
  const cases = [
    [
      'doubao-seedance-2-5-260628',
      { type: 'text', prompt: 'A paper boat' },
      [
        { type: 'text', text: 'A paper boat' },
      ],
    ],
    [
      'doubao-seedance-2-5-flash-261115',
      { type: 'image', imageUrl: image },
      [
        {
          type: 'image_url',
          image_url: { url: image },
          role: 'first_frame',
        },
      ],
    ],
    [
      'doubao-seedance-2-0-260128',
      { type: 'image', imageUrl: image, tailImageUrl: image },
      [
        {
          type: 'image_url',
          image_url: { url: image },
          role: 'first_frame',
        },
        {
          type: 'image_url',
          image_url: { url: image },
          role: 'last_frame',
        },
      ],
    ],
    [
      'doubao-seedance-2-0-fast-260128',
      {
        type: 'reference',
        media: [
          { type: 'image', url: image },
          { type: 'video', url: video },
          { type: 'audio', url: audio },
        ],
      },
      [
        {
          type: 'image_url',
          image_url: { url: image },
          role: 'reference_image',
        },
        {
          type: 'video_url',
          video_url: { url: video },
          role: 'reference_video',
        },
        {
          type: 'audio_url',
          audio_url: { url: audio },
          role: 'reference_audio',
        },
      ],
    ],
    [
      'doubao-seedance-2-0-mini-260615',
      { type: 'text', prompt: 'A paper boat' },
      [
        { type: 'text', text: 'A paper boat' },
      ],
    ],
  ] satisfies [string, VolcengineVideoInput, Record<string, unknown>[]][]

  it.each(cases)('submits %s and resumes a saved ticket', async (model, input, content) => {
    expect(VOLCENGINE_VIDEO_MODELS[model]).toBeDefined()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ id: 'cgt-test' }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ status: 'running' }))
      .mockResolvedValueOnce(Response.json(result))
    const client = createVolcengineVideoClient({ apiKey: 'test', fetch })
    const ticket = await client.submit({
      ...input,
      model,
      resolution: '480p',
      generateAudio: false,
    })
    expect(await client.waitForResult(JSON.parse(JSON.stringify(ticket)), { pollIntervalMs: 1 })).toEqual({ url: video })
    expect(fetch.mock.calls.map(([url, request]) => [
      String(url),
      request?.method,
      new Headers(request?.headers).get('authorization'),
    ])).toEqual([
      [endpoint, 'POST', 'Bearer test'],
      ...Array.from({ length: 3 }, () => [`${endpoint}/cgt-test`, 'GET', 'Bearer test']),
    ])
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model,
      content,
      resolution: '480p',
      generate_audio: false,
    })
  })

  it('does not retry submission or poll an expired task', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ status: 'expired' }))
    const client = createVolcengineVideoClient({ apiKey: 'test', fetch })
    await expect(client.submit({ type: 'text', prompt: 'A paper boat' })).rejects.toThrow('HTTP 503')
    await expect(client.waitForResult({ requestId: 'cgt-test' })).rejects.toThrow('expired')
    await expect(client.getStatus({ requestId: '../other' })).rejects.toThrow('task ID')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
