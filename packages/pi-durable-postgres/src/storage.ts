// Adapted from Pi Durable 1.8.0 (10724db88), MIT, Copyright (c) 2026 Earendil Inc.
import type { Context } from '@earendil-works/chord/context'
import type { Op } from '@earendil-works/chord/delta'
import type { JsonValue } from '@earendil-works/chord/json'
import type {
  CommitResult,
  ConversationId,
  ConversationQuery,
  ConversationRecord,
  Cursor,
  DocumentAddress,
  DocumentContent,
  DocumentId,
  DocumentPoint,
  DocumentQuery,
  DocumentRecord,
  EntryId,
  EntryQuery,
  EntryRecord,
  Id,
  JsonObject,
  Page,
  ScanOrder,
  Seq,
  Storage,
  StorageWrite,
  StoredDocument,
  SubmissionId,
  SubmissionQuery,
  SubmissionRecord,
  TaskId,
  TaskQuery,
  TaskRecord,
} from '@earendil-works/pi-durable'
import type { DocumentAction } from './commit.js'
import type { Database, Executor, Value } from './database.js'

import type { ScanStart } from './scan.js'

import { apply } from '@earendil-works/chord/delta'
import { StorageRequestError } from '@earendil-works/pi-durable'
import { claimOf, CommitState, PendingWrites, prepareDocumentActions } from './commit.js'
import { addressParts, isCurrentOnly, parseJson, scopeColumns } from './rows.js'
import { nextCursor, scanStart } from './scan.js'
import { tables } from './schema.js'

const BOUND_LIMIT = 'LIMIT ?'
const idFromNumber = <I extends Id<string>>(value: number): I => value as I
const seqFromNumber = (value: number): Seq => value as Seq

type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>
interface JsonRow { readonly record: string }
interface EntryJsonRow { readonly record: string, readonly commit_seq: number }
interface RevisionRow {
  readonly seq: number
  readonly kind: DocumentContent['kind']
  readonly version: number
  readonly content: string
}
interface MetadataRow { readonly next_id: number, readonly next_seq: number }

function cursorId<I extends Id<string>>(cursor: Cursor | undefined): I | undefined {
  const after = cursor?.after
  if (after === undefined)
    return undefined
  if (typeof after !== 'number' || !Number.isSafeInteger(after))
    throw new StorageRequestError('Invalid storage cursor')
  return idFromNumber<I>(after)
}

function page<T extends { readonly id: Id<string> }>(values: readonly T[], limit: number, order: ScanOrder = 'ascending'): Page<T, Cursor> {
  const items = values.slice(0, limit)
  if (values.length <= limit)
    return { items }
  return {
    items,
    next: nextCursor(items.at(-1)!.id, order),
  }
}

/** The ID condition, its parameter, and the `ORDER BY` direction of a table scan. */
function scanSql(start: ScanStart): { readonly clause: string, readonly param: number, readonly direction: string } {
  return start.order === 'ascending'
    ? { clause: 'id > ?', param: start.after ?? -1, direction: 'ASC' }
    : { clause: 'id < ?', param: start.after ?? Number.MAX_SAFE_INTEGER + 1, direction: 'DESC' }
}

function isAliveAt(record: DocumentRecord, at: DocumentPoint): boolean {
  if (at === 'current')
    return record.retiredAt === undefined
  return record.createdAt <= at && (record.retiredAt === undefined || at < record.retiredAt)
}

/** Whether a database call of the checks failed, whatever it threw or rejected with. */
interface CheckCalls { failed: boolean }

/**
 * `executor`, setting `calls.failed` when one of its calls throws, synchronously (a synchronous driver) or by
 * rejecting, with any value: then a failing check is the database's, not one of Durable's own.
 */
function watchCalls(executor: Executor, calls: CheckCalls): Executor {
  const watched = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call()
    }
    catch (error) {
      calls.failed = true
      throw error
    }
  }
  return {
    run: (sql, ...params) => watched(() => executor.run(sql, ...params)),
    get: (sql, ...params) => watched(() => executor.get(sql, ...params)),
    all: (sql, ...params) => watched(() => executor.all(sql, ...params)),
  }
}

/** PostgreSQL implementation of the Pi Durable storage contract. */
export class PostgresStorage implements Storage {
  private closed = false
  private closing: Promise<void> | undefined
  private pending = Promise.resolve()

  constructor(private readonly db: Database) {}

  /**
   * Commit `batches` in one SQL transaction, each with its own seq. Each batch is checked before it writes anything,
   * against the state the earlier ones left, and the first one refused ends the batch: the transaction commits the ones
   * before it. The checks run before the writes. The checks
   * read the stored state of all batches up front and run in memory, and the accepted batches are written per table in
   * multi-row statements (`commit.ts`), so a call costs a few statements whatever its number of batches. A batch with a
   * copy reads the copy's source from the database: the batches before it are written first, so a call of many fork
   * batches costs a few statements per fork. The metadata row serializes writes for one session.
   */
  async commit(
    batches: readonly (readonly StorageWrite[])[],
    receive: (index: number, seq: Seq) => void,
    _context: Context,
  ): Promise<CommitResult> {
    return this.schedule(() => this.storeBatches(batches, receive))
  }

  private async storeBatches(
    batches: readonly (readonly StorageWrite[])[],
    receive: (index: number, seq: Seq) => void,
  ): Promise<CommitResult> {
    const { seqs, refused } = await this.db.transaction(async (transaction) => {
      const seqs: Seq[] = []
      let refused: { readonly error: unknown } | undefined
      let candidateNextId = 2
      const metadata = await this.readMetadata(transaction)
      let next = metadata.next_seq
      // A failure of the database rejects the call and rolls back the batches before it with the transaction.
      const state = await CommitState.read(transaction, tables, batches)
      const pending = new PendingWrites()
      for (const writes of batches) {
        const checked = await this.checkBatch(transaction, state, pending, writes)
        if (checked.kind === 'refused') {
          refused = { error: checked.refused }
          break
        }
        if (!Number.isSafeInteger(next))
          throw new TypeError('Commit sequence space is exhausted')
        const seq = seqFromNumber(next++)
        state.apply(writes, checked.actions, seq)
        pending.add(writes, checked.actions, seq, state)
        seqs.push(seq)
        candidateNextId = Math.max(candidateNextId, this.candidateNextId(writes))
      }
      await pending.flush(transaction, tables)
      if (seqs.length > 0) {
        await this.writeMetadata(transaction, Math.max(metadata.next_id, candidateNextId), next)
      }
      return { seqs, refused }
    })
    // `COMMIT` returned: the stored batches are durable.
    for (const [index, seq] of seqs.entries()) receive(index, seq)
    return refused === undefined
      ? { kind: 'stored', stored: seqs.length }
      : { kind: 'refused', stored: seqs.length, refused: refused.error }
  }

  private async readMetadata(executor: Executor): Promise<MetadataRow> {
    const metadata = await executor.get<MetadataRow>(
      `SELECT next_id, next_seq FROM ${tables.durableMetadata} WHERE session_id = $1 FOR UPDATE`,
    )
    if (metadata === undefined)
      throw new Error('Durable PostgreSQL metadata is missing')
    return metadata
  }

  private async writeMetadata(executor: Executor, nextId: number, nextSeq: number): Promise<void> {
    await executor.run(
      `UPDATE ${tables.durableMetadata} SET next_id = ?, next_seq = ? WHERE session_id = $1`,
      nextId,
      nextSeq,
    )
  }

  /**
   * Durable's own checks of one batch, against what the batches before it left: its document actions, or its refusal.
   * Only these checks refuse; a failure of a database call rejects. A copy reads its source from the database, so the
   * batches before it are written first.
   */
  private async checkBatch(
    transaction: Executor,
    state: CommitState,
    pending: PendingWrites,
    writes: readonly StorageWrite[],
  ): Promise<
    | { readonly kind: 'checked', readonly actions: Map<DocumentId, DocumentAction> }
    | { readonly kind: 'refused', readonly refused: unknown }
  > {
    let actions: Map<DocumentId, DocumentAction>
    try {
      actions = prepareDocumentActions(writes)
      state.check(writes, actions)
    }
    catch (error) {
      return { kind: 'refused', refused: error }
    }
    if (![
      ...actions.values(),
    ].some(action => action.copy !== undefined)) {
      return { kind: 'checked', actions }
    }
    await pending.flush(transaction, tables)
    const calls: CheckCalls = { failed: false }
    try {
      await this.resolveCopies(watchCalls(transaction, calls), actions)
    }
    catch (error) {
      if (calls.failed)
        throw error
      return { kind: 'refused', refused: error }
    }
    return { kind: 'checked', actions }
  }

  async mintId<I extends Id<string>>(): Promise<I> {
    return this.schedule(async () => {
      const row = await this.db.transaction(transaction => transaction.get<{ id: number }>(
        `UPDATE ${tables.durableMetadata} SET next_id = next_id + 1
         WHERE session_id = $1 AND next_id <= 9007199254740991 RETURNING next_id - 1 AS id`,
      ))
      if (row === undefined)
        throw new Error('ID space is exhausted')
      return idFromNumber<I>(row.id)
    })
  }

  async conversation(id: ConversationId, _context: Context): Promise<ConversationRecord | undefined> {
    return this.schedule(async () => {
      const row = await this.db.get<JsonRow>(`SELECT record FROM ${tables.conversations} WHERE session_id = $1 AND id = ?`, id)
      return row === undefined
        ? undefined
        : parseJson<ConversationRecord>(row.record)
    })
  }

  async scanConversations(
    query: ConversationQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<ConversationRecord, Cursor>> {
    return this.schedule(async () => {
      const start = scanStart(query.order, cursor, 'ascending')
      const scan = scanSql(start)
      const clauses = [scan.clause]
      const params: Value[] = [scan.param]
      if (query.ownerConversationId !== undefined) {
        clauses.push('owner_conversation_id = ?')
        params.push(query.ownerConversationId)
      }
      if (query.ownerTaskId !== undefined) {
        clauses.push('owner_task_id = ?')
        params.push(query.ownerTaskId)
      }
      params.push(limit + 1)
      const rows = await this.db.all<JsonRow>(
        `SELECT record FROM ${tables.conversations} WHERE session_id = $1 AND ${clauses.join(' AND ')} ORDER BY id ${scan.direction} ${BOUND_LIMIT}`,
        ...params,
      )
      return page(
        rows.map(row => parseJson<ConversationRecord>(row.record)),
        limit,
        start.order,
      )
    })
  }

  entry(id: EntryId, context: Context): Promise<{ readonly entry: EntryRecord, readonly commitSeq: Seq } | undefined>
  entry(
    conversationId: ConversationId,
    id: EntryId,
    context: Context,
  ): Promise<{ readonly entry: EntryRecord, readonly commitSeq: Seq } | undefined>
  entry(
    idOrConversationId: EntryId | ConversationId,
    idOrContext: EntryId | Context,
    context?: Context,
  ): Promise<{ readonly entry: EntryRecord, readonly commitSeq: Seq } | undefined> {
    return this.schedule(() => this.readEntry(idOrConversationId, idOrContext, context))
  }

  findLatestHeadMarker(
    conversationId: ConversationId,
    atOrBeforeEntryId: EntryId | undefined,
    _context: Context,
  ): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
    return this.schedule(() => this.readLatestHeadMarker(conversationId, atOrBeforeEntryId))
  }

  scanEntries(
    query: EntryQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<EntryRecord, Cursor>> {
    return this.schedule(() => this.readEntries(query, limit, cursor))
  }

  // eslint-disable-next-line sonarjs/cognitive-complexity -- Keep the control flow aligned with upstream.
  private async readEntry(
    idOrConversationId: EntryId | ConversationId,
    idOrContext: EntryId | Context,
    context?: Context,
  ): Promise<{ readonly entry: EntryRecord, readonly commitSeq: Seq } | undefined> {
    const id
      = context === undefined
        ? idFromNumber<EntryId>(idOrConversationId)
        : typeof idOrContext === 'number'
          ? idFromNumber<EntryId>(idOrContext)
          : undefined
    if (id === undefined)
      throw new StorageRequestError('Storage.entry() requires an entry ID')
    let conversation: ConversationRecord | undefined
    if (context !== undefined) {
      const conversationId = idFromNumber<ConversationId>(idOrConversationId)
      conversation = await this.readConversation(conversationId)
      if (conversation === undefined)
        throw new StorageRequestError(`Unknown conversation: ${conversationId}`)
    }
    const row = await this.db.get<EntryJsonRow>(
      `SELECT record, commit_seq FROM ${tables.entries} WHERE session_id = $1 AND id = ?`,
      id,
    )
    if (row === undefined)
      return undefined
    const entry = parseJson<EntryRecord>(row.record)
    if (conversation !== undefined) {
      let upperEntryId = Number.POSITIVE_INFINITY
      while (conversation.id !== entry.conversationId) {
        if (conversation.parent === undefined)
          return undefined
        upperEntryId = Math.min(upperEntryId, conversation.parent.at)
        conversation = (await this.readConversation(conversation.parent.conversationId))!
      }
      if (entry.id > upperEntryId)
        return undefined
    }
    return {
      entry,
      commitSeq: seqFromNumber(row.commit_seq),
    }
  }

  private async readLatestHeadMarker(
    conversationId: ConversationId,
    atOrBeforeEntryId: EntryId | undefined,
  ): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
    let conversation = await this.readConversation(conversationId)
    if (conversation === undefined)
      throw new StorageRequestError(`Unknown conversation: ${conversationId}`)
    let upper: number | undefined = atOrBeforeEntryId
    while (true) {
      const row
        = upper === undefined
          ? await this.db.get<JsonRow>(
              `SELECT record FROM ${tables.entries} WHERE session_id = $1 AND conversation_id = ? AND head IS NOT NULL ORDER BY id DESC LIMIT 1`,
              conversation.id,
            )
          : await this.db.get<JsonRow>(
              `SELECT record FROM ${tables.entries} WHERE session_id = $1 AND conversation_id = ? AND head IS NOT NULL AND id <= ? ORDER BY id DESC LIMIT 1`,
              conversation.id,
              upper,
            )
      if (row !== undefined)
        return parseJson<EntryRecord & { readonly head: EntryId }>(row.record)
      if (conversation.parent === undefined)
        return undefined
      upper = upper === undefined
        ? conversation.parent.at
        : Math.min(upper, conversation.parent.at)
      conversation = (await this.readConversation(conversation.parent.conversationId))!
    }
  }

  private async readEntries(
    query: EntryQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<EntryRecord, Cursor>> {
    const { order, after } = scanStart(query.order, cursor, 'descending')
    if (order === 'ascending')
      return this.readEntriesAscending(query, limit, after)
    let conversation = await this.readConversation(query.conversationId)
    if (conversation === undefined)
      throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`)
    let upper: number | undefined = query.maxEntryId
    if (after !== undefined)
      upper = Math.min(upper ?? Number.MAX_SAFE_INTEGER, after - 1)
    const values: EntryRecord[] = []
    while (true) {
      const clauses = ['conversation_id = ?']
      const params: Value[] = [conversation.id]
      if (query.minEntryId !== undefined) {
        clauses.push('id >= ?')
        params.push(query.minEntryId)
      }
      if (upper !== undefined) {
        clauses.push('id <= ?')
        params.push(upper)
      }
      params.push(limit + 1 - values.length)
      const rows = await this.db.all<JsonRow>(
        `SELECT record FROM ${tables.entries} WHERE session_id = $1 AND ${clauses.join(' AND ')} ORDER BY id DESC ${BOUND_LIMIT}`,
        ...params,
      )
      values.push(...rows.map(row => parseJson<EntryRecord>(row.record)))
      if (values.length > limit || conversation.parent === undefined)
        break
      upper = upper === undefined
        ? conversation.parent.at
        : Math.min(upper, conversation.parent.at)
      if (query.minEntryId !== undefined && upper < query.minEntryId)
        break
      conversation = (await this.readConversation(conversation.parent.conversationId))!
    }
    return page(values, limit, 'descending')
  }

  /** Oldest first: the fork chain's segments from the root conversation forward, each up to its fork point. */
  // eslint-disable-next-line sonarjs/cognitive-complexity -- Keep the control flow aligned with upstream.
  private async readEntriesAscending(
    query: EntryQuery,
    limit: number,
    after: number | undefined,
  ): Promise<Page<EntryRecord, Cursor>> {
    const segments: { readonly conversationId: ConversationId, readonly upper: number | undefined }[] = []
    let conversation = await this.readConversation(query.conversationId)
    if (conversation === undefined)
      throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`)
    let upper: number | undefined = query.maxEntryId
    while (true) {
      segments.push({ conversationId: conversation.id, upper })
      if (conversation.parent === undefined)
        break
      upper = upper === undefined
        ? conversation.parent.at
        : Math.min(upper, conversation.parent.at)
      if (query.minEntryId !== undefined && upper < query.minEntryId)
        break
      conversation = (await this.readConversation(conversation.parent.conversationId))!
    }
    let lower: number | undefined = query.minEntryId
    if (after !== undefined)
      lower = Math.max(lower ?? after + 1, after + 1)
    const values: EntryRecord[] = []
    for (const segment of segments.reverse()) {
      const clauses = ['conversation_id = ?']
      const params: Value[] = [segment.conversationId]
      if (lower !== undefined) {
        clauses.push('id >= ?')
        params.push(lower)
      }
      if (segment.upper !== undefined) {
        clauses.push('id <= ?')
        params.push(segment.upper)
      }
      params.push(limit + 1 - values.length)
      const rows = await this.db.all<JsonRow>(
        `SELECT record FROM ${tables.entries} WHERE session_id = $1 AND ${clauses.join(' AND ')} ORDER BY id ASC ${BOUND_LIMIT}`,
        ...params,
      )
      values.push(...rows.map(row => parseJson<EntryRecord>(row.record)))
      if (values.length > limit)
        break
    }
    return page(values, limit, 'ascending')
  }

  async task(id: TaskId, _context: Context): Promise<StoredTask | undefined> {
    return this.schedule(async () => {
      const row = await this.db.get<JsonRow>(`SELECT record FROM ${tables.tasks} WHERE session_id = $1 AND id = ?`, id)
      return row === undefined
        ? undefined
        : parseJson<StoredTask>(row.record)
    })
  }

  async scanTasks(
    query: TaskQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<StoredTask, Cursor>> {
    return this.schedule(async () => {
      const start = scanStart(query.order, cursor, 'ascending')
      const scan = scanSql(start)
      const clauses = [scan.clause]
      const params: Value[] = [scan.param]
      if (query.conversationId !== undefined) {
        clauses.push('conversation_id = ?')
        params.push(query.conversationId)
      }
      if (query.kind !== undefined) {
        clauses.push('kind = ?')
        params.push(query.kind)
      }
      if (query.status !== undefined) {
        clauses.push('status = ?')
        params.push(query.status)
      }
      if (query.abortRequested !== undefined) {
        clauses.push('abort_requested = ?')
        params.push(query.abortRequested ? 1 : 0)
      }
      if (query.background !== undefined) {
        clauses.push('background = ?')
        params.push(query.background ? 1 : 0)
      }
      params.push(limit + 1)
      const rows = await this.db.all<JsonRow>(
        `SELECT record FROM ${tables.tasks} WHERE session_id = $1 AND ${clauses.join(' AND ')} ORDER BY id ${scan.direction} ${BOUND_LIMIT}`,
        ...params,
      )
      return page(
        rows.map(row => parseJson<StoredTask>(row.record)),
        limit,
        start.order,
      )
    })
  }

  async submission(id: SubmissionId, _context: Context): Promise<SubmissionRecord | undefined> {
    return this.schedule(async () => {
      const row = await this.db.get<JsonRow>(`SELECT record FROM ${tables.submissions} WHERE session_id = $1 AND id = ?`, id)
      return row === undefined
        ? undefined
        : parseJson<SubmissionRecord>(row.record)
    })
  }

  async scanSubmissions(
    query: SubmissionQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<SubmissionRecord, Cursor>> {
    return this.schedule(async () => {
      const start = scanStart(query.order, cursor, 'ascending')
      const scan = scanSql(start)
      const clauses = [scan.clause]
      const params: Value[] = [scan.param]
      if (query.conversationId !== undefined) {
        clauses.push('conversation_id = ?')
        params.push(query.conversationId)
      }
      if (query.status !== undefined) {
        clauses.push('status = ?')
        params.push(query.status)
      }
      params.push(limit + 1)
      const rows = await this.db.all<JsonRow>(
        `SELECT record FROM ${tables.submissions} WHERE session_id = $1 AND ${clauses.join(' AND ')} ORDER BY id ${scan.direction} ${BOUND_LIMIT}`,
        ...params,
      )
      return page(
        rows.map(row => parseJson<SubmissionRecord>(row.record)),
        limit,
        start.order,
      )
    })
  }

  async submissionByRequest(
    conversationId: ConversationId,
    requestId: string,
    _context: Context,
  ): Promise<SubmissionRecord | undefined> {
    return this.schedule(async () => {
      const row = await this.db.get<JsonRow>(
        `SELECT record FROM ${tables.submissions} WHERE session_id = $1 AND conversation_id = ? AND md5(request_id) = md5(?::text) AND request_id = ?`,
        conversationId,
        requestId,
        requestId,
      )
      return row === undefined
        ? undefined
        : parseJson<SubmissionRecord>(row.record)
    })
  }

  async findDocument(
    address: DocumentAddress,
    at: DocumentPoint,
    _context: Context,
  ): Promise<DocumentRecord | undefined> {
    return this.schedule(async () => {
      const parts = addressParts(address)
      const sql
        = at === 'current'
          ? `SELECT record FROM ${tables.documents}
            WHERE session_id = $1 AND md5(kind) = md5(?::text) AND md5(key_value) = md5(?::text)
            AND kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?
            AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1`
          : `SELECT record FROM ${tables.documents}
            WHERE session_id = $1 AND md5(kind) = md5(?::text) AND md5(key_value) = md5(?::text)
            AND kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?
            AND created_at <= ? AND (retired_at IS NULL OR retired_at > ?)
            ORDER BY created_at DESC LIMIT 1`
      const params: Value[] = [
        parts.kind,
        parts.keyValue,
        parts.kind,
        parts.scopeKind,
        parts.ownerId,
        parts.family,
        parts.keyValue,
      ]
      if (at !== 'current')
        params.push(at, at)
      const row = await this.db.get<JsonRow>(sql, ...params)
      return row === undefined
        ? undefined
        : parseJson<DocumentRecord>(row.record)
    })
  }

  async document(id: DocumentId, at: DocumentPoint, _context: Context): Promise<StoredDocument | undefined> {
    return this.schedule(async () => {
      // The record and revision queries must observe one committed state; a commit between them can replace the base.
      return this.db.transaction(transaction => this.materializeDocument(transaction, id, at), true)
    })
  }

  async scanDocuments(
    query: DocumentQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<DocumentRecord, Cursor>> {
    return this.schedule(async () => {
      const scope = scopeColumns(query.scope)
      const clauses = ['scope_kind = ?', 'owner_id = ?', 'id > ?']
      const params: Value[] = [scope.scopeKind, scope.ownerId, cursorId(cursor) ?? -1]
      if (query.kind !== undefined) {
        clauses.push('kind = ?')
        params.push(query.kind)
      }
      if (query.at === 'current') {
        clauses.push('retired_at IS NULL')
      }
      else {
        clauses.push('created_at <= ?', '(retired_at IS NULL OR retired_at > ?)')
        params.push(query.at, query.at)
      }
      params.push(limit + 1)
      const rows = await this.db.all<JsonRow>(
        `SELECT record FROM ${tables.documents} WHERE session_id = $1 AND ${clauses.join(' AND ')} ORDER BY id ${BOUND_LIMIT}`,
        ...params,
      )
      return page(
        rows.map(row => parseJson<DocumentRecord>(row.record)),
        limit,
      )
    })
  }

  close(_context: Context): Promise<void> {
    if (this.closing === undefined) {
      this.closed = true
      this.closing = this.pending
    }
    return this.closing
  }

  /** Preserve call order across pooled connections and drain admitted work on close. */
  private async schedule<T>(run: () => Promise<T>): Promise<T> {
    this.assertOpen()
    const operation = this.pending.then(run)
    this.pending = operation.then(() => undefined, () => undefined)
    return operation
  }

  private async readConversation(id: ConversationId): Promise<ConversationRecord | undefined> {
    const row = await this.db.get<JsonRow>(`SELECT record FROM ${tables.conversations} WHERE session_id = $1 AND id = ?`, id)
    return row === undefined
      ? undefined
      : parseJson<ConversationRecord>(row.record)
  }

  private async materializeDocument(
    executor: Executor,
    id: DocumentId,
    at: DocumentPoint,
  ): Promise<StoredDocument | undefined> {
    const row = await executor.get<JsonRow>(`SELECT record FROM ${tables.documents} WHERE session_id = $1 AND id = ?`, id)
    if (row === undefined)
      return undefined
    const record = parseJson<DocumentRecord>(row.record)
    if (at !== 'current' && isCurrentOnly(record)) {
      throw new StorageRequestError(`Document ${id} does not retain historical content`)
    }
    if (!isAliveAt(record, at))
      return undefined
    const upper = at === 'current'
      ? Number.MAX_SAFE_INTEGER
      : at
    const base = await executor.get<RevisionRow>(
      `SELECT seq, kind, version, content FROM ${tables.documentRevisions}
        WHERE session_id = $1 AND document_id = ? AND kind = 'base' AND seq <= ? ORDER BY seq DESC LIMIT 1`,
      id,
      upper,
    )
    if (base === undefined)
      throw new Error(`Document ${id} is missing a required base`)
    let value = parseJson<JsonObject>(base.content)
    const tail = await executor.all<RevisionRow>(
      `SELECT seq, kind, version, content FROM ${tables.documentRevisions}
        WHERE session_id = $1 AND document_id = ? AND seq > ? AND seq <= ? ORDER BY seq`,
      id,
      base.seq,
      upper,
    )
    for (const revision of tail) {
      if (revision.kind !== 'delta' || revision.version !== base.version) {
        throw new Error(`Document ${id} crosses a stored version boundary without a base`)
      }
      value = apply(value, parseJson<readonly Op[]>(revision.content)) as JsonObject
    }
    return {
      record,
      version: base.version,
      value,
      deltasSinceBase: tail.length,
    }
  }

  private candidateNextId(writes: readonly StorageWrite[]): number {
    let nextId = 2
    for (const write of writes) {
      const id = claimOf(write)?.id
      if (id !== undefined)
        nextId = Math.max(nextId, id + 1)
    }
    return nextId
  }

  /** Resolve each copy to a base of its source's state before this batch, which may not change the source. */
  private async resolveCopies(executor: Executor, actions: Map<DocumentId, DocumentAction>): Promise<void> {
    for (const [id, action] of actions) {
      if (action.copy === undefined)
        continue
      try {
        const stored = await this.materializeDocument(executor, action.copy.id, action.copy.at)
        if (stored === undefined)
          throw new Error(`Fork source document ${action.copy.id} cannot be read`)
        const create = action.create!
        if (
          stored.record.scope.kind !== 'conversation'
          || create.scope.kind !== 'conversation'
          || stored.record.kind !== create.kind
          || stored.record.key !== create.key
          || stored.record.history !== create.history
          || stored.record.fork !== create.fork
        ) {
          throw new Error(`Fork source document ${action.copy.id} does not match the copied record`)
        }
        action.content = { kind: 'base', version: stored.version, value: stored.value }
      }
      catch (error) {
        throw new Error(`Document copy ${id} was rejected`, { cause: error })
      }
    }
  }

  private assertOpen(): void {
    if (this.closed)
      throw new Error('PostgresStorage is closed')
  }
}
