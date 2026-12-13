import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { generationJobResponse, queueMedia } from '../src/server/generation-api'
import { withIdleGenerationThread } from '../src/server/generation-queue'
import { claimSessionMode, readThreadPage } from '../src/server/history'

vi.mock(import('../src/server/media'), () => ({
  prepareQueuedMedia: async (request: Request) => ({
    threadId: new URL(request.url).searchParams.get('sessionId')!,
    stage: 'submit' as const,
    payload: {
      generation: {
        input: { mode: 'image', prompt: 'A forest', model: 'model' },
        modelName: 'Image model',
      },
      privateWorkerState: 'never return this to the browser',
    },
  }),
}) as typeof import('../src/server/media'))

it('admits one generation per session, exposes its public status and protects active sessions', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'example-generation-api-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('GENERATION_DB_PATH', join(directory, 'generation.sqlite'))
  try {
    const submit = (id: string) => queueMedia(new Request(`http://localhost/api/images?sessionId=${id}`, { method: 'POST' }), 'image')
    const status = (id: string, jobId: string) => generationJobResponse(new Request(`http://localhost/api/generation-jobs?threadId=${id}&jobId=${jobId}`))
    const results = await Promise.all([
      submit('thread'),
      submit('thread'),
    ])
    const accepted = results.find(response => response.status === 202)!
    expect(results.map(response => response.status).sort()).toEqual([202, 409])
    const { jobId } = await accepted.json()
    const response = await status('thread', jobId)
    expect(await response.json()).toEqual({
      job: {
        id: jobId,
        status: 'queued',
        generation: {
          input: { mode: 'image', prompt: 'A forest', model: 'model' },
          modelName: 'Image model',
        },
      },
    })
    expect(await (await status('other', jobId)).json()).toEqual({ job: null })
    expect(readThreadPage().sessions).toEqual([
      { id: 'thread', title: 'A forest' },
    ])
    const forbidden = vi.fn()
    expect(await withIdleGenerationThread('thread', forbidden)).toEqual({ busy: true })
    expect(forbidden).not.toHaveBeenCalled()
    expect(claimSessionMode('agent-thread', 'agent')).toBe(true)
    expect((await submit('agent-thread')).status).toBe(409)
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
