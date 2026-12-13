import type { SearchProviderConnection, SearchProviderId, SearchProviderSelection } from '../shared/model/search-provider-config'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { isSearchProviderSelection, searchProviderDefinitions } from '../shared/model/search-provider-config'
import { decryptConfigSecret, encryptConfigSecret } from './config-key'
import { chatDatabasePath } from './history'

const providerIds = Object.keys(searchProviderDefinitions) as SearchProviderId[]
const configSchema = z.object({
  provider: z.custom<SearchProviderId>(value => typeof value === 'string' && Object.hasOwn(searchProviderDefinitions, value)),
  apiKey: z.string().trim().max(4096),
})

function withDatabase<Value>(operation: (database: DatabaseSync, keyPath: string) => Value): Value {
  const directory = dirname(chatDatabasePath())
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const database = new DatabaseSync(join(directory, 'search-provider-configs.sqlite'))
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS search_provider_configs (
        provider TEXT PRIMARY KEY,
        apiKey TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS search_provider_selection (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        selection TEXT NOT NULL
      );
    `)
    return operation(database, join(directory, '.search-provider-config.key'))
  }
  finally {
    database.close()
  }
}

function publicConnections(database: DatabaseSync): SearchProviderConnection[] {
  const saved = new Set(database.prepare('SELECT provider FROM search_provider_configs').all().map(row => row.provider))
  return providerIds.map(provider => ({
    provider,
    hasApiKey: saved.has(provider),
    saved: saved.has(provider),
  }))
}

export function readSearchProviderConnections(): SearchProviderConnection[] {
  return withDatabase(publicConnections)
}

function readCredentials(database: DatabaseSync, keyPath: string, provider: SearchProviderId): { apiKey: string } | undefined {
  const row = database.prepare('SELECT apiKey FROM search_provider_configs WHERE provider = ?').get(provider)
  if (row) {
    return {
      apiKey: decryptConfigSecret(keyPath, provider, String(row.apiKey)),
    }
  }
}

export function readSearchProviderCredentials(provider: SearchProviderId): { apiKey: string } | undefined {
  return withDatabase((database, keyPath) => readCredentials(database, keyPath, provider))
}

export function readSearchProviderSelection(): SearchProviderSelection {
  return withDatabase((database) => {
    const row = database.prepare('SELECT selection FROM search_provider_selection WHERE id = 1').get()
    if (!row)
      return 'env'
    return isSearchProviderSelection(row.selection)
      ? row.selection
      : 'disabled'
  })
}

export function saveSearchProviderSelection(selection: SearchProviderSelection): boolean {
  return withDatabase((database, keyPath) => {
    if (selection !== 'env' && selection !== 'disabled') {
      try {
        if (!readCredentials(database, keyPath, selection)?.apiKey)
          return false
      }
      catch {
        return false
      }
    }

    database.prepare(`
      INSERT INTO search_provider_selection (id, selection) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET selection = excluded.selection
    `).run(selection)
    return true
  })
}

function json(data: object, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

export async function searchProviderConfigRequest(request: Request): Promise<Response> {
  try {
    if (request.method === 'GET') {
      return json({
        providers: readSearchProviderConnections(),
      })
    }

    const input = configSchema.safeParse(await request.json().catch(() => null))
    if (!input.success)
      return json({ error: '请检查搜索供应商和 API Key。' }, 400)

    return withDatabase((database, keyPath) => {
      const { provider, apiKey } = input.data
      if (apiKey) {
        database.prepare(`
          INSERT INTO search_provider_configs (provider, apiKey) VALUES (?, ?)
          ON CONFLICT(provider) DO UPDATE SET apiKey = excluded.apiKey
        `).run(provider, encryptConfigSecret(keyPath, provider, apiKey))
      }
      const providers = publicConnections(database)
      if (!providers.some(connection => connection.provider === provider && connection.saved))
        return json({ error: '请输入 API Key。' }, 400)
      return json({ providers })
    })
  }
  catch {
    return json({ error: '无法读取或保存搜索供应商配置。' }, 500)
  }
}
