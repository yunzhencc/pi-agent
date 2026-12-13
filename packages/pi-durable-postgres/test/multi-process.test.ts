import type { ChildProcess } from 'node:child_process'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { openPostgresStorage } from '@yunzhen/pi-durable-postgres'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import { expect, it, vi } from 'vitest'

const worker = fileURLToPath(new URL('./fixtures/storage-process.ts', import.meta.url))
const entry = (id: number, seq: number, data: string) => ({ id, seq, data, kind: 'note' })

async function request(child: ChildProcess, action: string, key: string): Promise<unknown> {
  const answer = once(child, 'message', {
    signal: AbortSignal.timeout(15000),
  })
  child.send({ action, key })
  const [message] = await answer
  if (message.error)
    throw new Error(message.error)
  return message
}

it('isolates concurrent writers and resumes a storage key after its original process exits', async () => {
  const databaseDir = await mkdtemp(join(tmpdir(), 'pi-durable-pg-process-'))
  const port = 30000 + Math.floor(Math.random() * 20000)
  const postgres = new EmbeddedPostgres({
    databaseDir,
    port,
    user: 'postgres',
    password: 'test',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: [
      '-h',
      '127.0.0.1',
      '-c',
      'unix_socket_directories=',
    ],
  })
  const url = `postgres://postgres:test@127.0.0.1:${port}/postgres`
  const pool = new pg.Pool({ connectionString: url })
  let started = false
  const workers = new Map<ChildProcess, Promise<unknown[]>>()
  const launch = () => {
    const child = fork(worker, [], {
      env: { ...process.env, TEST_PROCESS_DATABASE_URL: url },
      execArgv: ['--experimental-strip-types'],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    workers.set(child, once(child, 'exit'))
    return child
  }

  try {
    await postgres.initialise()
    await postgres.start()
    started = true

    // Install a fence so both processes must reach their own write transaction
    // before either can commit. The parent never opens or writes either store.
    const setup = await openPostgresStorage({ pool, namespace: 'fixture', storageKey: 'schema' })
    await setup.close(BACKGROUND_CONTEXT)
    await pool.query(`
      CREATE FUNCTION test_wait_for_both() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock_shared(734032);
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_wait_for_both BEFORE INSERT ON pi_durable_entries
      FOR EACH ROW EXECUTE FUNCTION test_wait_for_both();
    `)
    const first = launch()
    const second = launch()
    expect(first.pid).toBeDefined()
    expect(second.pid).not.toBe(first.pid)
    const gate = await pool.connect()
    let concurrent
    try {
      await gate.query('SELECT pg_advisory_lock(734032)')
      concurrent = Promise.all([
        request(first, 'initial', 'alpha'),
        request(second, 'initial', 'beta'),
      ])
      void concurrent.catch(() => {})
      await vi.waitFor(async () => {
        const { rows } = await pool.query(
          'SELECT DISTINCT pid FROM pg_locks WHERE locktype = \'advisory\' AND objid = 734032 AND NOT granted',
        )
        expect(rows).toHaveLength(2)
      }, { timeout: 10000 })
    }
    finally {
      await gate.query('SELECT pg_advisory_unlock(734032)')
      gate.release()
    }

    const alpha = [
      entry(2, 1, 'alpha'),
      entry(3, 2, 'alpha'),
    ]
    const beta = [
      entry(2, 1, 'beta'),
      entry(3, 2, 'beta'),
    ]
    expect(await concurrent).toEqual([
      {
        pid: first.pid,
        before: [],
        after: alpha,
        receipts: [
          [0, 1],
          [1, 2],
        ],
        reservedId: 4,
      },
      {
        pid: second.pid,
        before: [],
        after: beta,
        receipts: [
          [0, 1],
          [1, 2],
        ],
      },
    ])

    first.send({ action: 'stop', key: 'alpha' })
    expect(await workers.get(first)).toEqual([0, null])
    await pool.query('DROP TRIGGER test_wait_for_both ON pi_durable_entries; DROP FUNCTION test_wait_for_both()')

    expect(await request(second, 'continue', 'alpha')).toEqual({
      pid: second.pid,
      before: alpha,
      after: [
        ...alpha,
        entry(5, 3, 'alpha:continued'),
      ],
      receipts: [
        [0, 3],
      ],
    })
    expect(await request(second, 'inspect', 'beta')).toEqual({
      pid: second.pid,
      before: beta,
      after: beta,
      receipts: [],
    })
    second.send({ action: 'stop', key: 'beta' })
    expect(await workers.get(second)).toEqual([0, null])
  }
  finally {
    for (const [child, exit] of workers) {
      if (child.exitCode === null && child.signalCode === null)
        child.kill()
      await exit
    }
    await pool.end()
    if (started)
      await postgres.stop()
    await rm(databaseDir, { recursive: true, force: true })
  }
}, 45_000)
