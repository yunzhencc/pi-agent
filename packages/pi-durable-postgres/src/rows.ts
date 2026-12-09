// Adapted from Pi Durable 1.8.0 (10724db88), MIT, Copyright (c) 2026 Earendil Inc.
// How Durable's records map to PostgreSQL: JSON text, and a document's scope and address columns.

import type { DocumentAddress, DocumentCreate, DocumentRecord } from '@earendil-works/pi-durable'

/** A value of a stored cell, as Durable's rows hold them. */
export type Cell = string | number | null

/** A document's scope as its `scope_kind` and `owner_id` columns. */
export interface ScopeColumns {
  readonly scopeKind: DocumentRecord['scope']['kind']
  readonly ownerId: number
}

/** Parses a stored JSON column. */
export const parseJson = <T>(value: string): T => JSON.parse(value) as T

/** Encodes a value as a stored JSON column. */
export const encodeJson = (value: unknown): string => JSON.stringify(value) as string

/** A document scope's columns. */
export function scopeColumns(scope: DocumentRecord['scope']): ScopeColumns {
  switch (scope.kind) {
    case 'session':
      return { scopeKind: 'session', ownerId: 0 }
    case 'conversation':
      return { scopeKind: 'conversation', ownerId: scope.conversationId }
    case 'task':
      return { scopeKind: 'task', ownerId: scope.taskId }
  }
}

/** A document address's columns, as `documents` stores and indexes them. */
export function addressParts(address: DocumentAddress | DocumentCreate | DocumentRecord): ScopeColumns & {
  kind: string
  family: number
  keyValue: string
} {
  const scope = scopeColumns(address.scope)
  return {
    kind: address.kind,
    ...scope,
    family: address.key === undefined
      ? 0
      : 1,
    keyValue: address.key ?? '',
  }
}

/** One string per document address, from its stored columns. */
export function addressColumnsKey(kind: string, scopeKind: string, ownerId: number, family: number, keyValue: string): string {
  return JSON.stringify([
    kind,
    scopeKind,
    ownerId,
    family,
    keyValue,
  ])
}

/** One string per document address. */
export function addressKey(address: DocumentAddress | DocumentCreate | DocumentRecord): string {
  const parts = addressParts(address)
  return addressColumnsKey(parts.kind, parts.scopeKind, parts.ownerId, parts.family, parts.keyValue)
}

/** Whether a document keeps only its current state: its revisions go at each new base and at retirement. */
export function isCurrentOnly(record: DocumentRecord): boolean {
  return record.scope.kind !== 'conversation' || record.history === 'latest'
}

/** A document record's `documents` row: id, kind, family, key, scope, owner, created and retired seqs, record. */
export function documentRow(record: DocumentRecord): Cell[] {
  const parts = addressParts(record)
  return [
    record.id,
    parts.kind,
    parts.family,
    parts.keyValue,
    parts.scopeKind,
    parts.ownerId,
    record.createdAt,
    record.retiredAt ?? null,
    encodeJson(record),
  ]
}
