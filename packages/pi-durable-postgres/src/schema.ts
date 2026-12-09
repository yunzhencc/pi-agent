// Adapted from Pi Durable 1.8.0 (10724db88), MIT, Copyright (c) 2026 Earendil Inc.
export const tables = {
  durableMetadata: 'pi_durable_durable_metadata',
  recordIds: 'pi_durable_record_ids',
  conversations: 'pi_durable_conversations',
  entries: 'pi_durable_entries',
  tasks: 'pi_durable_tasks',
  submissions: 'pi_durable_submissions',
  documents: 'pi_durable_documents',
  documentRevisions: 'pi_durable_document_revisions',
} as const

const indexes = {
  conversationsByOwnerConversation: 'pi_durable_conversations_by_owner_conversation',
  conversationsByOwnerTask: 'pi_durable_conversations_by_owner_task',
  entriesByConversation: 'pi_durable_entries_by_conversation',
  entryHeadsByConversation: 'pi_durable_entry_heads_by_conversation',
  tasksByStatus: 'pi_durable_tasks_by_status',
  tasksByConversation: 'pi_durable_tasks_by_conversation',
  tasksByAbortRequested: 'pi_durable_tasks_by_abort_requested',
  tasksByBackground: 'pi_durable_tasks_by_background',
  submissionsByRequest: 'pi_durable_submissions_by_request',
  submissionsByConversation: 'pi_durable_submissions_by_conversation',
  submissionsByStatus: 'pi_durable_submissions_by_status',
  documentsByAddress: 'pi_durable_documents_by_address',
  documentsByScope: 'pi_durable_documents_by_scope',
  documentRevisionsByKind: 'pi_durable_document_revisions_by_kind',
} as const

export const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS ${tables.durableMetadata} (
      session_id TEXT PRIMARY KEY,
      next_id BIGINT NOT NULL,
      next_seq BIGINT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS ${tables.recordIds} (
      session_id TEXT NOT NULL REFERENCES ${tables.durableMetadata}(session_id) ON DELETE CASCADE,
      id BIGINT NOT NULL,
      record_type TEXT NOT NULL CHECK (record_type IN ('conversation', 'entry', 'task', 'submission', 'document')),
      PRIMARY KEY (session_id, id)
    )`,
  `CREATE TABLE IF NOT EXISTS ${tables.conversations} (
      session_id TEXT NOT NULL REFERENCES ${tables.durableMetadata}(session_id) ON DELETE CASCADE,
      id BIGINT NOT NULL,
      owner_conversation_id BIGINT,
      owner_task_id BIGINT,
      record TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    )`,
  `CREATE INDEX IF NOT EXISTS ${indexes.conversationsByOwnerConversation} ON ${tables.conversations} (session_id, owner_conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS ${indexes.conversationsByOwnerTask} ON ${tables.conversations} (session_id, owner_task_id, id)`,
  `CREATE TABLE IF NOT EXISTS ${tables.entries} (
      session_id TEXT NOT NULL REFERENCES ${tables.durableMetadata}(session_id) ON DELETE CASCADE,
      id BIGINT NOT NULL,
      conversation_id BIGINT NOT NULL,
      head BIGINT,
      commit_seq BIGINT NOT NULL,
      record TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    )`,
  `CREATE INDEX IF NOT EXISTS ${indexes.entriesByConversation} ON ${tables.entries} (session_id, conversation_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS ${indexes.entryHeadsByConversation} ON ${tables.entries} (session_id, conversation_id, id DESC) WHERE head IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS ${tables.tasks} (
      session_id TEXT NOT NULL REFERENCES ${tables.durableMetadata}(session_id) ON DELETE CASCADE,
      id BIGINT NOT NULL,
      conversation_id BIGINT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'waiting', 'sleeping', 'completing', 'terminal')),
      abort_requested BIGINT NOT NULL CHECK (abort_requested IN (0, 1)),
      background BIGINT NOT NULL CHECK (background IN (0, 1)),
      record TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    )`,
  `CREATE INDEX IF NOT EXISTS ${indexes.tasksByStatus} ON ${tables.tasks} (session_id, status, id)`,
  `CREATE INDEX IF NOT EXISTS ${indexes.tasksByConversation} ON ${tables.tasks} (session_id, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS ${indexes.tasksByAbortRequested} ON ${tables.tasks} (session_id, abort_requested, id)`,
  `CREATE INDEX IF NOT EXISTS ${indexes.tasksByBackground} ON ${tables.tasks} (session_id, background, id)`,
  `CREATE TABLE IF NOT EXISTS ${tables.submissions} (
      session_id TEXT NOT NULL REFERENCES ${tables.durableMetadata}(session_id) ON DELETE CASCADE,
      id BIGINT NOT NULL,
      conversation_id BIGINT NOT NULL,
      request_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('queued', 'placed', 'done', 'unanswered')),
      record TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    )`,
  `CREATE INDEX IF NOT EXISTS ${indexes.submissionsByRequest} ON ${tables.submissions} (session_id, conversation_id, md5(request_id))`,
  `CREATE INDEX IF NOT EXISTS ${indexes.submissionsByConversation} ON ${tables.submissions} (session_id, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS ${indexes.submissionsByStatus} ON ${tables.submissions} (session_id, status, id)`,
  `CREATE TABLE IF NOT EXISTS ${tables.documents} (
      session_id TEXT NOT NULL REFERENCES ${tables.durableMetadata}(session_id) ON DELETE CASCADE,
      id BIGINT NOT NULL,
      kind TEXT NOT NULL,
      family BIGINT NOT NULL CHECK (family IN (0, 1)),
      key_value TEXT NOT NULL,
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('session', 'conversation', 'task')),
      owner_id BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      retired_at BIGINT,
      record TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    )`,
  `CREATE INDEX IF NOT EXISTS ${indexes.documentsByAddress}
      ON ${tables.documents} (session_id, scope_kind, owner_id, family, md5(kind), md5(key_value), created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS ${indexes.documentsByScope} ON ${tables.documents} (session_id, scope_kind, owner_id, id)`,
  `CREATE TABLE IF NOT EXISTS ${tables.documentRevisions} (
      session_id TEXT NOT NULL REFERENCES ${tables.durableMetadata}(session_id) ON DELETE CASCADE,
      document_id BIGINT NOT NULL,
      seq BIGINT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')),
      version BIGINT NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (session_id, document_id, seq)
    )`,
  `CREATE INDEX IF NOT EXISTS ${indexes.documentRevisionsByKind} ON ${tables.documentRevisions} (session_id, document_id, kind, seq DESC)`,
]
