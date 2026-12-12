import type { ChatMessage, ChatThread, ChatThreadPage, DocumentAttachment, GenerationDetails, SessionMode } from '@/shared/api'
import { Buffer } from 'node:buffer'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'

export interface StoredDocument extends DocumentAttachment {
  text: string
}

export function isGenerationMode(mode: unknown): mode is 'image' | 'video' {
  return mode === 'image' || mode === 'video'
}

// A session may have more than one request running in the same process.
const runningThreads = new Map<string, number>()

export function trackThreadRun(threadId: string): () => void {
  runningThreads.set(threadId, (runningThreads.get(threadId) ?? 0) + 1)
  return () => {
    const remaining = (runningThreads.get(threadId) ?? 1) - 1
    if (remaining)
      runningThreads.set(threadId, remaining)
    else
      runningThreads.delete(threadId)
  }
}

let database: DatabaseSync | undefined

export function chatDatabasePath(): string {
  return process.env.CHAT_DB_PATH || '.data/chat.sqlite'
}

function db(): DatabaseSync {
  if (database)
    return database
  const path = chatDatabasePath()
  mkdirSync(dirname(path), { recursive: true })
  const connection = new DatabaseSync(path)
  try {
    connection.exec('PRAGMA busy_timeout = 5000')
    connection.exec('BEGIN IMMEDIATE')
    try {
      initializeHistory(connection)
      connection.exec('COMMIT')
    }
    catch (error) {
      connection.exec('ROLLBACK')
      throw error
    }
  }
  catch (error) {
    connection.close()
    throw error
  }
  database = connection
  return connection
}

function initializeHistory(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL
    )
  `)
  if (!database.prepare('SELECT 1 FROM pragma_table_info(\'messages\') WHERE name = \'attachments\'').get())
    database.exec('ALTER TABLE messages ADD COLUMN attachments TEXT')
  if (!database.prepare('SELECT 1 FROM pragma_table_info(\'messages\') WHERE name = \'thread_id\'').get())
    database.exec('ALTER TABLE messages ADD COLUMN thread_id TEXT NOT NULL DEFAULT \'default\'')
  if (!database.prepare('SELECT 1 FROM pragma_table_info(\'messages\') WHERE name = \'image\'').get())
    database.exec('ALTER TABLE messages ADD COLUMN image TEXT')
  if (!database.prepare('SELECT 1 FROM pragma_table_info(\'messages\') WHERE name = \'video\'').get())
    database.exec('ALTER TABLE messages ADD COLUMN video TEXT')
  database.exec('CREATE INDEX IF NOT EXISTS messages_by_thread ON messages (thread_id)')
  database.exec('CREATE INDEX IF NOT EXISTS messages_by_image ON messages (image) WHERE image IS NOT NULL')
  database.exec('CREATE INDEX IF NOT EXISTS messages_by_video ON messages (video) WHERE video IS NOT NULL')
  database.exec('CREATE TABLE IF NOT EXISTS thread_titles (thread_id TEXT PRIMARY KEY, title TEXT NOT NULL)')
  database.exec(`
    CREATE TABLE IF NOT EXISTS thread_modes (
      thread_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL CHECK (mode IN ('agent', 'image', 'video'))
    )
  `)
  database.exec('CREATE TABLE IF NOT EXISTS generation_records (message_id TEXT PRIMARY KEY, details TEXT NOT NULL)')
  database.exec('CREATE TABLE IF NOT EXISTS uploaded_images (filename TEXT PRIMARY KEY, thread_id TEXT NOT NULL)')
  database.exec('CREATE TABLE IF NOT EXISTS uploaded_videos (filename TEXT PRIMARY KEY, thread_id TEXT NOT NULL)')
  database.exec('CREATE TABLE IF NOT EXISTS deleted_threads (thread_id TEXT PRIMARY KEY)')
  database.exec(`
    CREATE TABLE IF NOT EXISTS uploaded_documents (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      name TEXT NOT NULL,
      text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS uploaded_documents_by_thread ON uploaded_documents (thread_id);
  `)
  if (!database.prepare("SELECT 1 FROM pragma_table_info('uploaded_documents') WHERE name = 'has_original'").get())
    database.exec('ALTER TABLE uploaded_documents ADD COLUMN has_original INTEGER NOT NULL DEFAULT 0')
  database.exec('CREATE TABLE IF NOT EXISTS media_object_locations (key TEXT PRIMARY KEY, provider TEXT NOT NULL)')
  if (!database.prepare("SELECT 1 FROM pragma_table_info('media_object_locations') WHERE name = 'public_url'").get())
    database.exec('ALTER TABLE media_object_locations ADD COLUMN public_url TEXT')
  migrateGenerationProviders(database)
}

function migrateGenerationProviders(database: DatabaseSync): void {
  if (Number(database.prepare('PRAGMA user_version').get()?.user_version) >= 1)
    return

  database.exec(`
    UPDATE generation_records
    SET details = json_set(details, '$.input.provider', 'qiniu-volcengine')
    WHERE CASE WHEN json_valid(details) THEN json_extract(details, '$.input.provider') END = 'modelink-volcengine';
    PRAGMA user_version = 1;
  `)
}

export function mediaObjectProvider(key: string): string | undefined {
  return db().prepare('SELECT provider FROM media_object_locations WHERE key = ?').get(key)?.provider as string | undefined
}

export function saveMediaObjectProvider(key: string, provider: string): void {
  db().prepare('INSERT INTO media_object_locations (key, provider) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET provider = excluded.provider').run(key, provider)
}

export function forgetMediaObject(key: string): void {
  db().prepare('DELETE FROM media_object_locations WHERE key = ?').run(key)
}

export function isDeletedThread(threadId: string): boolean {
  return Boolean(db().prepare('SELECT 1 FROM deleted_threads WHERE thread_id = ?').get(threadId))
}

export function readSessionMode(threadId: string): SessionMode | null {
  const stored = db().prepare('SELECT mode FROM thread_modes WHERE thread_id = ?').get(threadId)?.mode
  if (stored === 'agent' || isGenerationMode(stored))
    return stored

  // Older generation exchanges were saved as adjacent prompt and media rows.
  // Keep mixed or incomplete histories available through the Agent composer.
  const history = readHistory(threadId)
  let mode: SessionMode | null = null
  for (let index = 0; index < history.length; index += 2) {
    const prompt = history[index]
    const result = history[index + 1]
    if (prompt.role !== 'user' || result?.role !== 'assistant' || (!result.video && !result.image))
      return 'agent'
    mode = result.video ? 'video' : 'image'
  }
  return mode
}

export function claimSessionMode(threadId: string, requested: SessionMode): boolean {
  const initial = readSessionMode(threadId) ?? requested
  db().prepare(`
    INSERT OR IGNORE INTO thread_modes (thread_id, mode) SELECT ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM deleted_threads WHERE thread_id = ?)
  `).run(threadId, initial, threadId)
  return readSessionMode(threadId) === requested
}

export function switchSessionMode(threadId: string, mode: 'image' | 'video'): boolean {
  const previous = readSessionMode(threadId)
  if (!isGenerationMode(previous))
    return false

  const result = db().prepare(`
    INSERT INTO thread_modes (thread_id, mode) SELECT ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM deleted_threads WHERE thread_id = ?)
    ON CONFLICT(thread_id) DO UPDATE SET mode = excluded.mode WHERE thread_modes.mode IN ('image', 'video')
  `).run(threadId, mode, threadId)
  return result.changes === 1
}

export function readHistory(threadId: string): ChatMessage[] {
  return decodeMessages(db().prepare('SELECT id, role, content, image, video, attachments FROM messages WHERE thread_id = ? ORDER BY rowid').all(threadId))
}

export function readHistoryPage(threadId: string, before?: number, limit = 30): {
  messages: ChatMessage[]
  generations: Record<string, GenerationDetails>
  before: number | null
} {
  const connection = db()
  const bound = before === undefined
    ? ''
    : 'AND messages.rowid < ?'
  const rows = connection.prepare(`
    SELECT messages.rowid AS sequence, messages.*, generation_records.details
    FROM messages LEFT JOIN generation_records ON generation_records.message_id = messages.id
    WHERE messages.thread_id = ? ${bound}
    ORDER BY messages.rowid DESC LIMIT ?
  `).all(threadId, ...(before === undefined
    ? []
    : [before]), limit + 1)
  let hasMore = rows.length > limit
  if (hasMore)
    rows.pop()

  const oldest = rows.at(-1)
  // Keep a prompt and its generated artifacts together across page boundaries.
  if (hasMore && oldest?.role === 'assistant' && (oldest.image || oldest.video)) {
    const previous = connection.prepare(`
      SELECT messages.rowid AS sequence, messages.*, generation_records.details
      FROM messages LEFT JOIN generation_records ON generation_records.message_id = messages.id
      WHERE messages.thread_id = ? AND messages.rowid < ?
      ORDER BY messages.rowid DESC
    `).iterate(threadId, Number(oldest.sequence))
    for (const row of previous) {
      if (row.role === 'user') {
        rows.push(row)
        hasMore = !!previous.next().value
        break
      }
      if (!row.image && !row.video) {
        hasMore = true
        break
      }
      rows.push(row)
      hasMore = false
    }
  }

  const cursor = hasMore
    ? Number(rows.at(-1)?.sequence)
    : null
  const generations = Object.fromEntries(rows.flatMap(row =>
    typeof row.id === 'string' && typeof row.details === 'string'
      ? [
          [
            row.id,
            JSON.parse(row.details) as GenerationDetails,
          ],
        ]
      : [],
  ))
  const messages = decodeMessages(rows.reverse())
  return {
    messages,
    generations,
    before: cursor,
  }
}

function decodeMessages(rows: ReturnType<ReturnType<DatabaseSync['prepare']>['all']>): ChatMessage[] {
  return rows.flatMap(({ id, role, content, image, video, attachments }) =>
    typeof id === 'string' && (role === 'user' || role === 'assistant') && typeof content === 'string'
      ? [
          {
            id,
            role,
            content,
            ...(typeof attachments === 'string' && JSON.parse(attachments)),
            ...(typeof image === 'string' && { image }),
            ...(typeof video === 'string' && { video }),
          },
        ]
      : [],
  )
}

export function saveMessage(threadId: string, message: ChatMessage): boolean {
  const attachments = message.references?.length || message.documents?.length
    ? JSON.stringify({
        references: message.references,
        referencePositions: message.referencePositions,
        documents: message.documents,
        documentAttachments: message.documentAttachments,
        documentPositions: message.documentPositions,
      })
    : null
  return db().prepare(`
    INSERT INTO messages (id, thread_id, role, content, image, video, attachments) SELECT ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM deleted_threads WHERE thread_id = ?)
    ON CONFLICT(id) DO UPDATE SET content = excluded.content, attachments = excluded.attachments
    WHERE messages.thread_id = excluded.thread_id
  `).run(message.id, threadId, message.role, message.content, message.image ?? null, message.video ?? null, attachments, threadId).changes === 1
}

export function saveUploadedDocument(threadId: string, { id, name, text }: StoredDocument, hasOriginal = false): boolean {
  return db().prepare(`
    INSERT INTO uploaded_documents (id, thread_id, name, text, has_original) SELECT ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM deleted_threads WHERE thread_id = ?)
  `).run(id, threadId, name, text, Number(hasOriginal), threadId).changes === 1
}

export function readDocument(threadId: string, id: string): StoredDocument | undefined {
  const row = db().prepare('SELECT name, text FROM uploaded_documents WHERE thread_id = ? AND id = ?').get(threadId, id)
  if (typeof row?.name === 'string' && typeof row.text === 'string')
    return { id, name: row.name, text: row.text }
}

export function readDocumentAttachment(threadId: string, id: string): DocumentAttachment | undefined {
  const name = db().prepare('SELECT name FROM uploaded_documents WHERE thread_id = ? AND id = ?').get(threadId, id)?.name
  if (typeof name === 'string')
    return { id, name }
}

export function hasImageArtifact(threadId: string, filename: string): boolean {
  return Boolean(db().prepare(`
    SELECT 1 FROM messages WHERE thread_id = ? AND role = 'assistant' AND image = ?
    UNION ALL
    SELECT 1 FROM uploaded_images WHERE thread_id = ? AND filename = ?
    LIMIT 1
  `).get(threadId, filename, threadId, filename))
}

export function hasVideoArtifact(threadId: string, filename: string): boolean {
  return Boolean(db().prepare(`
    SELECT 1 FROM messages WHERE thread_id = ? AND role = 'assistant' AND video = ?
    UNION ALL
    SELECT 1 FROM uploaded_videos WHERE thread_id = ? AND filename = ?
    LIMIT 1
  `).get(threadId, filename, threadId, filename))
}

export function saveUploadedMedia(threadId: string, filename: string, kind: 'image' | 'video'): void {
  const table = kind === 'image'
    ? 'uploaded_images'
    : 'uploaded_videos'
  const result = db().prepare(`
    INSERT INTO ${table} (thread_id, filename) SELECT ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM deleted_threads WHERE thread_id = ?)
  `).run(threadId, filename, threadId)
  if (!result.changes)
    throw new Error('此对话已删除。')
}

export function saveUploadedImage(threadId: string, filename: string): void {
  saveUploadedMedia(threadId, filename, 'image')
}

export function readGenerations(threadId: string): Record<string, GenerationDetails> {
  const rows = db().prepare(`
    SELECT messages.id, generation_records.details
    FROM generation_records
    JOIN messages ON messages.id = generation_records.message_id
    WHERE messages.thread_id = ?
  `).all(threadId)
  return Object.fromEntries(rows.flatMap(({ id, details }) => typeof id === 'string' && typeof details === 'string'
    ? [
        [
          id,
          JSON.parse(details) as GenerationDetails,
        ],
      ]
    : []))
}

interface MediaExchangeUser extends ChatMessage {
  generation?: GenerationDetails
}

export function hasPublishedMediaExchange(threadId: string, taskId: string): boolean {
  return Boolean(db().prepare(`
    SELECT 1 FROM generation_records JOIN messages ON messages.id = generation_records.message_id
    WHERE messages.id = ? AND messages.thread_id = ? AND messages.role = 'user'
  `).get(taskId, threadId))
}

function recordMediaExchange(connection: DatabaseSync, threadId: string, user: MediaExchangeUser, artifacts: ChatMessage[]): void {
  if (!saveMessage(threadId, user))
    throw new Error('无法保存此对话的生成结果。')
  if (user.generation) {
    connection.prepare('INSERT INTO generation_records (message_id, details) VALUES (?, ?)')
      .run(user.id, JSON.stringify(user.generation))
  }
  for (const artifact of artifacts)
    saveMessage(threadId, artifact)
}

export function saveMediaExchange(threadId: string, user: MediaExchangeUser, assistant: ChatMessage, ...additionalImages: ChatMessage[]): void {
  const connection = db()
  connection.exec('BEGIN')
  try {
    recordMediaExchange(connection, threadId, user, [assistant, ...additionalImages])
    connection.exec('COMMIT')
  }
  catch (error) {
    connection.exec('ROLLBACK')
    throw error
  }
}

export function publishQueuedMediaExchange(threadId: string, user: MediaExchangeUser, artifacts: ChatMessage[], assertLease: () => void): boolean {
  const connection = db()
  connection.exec('BEGIN IMMEDIATE')
  try {
    assertLease()
    const published = hasPublishedMediaExchange(threadId, user.id)
    if (!published)
      recordMediaExchange(connection, threadId, user, artifacts)
    assertLease()
    connection.exec('COMMIT')
    return !published
  }
  catch (error) {
    connection.exec('ROLLBACK')
    throw error
  }
}

interface ThreadCursor {
  lastMessage: number
  id: string
}

const threadPageSize = 20

export function parseThreadCursor(token: string): ThreadCursor | undefined {
  if (!/^[\w-]{1,512}$/.test(token))
    return undefined
  try {
    const cursor: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))
    if (typeof cursor === 'object' && cursor !== null && 'lastMessage' in cursor && 'id' in cursor
      && typeof cursor.lastMessage === 'number' && Number.isSafeInteger(cursor.lastMessage)
      && cursor.lastMessage >= 0 && typeof cursor.id === 'string' && cursor.id.length > 0) {
      return { lastMessage: cursor.lastMessage, id: cursor.id }
    }
  }
  catch {
    return undefined
  }
}

function threadTitle(saved: unknown, prompt: unknown): string {
  if (typeof saved === 'string')
    return saved
  return typeof prompt === 'string' && prompt.trim()
    ? prompt.replace(/\s+/g, ' ').trim().slice(0, 60)
    : '新对话'
}

export function readThreadTitle(threadId: string): string {
  const connection = db()
  const saved = connection.prepare('SELECT title FROM thread_titles WHERE thread_id = ?').get(threadId)?.title
  const prompt = connection.prepare(
    'SELECT content FROM messages WHERE thread_id = ? AND role = \'user\' ORDER BY rowid LIMIT 1',
  ).get(threadId)?.content
  return threadTitle(saved, prompt)
}

function selectThreads(cursor?: ThreadCursor, limit = -1): (ChatThread & ThreadCursor)[] {
  const boundary = cursor ? 'WHERE (last_message < ? OR (last_message = ? AND id > ?))' : ''
  const rows = db().prepare(`
    WITH activity AS (
      SELECT thread_id AS id, MAX(rowid) AS last_message FROM messages GROUP BY thread_id
      UNION ALL
      SELECT thread_id, 0 FROM thread_titles
      WHERE NOT EXISTS (SELECT 1 FROM messages WHERE messages.thread_id = thread_titles.thread_id)
    ), page AS (
      SELECT id, last_message FROM activity ${boundary}
      ORDER BY last_message DESC, id LIMIT ?
    )
    SELECT page.id, page.last_message, thread_titles.title AS saved_title, (
      SELECT content FROM messages AS first
      WHERE first.thread_id = page.id AND first.role = 'user'
      ORDER BY first.rowid LIMIT 1
    ) AS title
    FROM page LEFT JOIN thread_titles ON thread_titles.thread_id = page.id
    ORDER BY page.last_message DESC, page.id
  `).all(...(cursor
    ? [cursor.lastMessage, cursor.lastMessage, cursor.id]
    : []), limit)
  return rows.map(row => ({
    id: String(row.id),
    lastMessage: Number(row.last_message),
    title: threadTitle(row.saved_title, row.title),
  }))
}

export function readThreads(): ChatThread[] {
  return selectThreads().map(({ id, title }) => ({ id, title }))
}

export function readThreadPage(cursor?: ThreadCursor): ChatThreadPage {
  const rows = selectThreads(cursor, threadPageSize + 1)
  const hasMore = rows.length > threadPageSize
  if (hasMore)
    rows.pop()
  const last = rows.at(-1)
  const nextCursor = hasMore && last
    ? Buffer.from(JSON.stringify({ lastMessage: last.lastMessage, id: last.id })).toString('base64url')
    : null
  return {
    sessions: rows.map(({ id, title }) => ({ id, title })),
    nextCursor,
    hasMore,
  }
}

export function readTitlePrompt(threadId: string, messageId: string): string | undefined {
  const first = db().prepare(`
    SELECT id, content FROM messages
    WHERE thread_id = ? AND role = 'user'
      AND thread_id NOT IN (SELECT thread_id FROM thread_titles)
    ORDER BY rowid LIMIT 1
  `).get(threadId)
  if (first?.id === messageId && typeof first.content === 'string')
    return first.content
}

export function saveAutomaticTitle(threadId: string, title: string): boolean {
  return db().prepare(`
    INSERT INTO thread_titles (thread_id, title) SELECT ?, ?
    WHERE EXISTS (SELECT 1 FROM messages WHERE thread_id = ?)
    ON CONFLICT(thread_id) DO NOTHING
  `).run(threadId, title, threadId).changes === 1
}

export function saveInitialGenerationTitle(threadId: string, prompt: string): void {
  db().prepare(`
    INSERT OR IGNORE INTO thread_titles (thread_id, title) SELECT ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM messages WHERE thread_id = ?)
      AND NOT EXISTS (SELECT 1 FROM deleted_threads WHERE thread_id = ?)
  `).run(threadId, threadTitle(undefined, prompt), threadId, threadId)
}

export function renameThread(threadId: string, title: string): boolean {
  return db().prepare(`
    INSERT INTO thread_titles (thread_id, title) SELECT ?, ?
    WHERE EXISTS (SELECT 1 FROM messages WHERE thread_id = ?)
       OR EXISTS (SELECT 1 FROM thread_modes WHERE thread_id = ?)
    ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title
  `).run(threadId, title, threadId, threadId).changes === 1
}

export interface ThreadMediaFile {
  kind: 'image' | 'video' | 'document'
  filename: string
}

export function deleteThread(threadId: string): 'missing' | 'busy' | ThreadMediaFile[] {
  if (runningThreads.has(threadId))
    return 'busy'

  const connection = db()
  connection.exec('BEGIN IMMEDIATE')
  try {
    if (isDeletedThread(threadId)) {
      connection.exec('COMMIT')
      return []
    }
    const exists = connection.prepare(`
      SELECT 1 FROM messages WHERE thread_id = ?
      UNION ALL SELECT 1 FROM thread_modes WHERE thread_id = ?
      UNION ALL SELECT 1 FROM thread_titles WHERE thread_id = ?
      UNION ALL SELECT 1 FROM uploaded_images WHERE thread_id = ?
      UNION ALL SELECT 1 FROM uploaded_documents WHERE thread_id = ?
      UNION ALL SELECT 1 FROM uploaded_videos WHERE thread_id = ?
      LIMIT 1
    `).get(threadId, threadId, threadId, threadId, threadId, threadId)
    if (!exists) {
      connection.exec('COMMIT')
      return 'missing'
    }
    const candidates = connection.prepare(`
      SELECT 'image' AS kind, image AS filename FROM messages WHERE thread_id = ? AND image IS NOT NULL
      UNION SELECT 'video', video FROM messages WHERE thread_id = ? AND video IS NOT NULL
      UNION SELECT 'image', filename FROM uploaded_images WHERE thread_id = ?
      UNION SELECT 'video', filename FROM uploaded_videos WHERE thread_id = ?
      UNION SELECT 'document', id FROM uploaded_documents WHERE thread_id = ? AND has_original = 1
    `).all(threadId, threadId, threadId, threadId, threadId)

    connection.prepare('INSERT INTO deleted_threads (thread_id) VALUES (?)').run(threadId)
    connection.prepare('DELETE FROM generation_records WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ?)').run(threadId)
    connection.prepare('DELETE FROM messages WHERE thread_id = ?').run(threadId)
    connection.prepare('DELETE FROM thread_modes WHERE thread_id = ?').run(threadId)
    connection.prepare('DELETE FROM thread_titles WHERE thread_id = ?').run(threadId)
    connection.prepare('DELETE FROM uploaded_videos WHERE thread_id = ?').run(threadId)
    connection.prepare('DELETE FROM uploaded_images WHERE thread_id = ?').run(threadId)
    connection.prepare('DELETE FROM uploaded_documents WHERE thread_id = ?').run(threadId)

    const files: ThreadMediaFile[] = []
    for (const { kind, filename } of candidates) {
      if (kind === 'document' && typeof filename === 'string')
        files.push({ kind, filename })
      else if ((kind === 'image' || kind === 'video') && typeof filename === 'string' && !hasStoredMedia(kind, filename))
        files.push({ kind, filename })
    }
    connection.exec('COMMIT')
    return files
  }
  catch (error) {
    connection.exec('ROLLBACK')
    throw error
  }
}

export function hasStoredMedia(kind: 'image' | 'video', filename: string): boolean {
  if (kind === 'video')
    return Boolean(db().prepare('SELECT 1 FROM messages WHERE video = ? UNION ALL SELECT 1 FROM uploaded_videos WHERE filename = ? LIMIT 1').get(filename, filename))
  return Boolean(db().prepare(`
    SELECT 1 FROM messages WHERE image = ?
    UNION ALL SELECT 1 FROM uploaded_images WHERE filename = ?
    LIMIT 1
  `).get(filename, filename))
}
