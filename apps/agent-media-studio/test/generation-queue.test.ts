import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { enqueueGeneration, readGeneration } from '../src/server/generation-queue'

it('shares delivery slots across workers without blocking submission and polling', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'example-generation-queue-'))
  const database = join(directory, 'queue.sqlite')
  const deliveryGate = join(directory, 'release')
  vi.stubEnv('GENERATION_DB_PATH', database)
  const workerSource = `
    import { existsSync } from 'node:fs'
    import { setTimeout } from 'node:timers/promises'
    import { startGenerationWorker } from ${JSON.stringify(new URL('../src/server/generation-queue.ts', import.meta.url).href)}
    await startGenerationWorker(async (task, signal) => {
      if (task.stage === 'submit')
        return { stage: 'poll', payload: { accepted: true }, delayMs: 20 }
      while (task.stage === 'deliver' && !existsSync(process.env.TEST_DELIVERY_GATE))
        await setTimeout(20, undefined, { signal })
      return { status: 'succeeded', result: task.payload }
    })
  `
  let workers: ReturnType<typeof spawn>[] = []
  let exited: Promise<unknown>[] = []
  try {
    const deliveries = ['first', 'second', 'third']
    for (const id of deliveries) {
      await enqueueGeneration({
        id,
        threadId: id,
        stage: 'deliver',
        payload: {},
      })
      await delay(5)
    }
    const legacy = new DatabaseSync(database)
    try {
      const changed = legacy.prepare(`
        UPDATE queue_jobs SET queue = 'generation', data = json_set(data, '$.queue', 'generation')
        WHERE json_extract(data, '$.payload.id') = 'first'
      `).run()
      expect(changed.changes).toBe(1)
    }
    finally {
      legacy.close()
    }
    workers = [1, 2].map(() => spawn(process.execPath, ['--input-type=module', '--eval', workerSource], {
      env: {
        ...process.env,
        TEST_DELIVERY_GATE: deliveryGate,
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    }))
    exited = workers.map(worker => once(worker, 'exit'))
    await expect.poll(
      () => Promise.all(deliveries.map(async id => (await readGeneration(id))?.status)),
      { timeout: 3000 },
    ).toEqual(['running', 'running', 'queued'])

    await enqueueGeneration({
      id: 'submission',
      threadId: 'submission',
      stage: 'submit',
      payload: {},
    })
    await expect.poll(async () => (await readGeneration('submission'))?.result, { timeout: 3000 }).toEqual({ accepted: true })
    const running = await Promise.all(deliveries.map(async id => (await readGeneration(id))?.status))
    expect(running).toEqual(['running', 'running', 'queued'])

    const inspection = new DatabaseSync(database, { readOnly: true })
    try {
      const revision = inspection.prepare('SELECT id, revision FROM generation_tasks WHERE stage = \'deliver\' AND status = \'queued\'')
      const waiting = revision.all()
      expect(waiting).toEqual([
        {
          id: 'third',
          revision: 0,
        },
      ])
      const jobs = inspection.prepare('SELECT id, status FROM queue_jobs WHERE json_extract(data, \'$.payload.id\') = ?')
      const initialJobs = jobs.all(String(waiting[0].id))
      expect(initialJobs).toEqual([
        {
          id: expect.any(String),
          status: 'pending',
        },
      ])
      await delay(600)
      expect(revision.all()).toEqual(waiting)
      expect(jobs.all(String(waiting[0].id))).toEqual(initialJobs)
    }
    finally {
      inspection.close()
    }

    writeFileSync(deliveryGate, '')
    await expect.poll(async () => {
      const tasks = await Promise.all(deliveries.map(readGeneration))
      return tasks.every(task => task?.status === 'succeeded')
    }, { timeout: 3000 }).toBe(true)
  }
  finally {
    for (const worker of workers)
      worker.kill('SIGKILL')
    await Promise.all(exited)
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
}, 12_000)
