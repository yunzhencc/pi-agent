import type { ConversationId, EntryId } from '@earendil-works/pi-durable'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import { expect, it, vi } from 'vitest'
import { openPostgresStorage } from '../src/index.js'
import { tables } from '../src/schema.js'

function isProcessGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH')
      return true
    throw error
  }
}

it.skipIf(process.platform === 'win32')('recovers acknowledged writes and discards an interrupted batch after a server crash', async () => {
  const databaseDir = await mkdtemp(join(tmpdir(), 'pi-durable-pg-crash-'))
  const port = 30000 + Math.floor(Math.random() * 20000)
  const logs: string[] = []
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
    onLog: (line) => { logs.push(line) },
  })
  let running = false
  let crashedPid: number | undefined
  let pool: pg.Pool | undefined

  const connect = () => {
    const connection = new pg.Pool({
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password: 'test',
      database: 'postgres',
      options: '-c synchronous_commit=off',
    })
    // Idle clients also lose their sockets during the intentional shutdown.
    connection.on('error', () => {})
    return connection
  }

  try {
    await postgres.initialise()
    await postgres.start()
    running = true
    pool = connect()
    expect((await pool.query('SHOW fsync')).rows[0]).toEqual({ fsync: 'on' })
    expect((await pool.query('SHOW synchronous_commit')).rows[0]).toEqual({ synchronous_commit: 'off' })

    const namespace = 'crash-test'
    const storageKey = randomUUID()
    const open = (connection: pg.Pool) => openPostgresStorage({ pool: connection, namespace, storageKey })
    const storage = await open(pool)
    const savedId = await storage.mintId<EntryId>()
    const saved = { id: savedId, conversationId: ROOT_CONVERSATION_ID, kind: 'acknowledged' }
    const acknowledged = vi.fn()
    const interruptedConversation = await storage.mintId<ConversationId>()
    const interruptedEntry = await storage.mintId<EntryId>()
    const interruptedReceipt = vi.fn()

    // Entries are written after conversations. Block statement two only after the
    // backend confirms statement one has written its row inside this transaction.
    await pool.query(`
      CREATE FUNCTION test_hold_entry() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF current_setting('synchronous_commit') <> 'on' THEN
          RAISE EXCEPTION 'the adapter must enable synchronous commit';
        END IF;
        IF NEW.conversation_id <> ${interruptedConversation} THEN
          RETURN NEW;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM ${tables.conversations}
          WHERE session_id = NEW.session_id AND id = NEW.conversation_id) THEN
          RAISE EXCEPTION 'expected the earlier conversation insert';
        END IF;
        PERFORM pg_advisory_xact_lock(734031);
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_hold_entry BEFORE INSERT ON ${tables.entries}
      FOR EACH ROW EXECUTE FUNCTION test_hold_entry();
    `)

    expect(await storage.commit([
      [
        {
          type: 'conversation',
          value: { id: ROOT_CONVERSATION_ID },
        },
        { type: 'entry', value: saved },
      ],
    ], acknowledged, context)).toEqual({ kind: 'stored', stored: 1 })
    expect(acknowledged.mock.calls).toEqual([
      [0, 1],
    ])

    const blocker = await pool.connect()
    blocker.on('error', () => {})
    const interruption = { id: interruptedEntry, conversationId: interruptedConversation, kind: 'interrupted' }
    try {
      await blocker.query('SELECT pg_advisory_lock(734031)')
      const pending = storage.commit([
        [
          {
            type: 'conversation',
            value: { id: interruptedConversation },
          },
          { type: 'entry', value: interruption },
        ],
      ], interruptedReceipt, context).then(
        () => ({ rejected: false }),
        () => ({ rejected: true }),
      )
      await vi.waitFor(async () => {
        const result = await pool!.query(
          'SELECT 1 FROM pg_locks WHERE locktype = \'advisory\' AND objid = 734031 AND NOT granted',
        )
        expect(result.rowCount).toBe(1)
      }, { timeout: 5000 })
      expect(interruptedReceipt).not.toHaveBeenCalled()

      const pid = Number((await readFile(join(databaseDir, 'postmaster.pid'), 'utf8')).split('\n')[0])
      expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)
      // PostgreSQL's immediate shutdown skips the checkpoint and requires WAL recovery.
      process.kill(pid, 'SIGQUIT')
      crashedPid = pid
      await vi.waitFor(() => expect(isProcessGone(pid)).toBe(true), { timeout: 10000 })
      running = false
      expect(await pending).toEqual({ rejected: true })
      expect(interruptedReceipt).not.toHaveBeenCalled()
    }
    finally {
      await blocker.query('SELECT pg_advisory_unlock(734031)').catch(() => {})
      blocker.release(true)
      await storage.close(context)
    }

    await pool.end()
    pool = undefined
    const restartLogStart = logs.length
    await postgres.start()
    running = true
    crashedPid = undefined
    expect(logs.slice(restartLogStart).join('')).toMatch(/automatic recovery in progress|redo starts at/)
    pool = connect()

    const recovered = await open(pool)
    try {
      expect(await recovered.entry(savedId, context)).toEqual({ entry: saved, commitSeq: 1 })
      expect(await recovered.conversation(interruptedConversation, context)).toBeUndefined()
      expect(await recovered.entry(interruptedEntry, context)).toBeUndefined()
      await pool.query(`DROP TRIGGER test_hold_entry ON ${tables.entries}; DROP FUNCTION test_hold_entry()`)
      const nextReceipt = vi.fn()
      expect(await recovered.commit([
        [
          {
            type: 'conversation',
            value: { id: interruptedConversation },
          },
          { type: 'entry', value: interruption },
        ],
      ], nextReceipt, context)).toEqual({ kind: 'stored', stored: 1 })
      expect(nextReceipt.mock.calls).toEqual([
        [0, 2],
      ])
    }
    finally {
      await recovered.close(context)
    }
  }
  catch (error) {
    console.error(logs.join(''))
    throw error
  }
  finally {
    await pool?.end()
    if (running && (crashedPid === undefined || !isProcessGone(crashedPid)))
      await postgres.stop()
    await rm(databaseDir, { recursive: true, force: true })
  }
}, 45_000)
