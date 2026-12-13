import assert from 'node:assert/strict'
import { afterEach, it, vi } from 'vitest'
import { requestMedia, waitForMediaJob } from '../src/pages/studio/api/media'

const input = {
  mode: 'image',
  model: 'test-image',
  prompt: 'A draft',
  settings: { size: '1K', aspectRatio: '1:1', count: 1 },
} as const
const generation = { modelName: 'Test Image', input }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('uses the accepted job ID and recovers polling after a temporary network error', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ jobId: 'job-1' }, { status: 202 }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({
      job: { id: 'job-1', status: 'running', generation },
    }))
    .mockResolvedValueOnce(Response.json({
      job: { id: 'job-1', status: 'completed', generation },
    }))
  vi.stubGlobal('fetch', fetch)

  const jobId = await requestMedia('thread 1', input)
  const pending = vi.fn()
  const result = waitForMediaJob('thread 1', jobId, new AbortController().signal, pending)
  await vi.advanceTimersByTimeAsync(3_000)
  assert.equal((await result)?.status, 'completed')
  assert.equal(fetch.mock.calls[1][0], '/api/generation-jobs?threadId=thread+1&jobId=job-1')
  assert.equal(pending.mock.calls[0][0].status, 'running')
})

it('stops polling when the job tracker is disposed during backoff', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  const result = waitForMediaJob('thread-1', 'job-1', controller.signal, () => {})
  const aborted = assert.rejects(result, { name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(100)
  controller.abort()
  await aborted
  await vi.advanceTimersByTimeAsync(10_000)
  assert.equal(fetch.mock.calls.length, 1)
})
