import { describe, expect, it, vi } from 'vitest'
import { createFalVideoClient } from '../src/index.js'

const url = 'https://v3.fal.media/files/video.mp4'
const job = 'https://queue.fal.run/fal-ai/wan-t2v/requests/test-job'

describe('fal.ai video queue', () => {
  it('submits Wan jobs and resumes polling with a serialized ticket', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: 'test-job' }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ status: 'IN_QUEUE' }))
      .mockResolvedValueOnce(Response.json({ status: 'IN_PROGRESS' }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(Response.json({
        video: { url },
      }))
      .mockResolvedValueOnce(Response.json({
        video: { url },
      }))
    const config = { apiKey: 'fal-test', fetch }
    const ticket = await createFalVideoClient(config).submit({
      prompt: 'A sailboat',
      resolution: '480p',
      aspectRatio: '16:9',
    })
    expect(ticket).toEqual({ requestId: 'test-job', statusUrl: `${job}/status`, resultUrl: job })
    const restored: typeof ticket = JSON.parse(JSON.stringify(ticket))
    const client = createFalVideoClient(config)
    expect(await client.getStatus(restored)).toBe('queued')
    expect(await client.waitForResult(restored, { pollIntervalMs: 1 })).toEqual({ url })
    expect(await client.getResult(restored)).toEqual({ url })
    expect(fetch.mock.calls.map(([endpoint, request]) => [
      String(endpoint),
      request?.method,
      new Headers(request?.headers).get('authorization'),
    ])).toEqual([
      ['https://queue.fal.run/fal-ai/wan-t2v', 'POST', 'Key fal-test'],
      [`${job}/status`, 'GET', 'Key fal-test'],
      [`${job}/status`, 'GET', 'Key fal-test'],
      [`${job}/status`, 'GET', 'Key fal-test'],
      [job, 'GET', 'Key fal-test'],
      [job, 'GET', 'Key fal-test'],
    ])
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      prompt: 'A sailboat',
      resolution: '480p',
      aspect_ratio: '16:9',
    })
  })

  it('rejects foreign queue endpoints and malformed results', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({
        video: { url: 'javascript:alert(1)' },
      }))
    const client = createFalVideoClient({ apiKey: 'fal-test', fetch })
    const ticket = { requestId: 'test-job', statusUrl: `${job}/status`, resultUrl: job }
    await expect(client.getResult({ ...ticket, resultUrl: 'https://example.com/job' }))
      .rejects
      .toThrow('unexpected endpoint')
    await expect(client.getResult(ticket)).rejects.toThrow('invalid video URL')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
