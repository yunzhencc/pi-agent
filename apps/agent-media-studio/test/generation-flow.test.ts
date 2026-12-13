import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { generationJobResponse, queueMedia } from '../src/server/generation-api'
import { startGenerationWorker } from '../src/server/generation-queue'
import { readHistory } from '../src/server/history'
import { executeQueuedMedia, hasPublishedQueuedMedia, serveMedia } from '../src/server/media'

it('publishes and serves a queued image through the real worker and API', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'example-generation-flow-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('GENERATION_DB_PATH', join(directory, 'generation.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'mock-generation-flow')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVyQAAAAASUVORK5CYII=', 'base64')
  const provider = vi.fn()
    .mockResolvedValueOnce(Response.json({ request_id: 'flow-provider-task' }))
    .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
    .mockResolvedValueOnce(Response.json({
      images: [
        { url: 'https://aitoken-image.qnaigc.com/flow.png' },
      ],
    }))
    .mockResolvedValueOnce(new Response(png, {
      headers: { 'content-type': 'image/png' },
    }))
  vi.stubGlobal('fetch', provider)
  const controller = new AbortController()
  const worker = startGenerationWorker(executeQueuedMedia, {
    hasPublished: hasPublishedQueuedMedia,
    signal: controller.signal,
  })
  try {
    const submit = await queueMedia(new Request('http://localhost/api/images?sessionId=flow', {
      method: 'POST',
      body: JSON.stringify({ prompt: 'A forest' }),
    }), 'image')
    expect(submit.status).toBe(202)
    const { jobId } = await submit.json()
    await expect.poll(async () => {
      const response = await generationJobResponse(new Request(`http://localhost/api/generation-jobs?threadId=flow&jobId=${jobId}`))
      return (await response.json()).job.status
    }, { timeout: 4000 }).toBe('completed')
    expect(provider).toHaveBeenCalledTimes(4)
    const history = readHistory('flow')
    expect(history).toHaveLength(2)
    expect(history[0].id).toBe(jobId)
    const object = await serveMedia(new Request(`http://localhost/api/images?sessionId=flow&file=${history[1].image}`))
    expect(object.status).toBe(200)
    expect(Buffer.from(await object.arrayBuffer())).toEqual(png)
  }
  finally {
    controller.abort()
    await worker
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
