import type { Executor } from './database.js'
import type { Cell } from './rows.js'

export async function readRows<T extends object>(
  executor: Executor,
  sql: string,
  values: readonly unknown[],
): Promise<T[]> {
  return values.length
    ? executor.all<T>(sql, JSON.stringify(values))
    : []
}

export async function runForEach(executor: Executor, sql: string, values: readonly Cell[]): Promise<void> {
  if (values.length)
    await executor.run(sql, JSON.stringify(values))
}

export async function insertRows(
  executor: Executor,
  table: string,
  columns: readonly string[],
  rows: readonly (readonly Cell[])[],
  conflict = '',
): Promise<void> {
  // Keep each statement below PostgreSQL's bind parameter limit.
  const chunkSize = Math.floor(60_000 / columns.length)
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize)
    const placeholders = columns.map(() => '?').join(', ')
    const groups = chunk.map(() => `($1, ${placeholders})`).join(', ')
    await executor.run(
      `INSERT INTO ${table} (session_id, ${columns.join(', ')}) VALUES ${groups} ${conflict}`,
      ...chunk.flat(),
    )
  }
}
