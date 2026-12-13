import type { QueueJobTable } from '@boringnode/queue/drivers/kysely_adapter'
import type { JobOptions, QueueManagerConfig } from '@boringnode/queue/types'
import type { Transaction } from 'kysely'
import type { SQLInputValue } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { Job, Locator, QueueManager, Worker } from '@boringnode/queue'
import { kysely, KyselyAdapter, KyselyQueueSchemaService } from '@boringnode/queue/drivers/kysely_adapter'
import { Kysely, sql, SqliteDialect } from 'kysely'

export const generationSlots = {
  sync: 2,
  submit: 2,
  poll: 4,
  deliver: 2,
} as const
export type GenerationStage = keyof typeof generationSlots
type TerminalStatus = 'succeeded' | 'failed' | 'unknown'

export interface GenerationTask {
  id: string
  threadId: string
  stage: GenerationStage
  status: 'queued' | 'running' | TerminalStatus
  payload: unknown
  result?: unknown
  error?: string
  createdAt: number
  updatedAt: number
}

export type GenerationTransition
  = | { stage: GenerationStage, payload: unknown, delayMs?: number }
    | { status: 'succeeded', result?: unknown }
    | { status: 'failed' | 'unknown', error: string }

export type WithGenerationLease = <T>(action: () => T) => Promise<T>
type GenerationHandler = (task: GenerationTask, signal: AbortSignal, withLease: WithGenerationLease) => Promise<GenerationTransition>
type PublicationCheck = (task: GenerationTask) => boolean
interface StageJob { id: string, revision: number }
interface Lease { task: GenerationTask, token: string }

interface TaskRow {
  id: string
  thread_id: string
  stage: GenerationStage
  status: GenerationTask['status']
  payload: string
  result: string | null
  error: string | null
  revision: number
  lease_token: string | null
  lease_until: number | null
  created_at: number
  updated_at: number
}

interface QueueDatabase {
  generation_tasks: TaskRow
  generation_stage_slots: { queue: string, slots: number }
  queue_jobs: QueueJobTable
}

const adapterOptions = { dialect: 'sqlite' } as const
const legacyQueue = 'generation'
const stageQueues = {
  sync: 'generation-sync',
  submit: 'generation-submit',
  poll: 'generation-poll',
  deliver: 'generation-deliver',
} satisfies Record<GenerationStage, string>
const lanes = (Object.keys(generationSlots) as GenerationStage[]).map(stage => ({
  queue: stageQueues[stage],
  slots: generationSlots[stage],
}))
const activeStatuses = ['queued', 'running'] as const
const leaseMs = 15_000
const retryDelayMs = 400
const uncertainSubmission = '供应商可能已受理此任务，提交结果未知。请在确认供应商状态后重试。'
interface GenerationQueueState {
  queue?: Promise<{ db: Kysely<QueueDatabase>, config: QueueManagerConfig }>
  runStage?: GenerationHandler
  hasPublished?: PublicationCheck
}

// Vite can reload this module while the process-wide QueueManager still owns a worker.
const processState = globalThis as typeof globalThis & { piStudioGenerationQueue?: GenerationQueueState }
const queueState = processState.piStudioGenerationQueue ??= {}

class GenerationStageJob extends Job<StageJob> {
  static options: JobOptions = {
    name: 'studio-generation-stage-v1',
    maxRetries: 10,
  }

  async execute(): Promise<void> {
    const { runStage } = queueState
    if (!runStage)
      throw new Error('Generation stage handler is unavailable')

    const lease = await claimStage(this.payload)
    if (lease)
      await executeStage(this.payload, lease, runStage)
  }

  async failed(): Promise<void> {
    await writeTransaction(async (tx) => {
      const task = await findStage(tx, this.payload)
      if (!task)
        return
      const now = Date.now()
      if (task.lease_until && task.lease_until > now) {
        await dispatchStage(tx, this.payload, task.stage, task.lease_until - now)
        return
      }
      const published = task.status === 'running' && queueState.hasPublished?.(toTask(task))
      const uncertain = task.status === 'running' && callsProvider(task.stage)
      await tx.updateTable('generation_tasks').set({
        status: published
          ? 'succeeded'
          : uncertain ? 'unknown' : 'failed',
        error: published
          ? null
          : uncertain ? uncertainSubmission : '生成任务执行失败，请重试。',
        updated_at: now,
        lease_token: null,
        lease_until: null,
      }).where('id', '=', task.id).execute()
    })
  }
}

class GenerationQueueAdapter extends KyselyAdapter<QueueDatabase> {
  private readonly db: Kysely<QueueDatabase>

  constructor(db: Kysely<QueueDatabase>) {
    super({ connection: db, ...adapterOptions })
    this.db = db
  }

  override async popFrom(queue: string): ReturnType<KyselyAdapter<QueueDatabase>['popFrom']> {
    const lane = lanes.find(lane => lane.queue === queue)
    if (lane) {
      const { rows } = await sql<{ ready: number }>`
        SELECT EXISTS (
          SELECT 1 FROM queue_jobs
          WHERE queue = ${queue} AND (status = 'pending' OR (status = 'delayed' AND execute_at <= ${Date.now()}))
        ) AND (SELECT COUNT(*) FROM generation_active_slots WHERE queue = ${queue}) < ${lane.slots} AS ready
      `.execute(this.db)
      if (!rows[0]?.ready)
        return null
    }
    return super.popFrom(queue)
  }
}

function openQueue(): NonNullable<GenerationQueueState['queue']> {
  queueState.queue ??= initializeQueue().catch((error: unknown) => {
    queueState.queue = undefined
    throw error
  })
  return queueState.queue
}

async function enableWal(database: DatabaseSync): Promise<void> {
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      if (database.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal')
        database.exec('PRAGMA journal_mode = WAL')
      return
    }
    catch (error) {
      const code = error instanceof Error && 'errcode' in error
        ? Number(error.errcode) & 0xFF
        : 0
      // SQLite can reject a journal-mode change immediately during concurrent startup.
      if ((code !== 5 && code !== 6) || Date.now() >= deadline)
        throw error
      await delay(20 + Math.random() * 30)
    }
  }
}

async function initializeQueue(): Promise<{ db: Kysely<QueueDatabase>, config: QueueManagerConfig }> {
  const historyPath = resolve(process.env.CHAT_DB_PATH || '.data/chat.sqlite')
  const path = resolve(process.env.GENERATION_DB_PATH || join(dirname(historyPath), 'generation.sqlite'))
  if (path === historyPath)
    throw new Error('GENERATION_DB_PATH must differ from CHAT_DB_PATH')
  mkdirSync(dirname(path), { recursive: true })
  const database = new DatabaseSync(path)
  const db = new Kysely<QueueDatabase>({
    dialect: new SqliteDialect({
      database: {
        close: () => database.close(),
        prepare(query) {
          const statement = database.prepare(query)
          return {
            reader: statement.columns().length > 0,
            all: parameters => statement.all(...parameters as readonly SQLInputValue[]),
            run: parameters => statement.run(...parameters as readonly SQLInputValue[]),
            iterate: parameters => statement.iterate(...parameters as readonly SQLInputValue[]),
          }
        },
      },
    }),
  })
  try {
    database.exec('PRAGMA busy_timeout = 5000')
    await enableWal(database)
    database.exec(`
      CREATE TABLE IF NOT EXISTS generation_queue_lock (id INTEGER PRIMARY KEY);
      INSERT OR IGNORE INTO generation_queue_lock VALUES (1);
      CREATE TABLE IF NOT EXISTS generation_stage_slots (queue TEXT PRIMARY KEY, slots INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS generation_tasks (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        stage TEXT NOT NULL,
        status TEXT NOT NULL,
        payload TEXT NOT NULL,
        result TEXT,
        error TEXT,
        revision INTEGER NOT NULL,
        lease_token TEXT,
        lease_until INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS generation_tasks_active_thread
        ON generation_tasks (thread_id) WHERE status IN ('queued', 'running');
      CREATE INDEX IF NOT EXISTS generation_tasks_thread_latest
        ON generation_tasks (thread_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS generation_tasks_stage_leases
        ON generation_tasks (stage, lease_until) WHERE status = 'running';
    `)
    await db.transaction().execute(async (tx) => {
      await lockWrites(tx)
      const tables = await tx.introspection.getTables()
      const schema = new KyselyQueueSchemaService<QueueDatabase>(tx, adapterOptions)
      if (!tables.some(table => table.name === 'queue_jobs'))
        await schema.createJobsTable()
      if (!tables.some(table => table.name === 'queue_schedules'))
        await schema.createSchedulesTable()
      await configureStageQueues(tx)
    })
    const config: QueueManagerConfig = {
      default: 'generationDb',
      adapters: {
        generationDb: () => new GenerationQueueAdapter(db),
      },
      worker: {
        idleDelay: '200ms',
        concurrency: Object.values(generationSlots).reduce((sum, count) => sum + count, 0),
        timeout: '20m',
        stalledThreshold: leaseMs,
        stalledInterval: '2s',
        maxStalledCount: 10,
        gracefulShutdown: true,
      },
    }
    await QueueManager.init(config)
    Locator.register(GenerationStageJob.options.name!, GenerationStageJob)
    return { db, config }
  }
  catch (error) {
    await db.destroy()
    throw error
  }
}

async function configureStageQueues(tx: Transaction<QueueDatabase>): Promise<void> {
  await tx.insertInto('generation_stage_slots').values(lanes).onConflict(conflict => conflict.column('queue').doUpdateSet(({ ref }) => ({
    slots: ref('excluded.slots'),
  }))).execute()

  // Keep charging an application lease if the queue has already recovered
  // its job while the original handler can still execute.
  await sql`
    CREATE VIEW IF NOT EXISTS generation_active_slots AS
    SELECT queue FROM queue_jobs WHERE status = 'active'
    UNION ALL
    SELECT 'generation-' || task.stage FROM generation_tasks AS task
    WHERE task.status = 'running' AND task.lease_until > unixepoch('subsec') * 1000
      AND NOT EXISTS (
        SELECT 1 FROM queue_jobs AS job
        WHERE job.queue = 'generation-' || task.stage AND job.status = 'active'
          AND json_extract(job.data, '$.payload.id') = task.id
          AND json_extract(job.data, '$.payload.revision') = task.revision
      )
  `.execute(tx)

  // The adapter's read check skips full queues. SQLite enforces the same check
  // in the claim transaction when two workers see the last slot together.
  await sql`
    CREATE TRIGGER IF NOT EXISTS generation_limit_stage_claim
    BEFORE UPDATE OF status ON queue_jobs
    WHEN NEW.status = 'active' AND OLD.status <> 'active'
      AND (SELECT COUNT(*) FROM generation_active_slots WHERE queue = NEW.queue)
        >= (SELECT slots FROM generation_stage_slots WHERE queue = NEW.queue)
    BEGIN
      SELECT RAISE(IGNORE);
    END
  `.execute(tx)

  // Keep previous jobs, including delayed queries and interrupted active jobs.
  await sql`
    WITH legacy_jobs AS (
      SELECT job.id, 'generation-' || task.stage AS lane FROM queue_jobs AS job
      JOIN generation_tasks AS task ON task.id = json_extract(job.data, '$.payload.id')
        AND task.revision = json_extract(job.data, '$.payload.revision')
      WHERE job.queue = ${legacyQueue} AND job.status IN ('pending', 'delayed', 'active')
        AND json_extract(job.data, '$.name') = ${GenerationStageJob.options.name}
        AND task.status IN ('queued', 'running')
    )
    UPDATE queue_jobs AS job
    SET queue = legacy_jobs.lane, data = json_set(job.data, '$.queue', legacy_jobs.lane)
    FROM legacy_jobs WHERE job.id = legacy_jobs.id
  `.execute(tx)
  await sql`
    DELETE FROM queue_jobs WHERE queue = ${legacyQueue} AND status IN ('pending', 'delayed', 'active')
      AND json_extract(data, '$.name') = ${GenerationStageJob.options.name}
  `.execute(tx)
}

// SQLite has one writer. Take its write lock before any transaction reads
// ownership or capacity, including before the Kysely queue dispatch.
async function lockWrites(tx: Transaction<QueueDatabase>): Promise<void> {
  await sql`UPDATE generation_queue_lock SET id = id WHERE id = 1`.execute(tx)
}

async function writeTransaction<T>(action: (tx: Transaction<QueueDatabase>) => Promise<T>): Promise<T> {
  const { db } = await openQueue()
  return db.transaction().execute(async (tx) => {
    await lockWrites(tx)
    return action(tx)
  })
}

function toTask(row: TaskRow): GenerationTask {
  return {
    id: row.id,
    threadId: row.thread_id,
    stage: row.stage,
    status: row.status,
    payload: JSON.parse(row.payload),
    result: row.result === null
      ? undefined
      : JSON.parse(row.result),
    error: row.error ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function dispatchStage(tx: Transaction<QueueDatabase>, job: StageJob, stage: GenerationStage, delayMs = 0): Promise<void> {
  await GenerationStageJob.dispatch(job).with(kysely<QueueDatabase>(tx, adapterOptions)).toQueue(stageQueues[stage]).in(delayMs).run()
}

function activeThread(tx: Transaction<QueueDatabase>, threadId: string): Promise<{ id: string } | undefined> {
  return tx.selectFrom('generation_tasks').select('id').where('thread_id', '=', threadId).where('status', 'in', activeStatuses).limit(1).executeTakeFirst()
}

export async function withIdleGenerationThread<T>(
  threadId: string,
  action: () => T,
): Promise<{ busy: true } | { busy: false, value: T }> {
  return writeTransaction(async (tx) => {
    if (await activeThread(tx, threadId))
      return { busy: true }
    return {
      busy: false,
      value: action(),
    }
  })
}

export async function enqueueGeneration(
  task: Pick<GenerationTask, 'id' | 'threadId' | 'stage' | 'payload'>,
  validate?: () => void,
): Promise<GenerationTask | undefined> {
  return writeTransaction(async (tx) => {
    if (await activeThread(tx, task.threadId))
      return undefined
    validate?.()
    const now = Date.now()
    const row = await tx.insertInto('generation_tasks').values({
      id: task.id,
      thread_id: task.threadId,
      stage: task.stage,
      status: 'queued',
      payload: JSON.stringify(task.payload),
      result: null,
      error: null,
      revision: 0,
      lease_until: null,
      lease_token: null,
      created_at: now,
      updated_at: now,
    }).returningAll().executeTakeFirstOrThrow()
    await dispatchStage(tx, { id: row.id, revision: row.revision }, row.stage)
    return toTask(row)
  })
}

export async function readGeneration(id: string): Promise<GenerationTask | undefined> {
  const { db } = await openQueue()
  const row = await db.selectFrom('generation_tasks').selectAll().where('id', '=', id).executeTakeFirst()
  return row && toTask(row)
}

export async function readSessionGeneration(threadId: string): Promise<GenerationTask | undefined> {
  const { db } = await openQueue()
  const row = await db.selectFrom('generation_tasks').selectAll().where('thread_id', '=', threadId).orderBy('created_at', 'desc').orderBy(sql`rowid`, 'desc').executeTakeFirst()
  return row && toTask(row)
}

function findStage(tx: Transaction<QueueDatabase>, { id, revision }: StageJob): Promise<TaskRow | undefined> {
  return tx.selectFrom('generation_tasks').selectAll().where('id', '=', id).where('revision', '=', revision).where('status', 'in', activeStatuses).executeTakeFirst()
}

function callsProvider(stage: GenerationStage): boolean {
  return stage === 'sync' || stage === 'submit'
}

async function claimStage(job: StageJob): Promise<Lease | undefined> {
  return writeTransaction(async (tx) => {
    const row = await findStage(tx, job)
    if (!row)
      return undefined
    const now = Date.now()
    if (row.lease_until && row.lease_until > now) {
      await dispatchStage(tx, job, row.stage, row.lease_until - now)
      return undefined
    }
    if (row.status === 'running' && callsProvider(row.stage)) {
      const published = queueState.hasPublished?.(toTask(row))
      await tx.updateTable('generation_tasks').set({
        status: published ? 'succeeded' : 'unknown',
        error: published ? null : uncertainSubmission,
        updated_at: now,
        lease_until: null,
        lease_token: null,
      }).where('id', '=', row.id).execute()
      return undefined
    }
    const token = randomUUID()
    await tx.updateTable('generation_tasks').set({
      status: 'running',
      updated_at: now,
      lease_until: now + leaseMs,
      lease_token: token,
    }).where('id', '=', row.id).execute()
    return {
      task: toTask({ ...row, status: 'running', updated_at: now }),
      token,
    }
  })
}

async function renewLease(job: StageJob, token: string): Promise<boolean> {
  const { db } = await openQueue()
  const now = Date.now()
  const result = await db.updateTable('generation_tasks').set({ lease_until: now + leaseMs }).where('id', '=', job.id).where('revision', '=', job.revision).where('lease_token', '=', token).where('lease_until', '>', now).executeTakeFirst()
  return result.numUpdatedRows === 1n
}

async function executeStage(job: StageJob, lease: Lease, handler: GenerationHandler): Promise<void> {
  const controller = new AbortController()
  const withLease: WithGenerationLease = async action => writeTransaction(async (tx) => {
    const task = await findStage(tx, job)
    if (controller.signal.aborted || task?.lease_token !== lease.token
      || !task.lease_until || task.lease_until <= Date.now()) {
      throw new Error('Generation stage lease expired')
    }
    return action()
  })
  const heartbeat = setInterval(() => {
    void renewLease(job, lease.token).then((owned) => {
      if (!owned)
        controller.abort(new Error('Generation stage lease expired'))
    }).catch((error: unknown) => controller.abort(error))
  }, leaseMs / 3)
  try {
    let transition: GenerationTransition
    try {
      transition = await handler(lease.task, controller.signal, withLease)
    }
    catch (error) {
      if (callsProvider(lease.task.stage)) {
        transition = { status: 'unknown', error: uncertainSubmission }
      }
      else {
        transition = {
          status: 'failed',
          error: error instanceof Error
            ? error.message
            : '生成任务执行失败，请重试。',
        }
      }
    }
    await finishStage(job, lease.token, transition)
  }
  finally {
    clearInterval(heartbeat)
  }
}

async function finishStage(job: StageJob, token: string, transition: GenerationTransition): Promise<void> {
  await writeTransaction(async (tx) => {
    const now = Date.now()
    const ownership = tx.updateTable('generation_tasks')
      .where('id', '=', job.id)
      .where('revision', '=', job.revision)
      .where('lease_token', '=', token)
      .where('lease_until', '>', now)
    const clearedLease = { updated_at: now, lease_token: null, lease_until: null }
    if ('stage' in transition) {
      const revision = job.revision + 1
      const update = await ownership.set({
        ...clearedLease,
        stage: transition.stage,
        status: 'queued',
        payload: JSON.stringify(transition.payload),
        revision,
      }).executeTakeFirst()
      if (update.numUpdatedRows === 1n) {
        await dispatchStage(tx, { id: job.id, revision }, transition.stage, transition.delayMs)
      }
      else {
        const current = await findStage(tx, job)
        if (current)
          await dispatchStage(tx, job, current.stage, retryDelayMs)
      }
      return
    }
    const update = await ownership.set({
      ...clearedLease,
      status: transition.status,
      result: transition.status === 'succeeded'
        ? JSON.stringify(transition.result ?? null)
        : null,
      error: transition.status === 'succeeded'
        ? null
        : transition.error,
    }).executeTakeFirst()
    if (update.numUpdatedRows === 0n) {
      const current = await findStage(tx, job)
      if (current)
        await dispatchStage(tx, job, current.stage, retryDelayMs)
    }
  })
}

export async function startGenerationWorker(
  handler: GenerationHandler,
  options: { hasPublished?: PublicationCheck, signal?: AbortSignal } = {},
): Promise<void> {
  if (options.signal?.aborted)
    return
  const { db, config } = await openQueue()
  if (options.signal?.aborted)
    return
  if (queueState.runStage)
    throw new Error('Generation worker is already running in this process')
  queueState.runStage = handler
  queueState.hasPublished = options.hasPublished
  const worker = new Worker(config)
  const stop = (): void => {
    void worker.stop().catch((error: unknown) => console.error('Generation worker shutdown failed:', error))
  }
  options.signal?.addEventListener('abort', stop, { once: true })
  try {
    await worker.start(lanes.map(lane => lane.queue))
  }
  finally {
    options.signal?.removeEventListener('abort', stop)
    await QueueManager.destroy()
    await db.destroy()
    queueState.queue = undefined
    queueState.runStage = undefined
    queueState.hasPublished = undefined
  }
}
