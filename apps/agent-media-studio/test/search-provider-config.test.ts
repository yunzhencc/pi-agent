import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { readSearchProviderCredentials, searchProviderConfigRequest } from '../src/server/search-provider-config'

function request(values?: { provider: string, apiKey: string }): Promise<Response> {
  return searchProviderConfigRequest(new Request('http://localhost/api/search-provider-config', values && {
    method: 'PUT',
    body: JSON.stringify(values),
  }))
}

it('stores a masked DeepSeek credential and preserves an existing key when the form is left blank', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'search-provider-config-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('SEARCH_DEEPSEEK_API_KEY', 'environment-only-key')
  const provider = 'deepseek'
  const apiKey = 'test-search-provider-key'
  const unconfigured = {
    providers: [
      { provider, hasApiKey: false, saved: false },
    ],
  }
  const configured = {
    providers: [
      { provider, hasApiKey: true, saved: true },
    ],
  }

  try {
    expect(await (await request()).json()).toEqual(unconfigured)
    expect(readSearchProviderCredentials(provider)).toBeUndefined()
    expect((await request({ provider, apiKey: '' })).status).toBe(400)
    expect((await request({ provider: 'unknown', apiKey })).status).toBe(400)

    const saved = await request({ provider, apiKey })
    expect(saved.status).toBe(200)
    expect(saved.headers.get('Cache-Control')).toBe('no-store')
    expect(await saved.json()).toEqual(configured)
    expect(await (await request()).json()).toEqual(configured)
    expect(readSearchProviderCredentials(provider)).toEqual({ apiKey })

    const path = join(directory, 'search-provider-configs.sqlite')
    const database = new DatabaseSync(path, { readOnly: true })
    try {
      const encryptedKey = () => database.prepare('SELECT apiKey FROM search_provider_configs WHERE provider = ?').get(provider)?.apiKey
      const originalKey = encryptedKey()
      expect(originalKey).toBeTypeOf('string')
      expect(readFileSync(path).includes(apiKey)).toBe(false)

      expect(await (await request({ provider, apiKey: '' })).json()).toEqual(configured)
      expect(encryptedKey()).toBe(originalKey)

      const replacement = 'replacement-search-provider-key'
      expect(await (await request({ provider, apiKey: replacement })).json()).toEqual(configured)
      expect(encryptedKey()).not.toBe(originalKey)
      expect(readFileSync(path).includes(replacement)).toBe(false)
      expect(readSearchProviderCredentials(provider)).toEqual({ apiKey: replacement })
    }
    finally {
      database.close()
    }
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
