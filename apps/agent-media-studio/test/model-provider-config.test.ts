import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { modelProviderConfigRequest, readModelProviderCredentials } from '../src/server/model-provider-config'
import { modelProviderDefinitions } from '../src/shared/model/model-provider-config'

function request(values?: { provider?: string, displayName: string, baseUrl: string, apiKey: string }): Promise<Response> {
  return modelProviderConfigRequest(new Request('http://localhost/api/model-provider-config', values && {
    method: 'PUT',
    body: JSON.stringify(values),
  }))
}

it('adds Volcengine independently of an existing Qiniu configuration and keeps both API keys private', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'model-provider-config-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  const baseUrl = 'https://api.qnaigc.com/v1'
  const volcengineBaseUrl = 'https://ark.cn-beijing.volces.com/api/v3'
  const apiKey = 'test-model-provider-secret'
  const volcengineKey = 'test-volcengine-provider-secret'
  const unsavedVolcengine = {
    provider: 'volcengine',
    displayName: '',
    baseUrl: volcengineBaseUrl,
    saved: false,
    hasApiKey: false,
  }
  const savedQiniu = {
    provider: 'qiniu',
    displayName: '七牛云',
    baseUrl,
    saved: true,
    hasApiKey: true,
  }
  const savedVolcengine = {
    ...unsavedVolcengine,
    displayName: modelProviderDefinitions.volcengine.name,
    saved: true,
    hasApiKey: true,
  }
  try {
    expect(await (await request()).json()).toEqual({
      connections: [
        {
          provider: 'qiniu',
          displayName: '',
          baseUrl,
          saved: false,
          hasApiKey: false,
        },
        unsavedVolcengine,
      ],
    })
    expect((await request({ displayName: '', baseUrl, apiKey: '' })).status).toBe(400)
    expect(readModelProviderCredentials('volcengine')).toBeUndefined()
    expect((await request({ displayName: '', baseUrl: 'http://localhost', apiKey })).status).toBe(400)
    expect((await request({
      provider: 'unknown',
      displayName: '',
      baseUrl,
      apiKey,
    })).status).toBe(400)

    const saved = await request({ displayName: '七牛云', baseUrl, apiKey })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ connection: savedQiniu })
    expect(await (await request()).json()).toEqual({
      connections: [savedQiniu, unsavedVolcengine],
    })

    const databasePath = join(directory, 'model-provider-configs.sqlite')
    const database = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const readKey = (provider: string) => database.prepare('SELECT apiKey FROM model_provider_configs WHERE provider = ?').get(provider)?.apiKey
      const originalQiniuKey = readKey('qiniu')
      expect(originalQiniuKey).toBeTruthy()
      expect(readFileSync(databasePath).includes(apiKey)).toBe(false)

      const volcengineValues = { provider: 'volcengine', displayName: savedVolcengine.displayName, baseUrl: volcengineBaseUrl }
      expect((await request({ ...volcengineValues, apiKey: '' })).status).toBe(400)
      const added = await request({ ...volcengineValues, apiKey: volcengineKey })
      expect(added.status).toBe(200)
      expect(await added.json()).toEqual({ connection: savedVolcengine })
      expect(readKey('qiniu')).toBe(originalQiniuKey)
      const originalVolcengineKey = readKey('volcengine')
      expect(originalVolcengineKey).toBeTruthy()
      expect(readFileSync(databasePath).includes(volcengineKey)).toBe(false)
      expect(readModelProviderCredentials('qiniu')).toEqual({ baseUrl, apiKey })
      expect(readModelProviderCredentials('volcengine')).toEqual({ baseUrl: volcengineBaseUrl, apiKey: volcengineKey })

      const edited = await request({ ...volcengineValues, displayName: '火山方舟', apiKey: '' })
      expect(edited.status).toBe(200)
      expect(readKey('volcengine')).toBe(originalVolcengineKey)
      expect(await (await request()).json()).toEqual({
        connections: [
          savedQiniu,
          { ...savedVolcengine, displayName: '火山方舟' },
        ],
      })

      expect((await request({ displayName: 'Modelink', baseUrl, apiKey: 'replacement-key' })).status).toBe(200)
      expect(readKey('qiniu')).not.toBe(originalQiniuKey)
      expect(readKey('volcengine')).toBe(originalVolcengineKey)
      expect(readFileSync(databasePath).includes('replacement-key')).toBe(false)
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
