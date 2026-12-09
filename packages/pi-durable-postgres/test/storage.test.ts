import type { ConversationId, EntryId, Storage, StorageWrite } from '@earendil-works/pi-durable'
import type EmbeddedPostgres from 'embedded-postgres'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai'
import { createRegistry, Harness, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { commitWrites, registerStorageConformance } from '@earendil-works/pi-durable/testing'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openPostgresStorage } from '../src/index.js'
import { tables } from '../src/schema.js'

let directory: string | undefined
let postgres: EmbeddedPostgres | undefined
let pool: pg.Pool | undefined
let adminPool: pg.Pool | undefined
let testSchemaCreated = false
const namespace = randomUUID()
const schema = `test_pi_${namespace.replaceAll('-', '')}`
const context = BACKGROUND_CONTEXT

beforeAll(async () => {
  const connectionString = process.env.TEST_DATABASE_URL
  if (connectionString) {
    adminPool = new pg.Pool({ connectionString })
    await adminPool.query(`CREATE SCHEMA ${schema}`)
    testSchemaCreated = true
    const scopedUrl = new URL(connectionString)
    scopedUrl.searchParams.set('options', `-c search_path=${schema}`)
    pool = new pg.Pool({ connectionString: scopedUrl.href })
    return
  }
  directory = await mkdtemp(join(tmpdir(), 'pi-durable-postgres-'))
  const port = 30000 + Math.floor(Math.random() * 20000)
  const { default: Postgres } = await import('embedded-postgres')
  postgres = new Postgres({
    databaseDir: directory,
    user: 'postgres',
    password: 'test',
    port,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'],
  })
  await postgres.initialise()
  await postgres.start()
  pool = new pg.Pool({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'test',
    database: 'postgres',
  })
}, 60_000)

afterAll(async () => {
  try {
    await pool?.end()
    if (testSchemaCreated)
      await adminPool!.query(`DROP SCHEMA ${schema} CASCADE`)
    await postgres?.stop()
  }
  finally {
    await adminPool?.end()
    if (directory)
      await rm(directory, { recursive: true, force: true })
  }
})

const open = (storageKey: string) => openPostgresStorage({ pool: pool!, namespace, storageKey })

registerStorageConformance({ describe, expect, it }, 'PostgreSQL storage', async (use) => {
  const storage = await open(randomUUID())
  try {
    await use(storage)
  }
  finally {
    await storage.close(BACKGROUND_CONTEXT)
  }
})

// Match the upstream SQLite fixture: reopen after each commit without changing the official cases.
registerStorageConformance({ describe, expect, it }, 'PostgreSQL storage across reopen', async (use) => {
  const key = randomUUID()
  let storage = await open(key)
  let closed = false
  const commit: Storage['commit'] = async (...args) => {
    if (closed)
      return storage.commit(...args)
    try {
      return await storage.commit(...args)
    }
    finally {
      await storage.close(context)
      storage = await open(key)
    }
  }
  const close: Storage['close'] = (closeContext) => {
    closed = true
    return storage.close(closeContext)
  }
  try {
    await use(new Proxy(storage, {
      get(_target, name: keyof Storage) {
        if (name === 'commit')
          return commit
        if (name === 'close')
          return close
        return storage[name]?.bind(storage)
      },
    }))
  }
  finally {
    await close(context)
  }
})

const rootRecord = { id: ROOT_CONVERSATION_ID }

it('reads a preceding commit and drains admitted calls before close', async () => {
  const storage = await open(randomUUID())
  const lock = await pool!.connect()
  try {
    await lock.query('BEGIN')
    await lock.query(`LOCK TABLE ${tables.durableMetadata} IN ACCESS EXCLUSIVE MODE`)
    const commit = commitWrites(storage, [
      { type: 'conversation', value: rootRecord },
    ], context)
    const read = storage.conversation(rootRecord.id, context)
    const closing = storage.close(context)
    expect(storage.close(context)).toBe(closing)
    // The commit cannot acquire its row lock yet. The read must wait for the commit.
    try {
      expect(await Promise.race([
        read,
        new Promise(resolve => setTimeout(resolve, 50, 'waiting')),
      ]))
        .toBe('waiting')
    }
    finally {
      await lock.query('ROLLBACK')
      await commit
      await closing
    }
    expect(await read).toEqual(rootRecord)
    await expect(storage.conversation(rootRecord.id, context)).rejects.toThrow('closed')
  }
  finally {
    lock.release()
    await storage.close(context)
  }
})

it('rolls back a failed statement and sends no receipts or sequence gaps', async () => {
  const storage = await open(randomUUID())
  try {
    const entryId = await storage.mintId<EntryId>()
    const entry = { id: entryId, conversationId: rootRecord.id, kind: 'note' }
    const invalidTask: StorageWrite = {
      type: 'task',
      value: {
        id: await storage.mintId(),
        conversationId: rootRecord.id,
        kind: 'test.invalid',
        version: 1,
        input: null,
        background: false,
        abortRequested: false,
        // @ts-expect-error Intentional invalid status exercises the database CHECK constraint.
        state: { status: 'invalid' },
      },
    }
    const receive = vi.fn()
    const writes = [
      { type: 'conversation', value: rootRecord },
      { type: 'entry', value: entry },
    ] as const
    await expect(storage.commit([
      writes,
      [invalidTask],
    ], receive, context)).rejects.toMatchObject({ code: '23514' })
    expect(receive).not.toHaveBeenCalled()
    expect(await storage.conversation(rootRecord.id, context)).toBeUndefined()
    expect(await storage.entry(entryId, context)).toBeUndefined()
    expect(await commitWrites(storage, writes, context)).toBe(1)
  }
  finally {
    await storage.close(context)
  }
})

it('includes the maximum safe ID in a descending scan and preserves exhaustion on reopen', async () => {
  const key = randomUUID()
  const storage = await open(key)
  const id = Number.MAX_SAFE_INTEGER as ConversationId
  try {
    await commitWrites(storage, [
      {
        type: 'conversation',
        value: { id },
      },
    ], context)
    expect(await storage.scanConversations({ order: 'descending' }, 10, undefined, context))
      .toEqual({
        items: [
          { id },
        ],
      })
  }
  finally {
    await storage.close(context)
  }
  const reopened = await open(key)
  try {
    await expect(reopened.mintId()).rejects.toThrow('ID space is exhausted')
  }
  finally {
    await reopened.close(context)
  }
})

it('reopens a Harness with its transcript and keeps another session isolated', async () => {
  const key = randomUUID()
  const openHarness = async (storageKey: string) =>
    Harness.open(await open(storageKey), {
      models: createModels(),
      registry: createRegistry(),
    }, context)
  const harness = await openHarness(key)
  try {
    const root = await harness.root(context)
    const submission = await root.submit({
      type: 'write',
      entry: {
        kind: 'note',
        data: { text: 'persisted' },
      },
    }, context)
    expect((await submission.wait(context)).status).toBe('done')
  }
  finally {
    await harness.close(context)
  }

  const reopened = await openHarness(key)
  const other = await openHarness(randomUUID())
  try {
    const root = await reopened.root(context)
    const otherRoot = await other.root(context)
    const entries = await root.commit(tx => tx.scanEntries({ conversationId: root.id }, 10), context)
    const otherEntries = await otherRoot.commit(tx => tx.scanEntries({ conversationId: otherRoot.id }, 10), context)
    expect(entries.items).toContainEqual(expect.objectContaining({
      kind: 'note',
      data: { text: 'persisted' },
    }))
    expect(otherEntries.items).toEqual([])
  }
  finally {
    await reopened.close(context)
    await other.close(context)
  }
})

it('accepts a request ID longer than the PostgreSQL B-tree key limit', async () => {
  const storage = await open(randomUUID())
  const harness = await Harness.open(storage, {
    models: createModels(),
    registry: createRegistry(),
  }, context)
  try {
    const root = await harness.root(context)
    const requestId = randomBytes(4096).toString('base64')
    const submission = await root.submit({
      type: 'write',
      requestId,
      entry: { kind: 'note', data: {} },
    }, context)
    expect((await submission.wait(context)).status).toBe('done')
    expect(await storage.submissionByRequest(root.id, requestId, context))
      .toMatchObject({ id: submission.id, requestId })
  }
  finally {
    await harness.close(context)
  }
})

it('rejects a reopen when an existing store\'s allocator metadata is missing', async () => {
  const key = randomUUID()
  const storage = await open(key)
  await storage.close(context)
  const id = createHash('sha256').update(JSON.stringify([namespace, key])).digest('hex')
  await pool!.query(`DELETE FROM ${tables.durableMetadata} WHERE session_id = $1`, [id])
  await expect(open(key)).rejects.toThrow('Durable PostgreSQL metadata is missing or invalid')
})

it('retries a PostgreSQL-confirmed rollback without duplicate receipts', async () => {
  const storage = await open(randomUUID())
  try {
    await pool!.query(`CREATE SEQUENCE test_retry_once;
      CREATE FUNCTION test_abort_once() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('test_retry_once') = 1 THEN
          RAISE EXCEPTION 'test serialization failure' USING ERRCODE = '40001';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_abort_once BEFORE INSERT ON ${tables.conversations}
      FOR EACH ROW EXECUTE FUNCTION test_abort_once()`)
    const receive = vi.fn()
    expect(await storage.commit([
      [
        { type: 'conversation', value: rootRecord },
      ],
    ], receive, context))
      .toEqual({ kind: 'stored', stored: 1 })
    expect(receive.mock.calls).toEqual([
      [0, 1],
    ])
    expect((await pool!.query('SELECT last_value::integer FROM test_retry_once')).rows[0].last_value).toBe(2)
  }
  finally {
    await pool!.query(`DROP TRIGGER IF EXISTS test_abort_once ON ${tables.conversations};
      DROP FUNCTION IF EXISTS test_abort_once(); DROP SEQUENCE IF EXISTS test_retry_once`)
    await storage.close(context)
  }
})

it('upgrades schema version 1 while preserving records, IDs, and commit sequences', async () => {
  const key = randomUUID()
  const original = await open(key)
  const entryId = await original.mintId<EntryId>()
  try {
    await commitWrites(original, [
      { type: 'conversation', value: rootRecord },
      {
        type: 'entry',
        value: {
          id: entryId,
          conversationId: rootRecord.id,
          kind: 'note',
          data: '迁移',
        },
      },
    ], context)
  }
  finally {
    await original.close(context)
  }
  await pool!.query('DROP TABLE pi_durable_stores; UPDATE pi_durable_schema SET version = 1')
  const upgraded = await open(key)
  try {
    expect(await upgraded.entry(entryId, context)).toMatchObject({
      commitSeq: 1,
      entry: { data: '迁移' },
    })
    const nextId = await upgraded.mintId<EntryId>()
    expect(nextId).toBeGreaterThan(entryId)
    expect(await commitWrites(upgraded, [
      {
        type: 'entry',
        value: { id: nextId, conversationId: rootRecord.id, kind: 'note' },
      },
    ], context)).toBe(2)
  }
  finally {
    await upgraded.close(context)
  }
})
