import { Buffer } from 'node:buffer'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getMediaFiles, readStorageServiceSettings, setDefaultStorageConfig, storageConfigRequest } from '../src/server/storage-config'

const { upload, url, deleteObject, adapter } = vi.hoisted(() => ({
  upload: vi.fn(),
  url: vi.fn(),
  deleteObject: vi.fn(),
  adapter: vi.fn(),
}))

vi.mock('files-sdk', () => ({
  Files: class {
    upload = upload
    url = url
    delete = deleteObject
  },
}))

vi.mock('files-sdk/s3', () => ({ s3: adapter }))

const tos = {
  provider: 'tos',
  name: '媒体',
  bucket: 'studio-media',
  region: 'cn-beijing',
  endpoint: 'https://tos-s3-cn-beijing.volces.com',
  accessKeyId: 'test-access',
  secretAccessKey: 'test-secret-not-for-clients',
}

function request(method: string, body?: unknown, query = ''): Promise<Response> {
  return storageConfigRequest(new Request(`http://localhost/api/storage-configs${query}`, {
    method,
    ...(body !== undefined && {
      body: JSON.stringify(body),
    }),
  }))
}

it('stores credentials encrypted, tests the configured provider and resets verification when updated', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'storage-console-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  const getObject = vi.fn(async (input: string | URL) => String(input).includes('?')
    ? new Response(upload.mock.calls.at(-1)?.[1].toString())
    : new Response(null, { status: 403 }))
  vi.stubGlobal('fetch', getObject)
  url.mockResolvedValue('https://storage.example.com/signed-test?signature=test')
  try {
    expect(() => getMediaFiles()).toThrow('通过连接测试')
    const saved = await request('PUT', tos)
    expect(saved.status).toBe(200)
    const { item } = await saved.json()
    expect(item).toMatchObject({
      provider: 'tos',
      hasCredentials: true,
      status: 'untested',
      isDefault: false,
    })
    expect(item).not.toHaveProperty('accessKeyId')
    expect(item).not.toHaveProperty('secretAccessKey')
    expect(readFileSync(join(directory, 'storage-configs.sqlite')).includes(Buffer.from(tos.secretAccessKey))).toBe(false)
    expect(statSync(join(directory, '.storage-config.key')).mode & 0o777).toBe(0o600)
    expect((await request('POST', { provider: 'tos', action: 'default' })).status).toBe(400)
    expect(readStorageServiceSettings()).toEqual({ provider: null, defaultProvider: null, options: [] })
    expect(() => setDefaultStorageConfig('tos')).toThrow('请先通过连接测试')

    const tested = await request('POST', { provider: 'tos', action: 'test' })
    expect((await tested.json()).item.status).toBe('passed')
    expect(adapter).toHaveBeenCalledWith(expect.objectContaining({
      credentials: { accessKeyId: tos.accessKeyId, secretAccessKey: tos.secretAccessKey },
    }))
    expect(deleteObject).toHaveBeenCalledWith(upload.mock.calls.at(-1)?.[0])
    expect(getObject).toHaveBeenCalledWith('https://storage.example.com/signed-test?signature=test', expect.objectContaining({ redirect: 'error' }))
    expect(getMediaFiles().provider).toBe('tos')
    expect(readStorageServiceSettings()).toEqual({
      provider: 'tos',
      defaultProvider: null,
      options: [
        { provider: 'tos', name: tos.name, bucket: tos.bucket },
      ],
    })
    const oss = {
      ...tos,
      provider: 'oss',
      region: 'cn-beijing',
      endpoint: 'https://s3.oss-cn-beijing.aliyuncs.com',
    }
    await request('PUT', oss)
    await request('POST', { provider: 'oss', action: 'test' })
    expect(() => getMediaFiles()).toThrow('选择默认对象存储')
    expect(readStorageServiceSettings().provider).toBeNull()
    expect(readStorageServiceSettings().options.map(config => config.provider)).toEqual(['tos', 'oss'])
    expect((await (await request('POST', { provider: 'tos', action: 'default' })).json()).item.isDefault).toBe(true)
    expect(getMediaFiles().provider).toBe('tos')
    expect(setDefaultStorageConfig('oss').isDefault).toBe(true)
    expect(readStorageServiceSettings().provider).toBe('oss')
    expect(readStorageServiceSettings().defaultProvider).toBe('oss')
    expect(getMediaFiles('oss').provider).toBe('oss')
    await request('DELETE', undefined, '?provider=oss')
    expect(readStorageServiceSettings().provider).toBe('tos')

    getObject.mockReset().mockImplementation(async () => new Response(upload.mock.calls.at(-1)?.[1].toString()))
    expect((await (await request('POST', { provider: 'tos', action: 'test' })).json()).item).toMatchObject({
      status: 'failed',
      testMessage: expect.stringContaining('私有读取校验'),
    })

    const changed = await request('PUT', {
      ...tos,
      region: 'cn-guangzhou',
      endpoint: 'https://tos-s3-cn-guangzhou.volces.com',
      accessKeyId: undefined,
      secretAccessKey: undefined,
    })
    expect((await changed.json()).item).toMatchObject({ hasCredentials: true, status: 'untested', isDefault: false })
    expect((await request('PUT', { ...tos, endpoint: 'https://127.0.0.1' })).status).toBe(400)
    expect((await request('DELETE', undefined, '?provider=tos')).status).toBe(200)
    expect(await (await request('GET')).json()).toEqual({ items: [] })
  }
  finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
