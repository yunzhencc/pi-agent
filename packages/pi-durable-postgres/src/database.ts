import type { Pool, PoolClient } from 'pg'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'

export type Value = string | number | null

export interface Executor {
  all: <T extends object>(sql: string, ...values: Value[]) => Promise<T[]>
  get: <T extends object>(sql: string, ...values: Value[]) => Promise<T | undefined>
  run: (sql: string, ...values: Value[]) => Promise<void>
}

// PostgreSQL confirms these failures did not commit. Connection loss and
// other ambiguous outcomes must reach Durable without a retry.
const rollbackErrors = new Set(['40001', '40P01', '55P03'])

async function retryRolledBack<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    }
    catch (error) {
      if (!(error instanceof pg.DatabaseError) || !rollbackErrors.has(error.code ?? '') || attempt === 4) {
        throw error
      }
      await delay(10 * 2 ** attempt)
    }
  }
}

const types = {
  getTypeParser(oid: number) {
    // The schema stores Pi's numeric identifiers as int8 rather than int4.
    if (oid === 20)
      return (value: string) => Number(value)
    return pg.types.getTypeParser(oid)
  },
}

function executor(connection: Pool | PoolClient, sessionId: string): Executor {
  async function all<T extends object>(template: string, ...values: Value[]): Promise<T[]> {
    let index = 1
    const text = template.replace(/\?/g, () => `$${++index}`)
    const result = await connection.query<T>({
      text,
      values: [sessionId, ...values],
      types,
    })
    return result.rows
  }

  return {
    all,
    async get<T extends object>(sql: string, ...values: Value[]): Promise<T | undefined> {
      return (await all<T>(sql, ...values))[0]
    },
    run: async (sql, ...values) => { await all(sql, ...values) },
  }
}

export async function inTransaction<T>(pool: Pool, run: (client: PoolClient) => Promise<T>, readOnly = false): Promise<T> {
  const client = await pool.connect()
  let discard = false
  // A checked-out client can lose its socket between SQL calls. The pool
  // handles idle clients only, so keep this connection out of the pool.
  const onDisconnect = (): void => {
    discard = true
  }
  client.on('error', onDisconnect)
  try {
    await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN ISOLATION LEVEL READ COMMITTED')
    if (!readOnly)
      await client.query('SET LOCAL synchronous_commit = on')
    const result = await run(client)
    await client.query('COMMIT')
    return result
  }
  catch (error) {
    try {
      await client.query('ROLLBACK')
    }
    catch {
      discard = true
    }
    throw error
  }
  finally {
    client.release(discard)
    client.off('error', onDisconnect)
  }
}

export class Database {
  readonly all: Executor['all']
  readonly get: Executor['get'];

  constructor(private readonly pool: Pool, private readonly sessionId: string) {
    const connection = executor(pool, sessionId)
    this.all = <T extends object>(sql: string, ...values: Value[]) =>
      retryRolledBack(() => connection.all<T>(sql, ...values))
    this.get = <T extends object>(sql: string, ...values: Value[]) =>
      retryRolledBack(() => connection.get<T>(sql, ...values))
  }

  transaction<T>(run: (transaction: Executor) => Promise<T>, readOnly = false): Promise<T> {
    return retryRolledBack(() => inTransaction(this.pool, client => run(executor(client, this.sessionId)), readOnly))
  }
}
