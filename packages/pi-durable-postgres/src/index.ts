import type { Storage } from '@earendil-works/pi-durable'
import type { Pool } from 'pg'
import { createHash } from 'node:crypto'
import { Database, inTransaction } from './database.js'
import { schemaStatements, tables } from './schema.js'
import { PostgresStorage } from './storage.js'

export interface PostgresStorageOptions {
  readonly pool: Pool
  readonly namespace: string
  readonly storageKey: string
}

const schemaVersion = 2
const storesTable = 'pi_durable_stores'
const versionTable = 'pi_durable_schema'

export async function openPostgresStorage({ pool, namespace, storageKey }: PostgresStorageOptions): Promise<Storage> {
  if (typeof namespace !== 'string' || namespace.length === 0
    || typeof storageKey !== 'string' || storageKey.length === 0) {
    throw new TypeError('namespace and storageKey must be non-empty strings')
  }
  const sessionId = createHash('sha256').update(JSON.stringify([namespace, storageKey])).digest('hex')

  await inTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext(\'pi-durable-postgres\'), hashtext(current_schema()))')
    await client.query(`CREATE TABLE IF NOT EXISTS ${versionTable} (
      singleton boolean PRIMARY KEY CHECK (singleton), version integer NOT NULL
    )`)
    const { rows: [current] } = await client.query<{ version: number }>(
      `SELECT version FROM ${versionTable} WHERE singleton`,
    )
    let version = current?.version ?? 0
    if (version < 0 || version > schemaVersion) {
      throw new Error(`Unsupported Pi Durable PostgreSQL schema version: ${version}`)
    }
    if (version === 0) {
      for (const statement of schemaStatements) await client.query(statement)
      version = 1
    }
    if (version === 1) {
      // Keep a store's identity separate from its allocator: missing metadata on reopen is corruption.
      await client.query(`CREATE TABLE ${storesTable} (session_id TEXT PRIMARY KEY)`)
      await client.query(`INSERT INTO ${storesTable} SELECT session_id FROM ${tables.durableMetadata}`)
    }
    if (current?.version !== schemaVersion) {
      await client.query(
        `INSERT INTO ${versionTable} VALUES (true, $1)
         ON CONFLICT (singleton) DO UPDATE SET version = excluded.version`,
        [schemaVersion],
      )
    }

    const created = await client.query(
      `INSERT INTO ${storesTable} VALUES ($1) ON CONFLICT DO NOTHING`,
      [sessionId],
    )
    if (created.rowCount === 1) {
      await client.query(
        `INSERT INTO ${tables.durableMetadata} (session_id, next_id, next_seq) VALUES ($1, 2, 1)`,
        [sessionId],
      )
    }
    else {
      const metadata = await client.query(
        `SELECT 1 FROM ${tables.durableMetadata} WHERE session_id = $1
         AND next_id BETWEEN 2 AND 9007199254740992 AND next_seq BETWEEN 1 AND 9007199254740992`,
        [sessionId],
      )
      if (metadata.rowCount !== 1)
        throw new Error('Durable PostgreSQL metadata is missing or invalid')
    }
  })
  return new PostgresStorage(new Database(pool, sessionId))
}
