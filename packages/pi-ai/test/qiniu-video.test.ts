import type { QiniuKling26VideoInput, QiniuKlingO1VideoInput, QiniuWanVideoInput } from '../src/index.js'
import { describe, expect, it, vi } from 'vitest'
import { createQiniuVideoClient } from '../src/index.js'

const host = 'https://api.qnaigc.com/queue/fal-ai/kling-video'
const requestId = 'qvideo-test'
const job = `${host}/requests/${requestId}`
const videoUrl = 'https://aitoken-video.qnaigc.com/clip.mp4?token=signed'

describe('modelink Kling 2.6', () => {
  const imageUrl = 'https://example.com/start.png'
  const tailImageUrl = 'https://example.com/end.png'
  const motionUrl = 'https://example.com/motion.mp4'

  it.each([
    {
      route: 'pro/text-to-video',
      input: {
        type: 'text',
        prompt: 'A sailboat',
        duration: 5,
        aspectRatio: '16:9',
        generateAudio: false,
      },
      payload: {
        prompt: 'A sailboat',
        duration: '5',
        aspect_ratio: '16:9',
        generate_audio: false,
      },
    },
    {
      route: 'pro/image-to-video',
      input: {
        type: 'image',
        prompt: 'A sailboat',
        imageUrl,
        tailImageUrl,
        generateAudio: true,
      },
      payload: {
        prompt: 'A sailboat',
        start_image_url: imageUrl,
        end_image_url: tailImageUrl,
        generate_audio: true,
      },
    },
    ...(['standard', 'pro'] as const).map(mode => ({
      route: `${mode}/motion-control`,
      input: {
        type: 'motion-control' as const,
        mode,
        imageUrl,
        videoUrl: motionUrl,
        characterOrientation: 'video' as const,
        keepOriginalSound: false,
      },
      payload: {
        image_url: imageUrl,
        video_url: motionUrl,
        character_orientation: 'video',
        keep_original_sound: false,
      },
    })),
  ] satisfies { route: string, input: QiniuKling26VideoInput, payload: Record<string, unknown> }[])('submits and retrieves $route', async ({ route, input, payload }) => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: requestId }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(Response.json({
        video: { url: videoUrl },
      }))
    const client = createQiniuVideoClient({ apiKey: 'qiniu-test', model: 'kling-v2-6', fetch })
    const ticket = await client.submit(input)
    expect(await client.waitForResult(ticket)).toEqual({ url: videoUrl })
    expect(fetch.mock.calls.map(([url, request]) => [
      String(url),
      request?.method,
      new Headers(request?.headers).get('authorization'),
    ])).toEqual([
      [`${host}/v2.6/${route}`, 'POST', 'Key qiniu-test'],
      [`${job}/status`, 'GET', 'Key qiniu-test'],
      [job, 'GET', 'Key qiniu-test'],
    ])
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(payload)
  })
})

describe('modelink Kling Video O1', () => {
  const imageUrl = 'https://example.com/start.png'
  const tailImageUrl = 'https://example.com/end.png'
  const videoUrl = 'https://example.com/source.mp4'

  type WithoutPrompt<Input> = Input extends { prompt: string } ? Omit<Input, 'prompt'> : never

  it.each([
    [
      'pro/text-to-video',
      { type: 'text', duration: 5 },
      { duration: '5' },
    ],
    [
      'standard/image-to-video',
      { type: 'image', mode: 'standard', imageUrl },
      { start_image_url: imageUrl },
    ],
    [
      'pro/image-to-video',
      { type: 'image', imageUrl, tailImageUrl },
      { start_image_url: imageUrl, end_image_url: tailImageUrl },
    ],
    [
      'pro/reference-to-video',
      {
        type: 'reference',
        imageUrls: [imageUrl],
        duration: 3,
        elements: [
          { elementId: 'qasset://qasset-example' },
        ],
      },
      {
        image_urls: [imageUrl],
        duration: '3',
        elements: [
          { element_id: 'qasset://qasset-example' },
        ],
      },
    ],
    [
      'pro/video-to-video/reference',
      {
        type: 'video-reference',
        videoUrl,
        duration: 10,
        aspectRatio: '9:16',
      },
      { video_url: videoUrl, duration: '10', aspect_ratio: '9:16' },
    ],
    [
      'pro/video-to-video/edit',
      { type: 'video-edit', videoUrl, keepAudio: false },
      { video_url: videoUrl, keep_audio: false },
    ],
  ] satisfies [string, WithoutPrompt<QiniuKlingO1VideoInput>, Record<string, unknown>][])('submits %s', async (route, input, payload) => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: requestId }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(Response.json({
        video: { url: videoUrl },
      }))
    const client = createQiniuVideoClient({ apiKey: 'qiniu-test', model: 'kling-video-o1', fetch })
    const prompt = 'A sailboat'
    const ticket = await client.submit({ ...input, prompt })
    expect(await client.waitForResult(ticket)).toEqual({ url: videoUrl })
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${host}/o1/${route}`, `${job}/status`, job])
    const request = fetch.mock.calls[0][1]
    expect(new Headers(request?.headers).get('authorization')).toBe('Key qiniu-test')
    expect(JSON.parse(String(request?.body))).toEqual({ prompt, ...payload })
  })
})

describe.each(['alibaba/wan-3.0', 'alibaba/wan-3.0-prime'] as const)('modelink %s', (model) => {
  const first = 'https://example.com/first.jpg'
  const last = 'https://example.com/last.jpg'
  const references = [
    { type: 'reference_image', url: first },
    { type: 'reference_video', url: 'https://example.com/source.mp4' },
    { type: 'reference_audio', url: 'https://example.com/source.mp3' },
    { type: 'link', url: 'https://example.com/story' },
  ] as const
  const cases = [
    { type: 'text', prompt: 'A sailboat' },
    { type: 'image', imageUrl: first },
    { type: 'start-end', imageUrl: first, tailImageUrl: last },
    { type: 'reference', media: references },
  ] satisfies QiniuWanVideoInput[]
  const mediaByMode = {
    'text': undefined,
    'image': [
      { type: 'first_frame', url: first },
    ],
    'start-end': [
      { type: 'first_frame', url: first },
      { type: 'last_frame', url: last },
    ],
    'reference': references,
  }

  it.each(cases)('submits $type and reads the video result', async (input) => {
    const path = `https://api.qnaigc.com/queue/${model}`
    const result = {
      video: { url: videoUrl },
    }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: requestId }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(Response.json({ result }))
      .mockResolvedValueOnce(Response.json(result))
    const client = createQiniuVideoClient({ apiKey: 'qiniu-test', model, fetch })
    const ticket = await client.submit({
      ...input,
      duration: 2,
      resolution: '480P',
      aspectRatio: '16:9',
      audio: false,
    })
    expect(await client.waitForResult(ticket)).toEqual({ url: videoUrl })
    expect(await client.getResult(ticket)).toEqual({ url: videoUrl })
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      `${path}/${input.type}-to-video`,
      `${path}/requests/${requestId}/status`,
      `${path}/requests/${requestId}`,
      `${path}/requests/${requestId}`,
    ])
    for (const [, request] of fetch.mock.calls)
      expect(new Headers(request?.headers).get('authorization')).toBe('Bearer qiniu-test')
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      ...(input.type === 'text'
        ? { prompt: input.prompt }
        : { media: mediaByMode[input.type] }),
      duration: 2,
      resolution: '480P',
      ratio: '16:9',
      audio: false,
    })
  })
})

describe('modelink Kling 2.5 Turbo', () => {
  it.each(['text', 'image'] as const)('submits and retrieves %s-to-video', async (type) => {
    const input = type === 'text'
      ? { type, prompt: 'A sailboat', aspectRatio: '16:9' } as const
      : {
          type,
          prompt: 'A sailboat',
          mode: 'standard',
          imageUrl: 'https://example.com/start.jpg',
          tailImageUrl: 'https://example.com/end.jpg',
        } as const
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: requestId }))
      .mockResolvedValueOnce(Response.json({
        status: 'IN_PROGRESS',
        detail: { msg: 'Processing' },
      }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED', detail: null }))
      .mockResolvedValueOnce(Response.json({
        video: { url: videoUrl },
      }))
    const client = createQiniuVideoClient({ apiKey: 'qiniu-test', fetch })
    const ticket = await client.submit({ ...input, duration: 5 })
    expect(ticket).toEqual({ requestId, statusUrl: `${job}/status`, resultUrl: job })
    expect(await client.getStatus(ticket)).toBe('running')
    expect(await client.waitForResult(ticket)).toEqual({ url: videoUrl })
    expect(fetch.mock.calls.map(([url, request]) => [
      String(url),
      request?.method,
      new Headers(request?.headers).get('authorization'),
    ])).toEqual([
      [`${host}/v2.5-turbo/${type === 'text'
        ? 'pro'
        : 'standard'}/${type}-to-video`, 'POST', 'Key qiniu-test'],
      [`${job}/status`, 'GET', 'Key qiniu-test'],
      [`${job}/status`, 'GET', 'Key qiniu-test'],
      [job, 'GET', 'Key qiniu-test'],
    ])
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      prompt: 'A sailboat',
      duration: '5',
      ...(input.type === 'text'
        ? { aspect_ratio: input.aspectRatio }
        : { image_url: input.imageUrl, tail_image_url: input.tailImageUrl }),
    })
  })

  it('treats a completed task with error detail as failed', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
      status: 'COMPLETED',
      detail: { msg: 'Generation failed' },
    }))
    const client = createQiniuVideoClient({ apiKey: 'qiniu-test', fetch })
    const ticket = { requestId, statusUrl: `${job}/status`, resultUrl: job }
    expect(await client.getStatus(ticket)).toBe('failed')
    await expect(client.waitForResult(ticket)).rejects.toThrow('Video queue task failed')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

it('routes Seedance 2.5 Flash modes and polls the shared Seedance queue', async () => {
  const route = 'https://api.qnaigc.com/queue/bytedance/seedance-2.5'
  const job = `${route}/requests/${requestId}`
  const image = 'https://example.com/first.jpg'
  const tail = 'https://example.com/last.jpg'
  const reference = 'https://example.com/clip.mp4'
  const fetch = vi.fn<typeof globalThis.fetch>()
  const client = createQiniuVideoClient({
    model: 'bytedance/doubao-seedance-2-5-flash-261115',
    apiKey: 'test-key',
    fetch,
  })
  const options = { prompt: 'A river in motion', duration: 8, generateAudio: false }
  fetch.mockResolvedValueOnce(Response.json({ request_id: requestId }))
  await client.submit({ ...options, type: 'text', aspectRatio: '16:9' })
  fetch.mockResolvedValueOnce(Response.json({ request_id: requestId }))
  await client.submit({
    ...options,
    type: 'image',
    imageUrl: image,
    tailImageUrl: tail,
  })
  fetch.mockResolvedValueOnce(Response.json({ request_id: requestId }))
    .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
    .mockResolvedValueOnce(Response.json({
      result: {
        video: { url: videoUrl },
      },
    }))
  const ticket = await client.submit({
    ...options,
    type: 'reference',
    videoUrls: [reference],
  })
  expect(await client.waitForResult(ticket)).toEqual({ url: videoUrl })
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    `${route}/flash/text-to-video`,
    `${route}/flash/image-to-video`,
    `${route}/flash/reference-to-video`,
    `${job}/status`,
    job,
  ])
  expect(new Headers(fetch.mock.calls[2][1]?.headers).get('authorization')).toBe('Key test-key')
  expect(fetch.mock.calls.slice(0, 3).map(([, request]) => JSON.parse(String(request?.body)))).toEqual([
    {
      prompt: options.prompt,
      duration: '8',
      generate_audio: false,
      aspect_ratio: '16:9',
    },
    {
      prompt: options.prompt,
      duration: '8',
      generate_audio: false,
      image_url: image,
      end_image_url: tail,
    },
    {
      prompt: options.prompt,
      duration: '8',
      generate_audio: false,
      video_urls: [reference],
    },
  ])
})
