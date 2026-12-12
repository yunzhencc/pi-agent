import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PutObjectAclCommand, S3Client } from '@aws-sdk/client-s3'
import { Files } from 'files-sdk'
import { s3 } from 'files-sdk/s3'
import { z } from 'zod'
import { readOrCreateConfigKey } from './config-key'
import { chatDatabasePath } from './history'

const providerSchema = z.enum(['tos', 'oss', 'cos', 'kodo'])
type Provider = z.infer<typeof providerSchema>
type ConnectionStatus = 'untested' | 'passed' | 'failed'

const providerHosts: Record<Provider, RegExp> = {
  tos: /^tos-s3-[a-z0-9-]+\.volces\.com$/,
  oss: /^s3\.oss-[a-z0-9-]+\.aliyuncs\.com$/,
  cos: /^cos\.[a-z0-9-]+\.myqcloud\.com$/,
  kodo: /^s3\.[a-z0-9-]+\.qiniucs\.com$/,
}

const configSchema = z.object({
  provider: providerSchema,
  name: z.string().trim().min(1).max(80),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
  region: z.string().trim().regex(/^[a-z0-9-]{1,48}$/),
  endpoint: z.string().trim().url().max(200),
  accessKeyId: z.string().trim().max(256).optional(),
  secretAccessKey: z.string().trim().max(512).optional(),
})

type ConfigInput = z.infer<typeof configSchema>
interface ConfigRow {
  provider: Provider
  name: string
  bucket: string
  region: string
  endpoint: string
  credentials: string
  revision: string
  status: ConnectionStatus
  testMessage: string | null
  isDefault: number
}

export interface PublicStorageConfig extends Pick<ConfigRow, 'provider' | 'name' | 'bucket' | 'region' | 'endpoint' | 'status'> {
  hasCredentials: boolean
  testMessage?: string
  isDefault: boolean
}

export interface StorageServiceSettings {
  provider: string | null
  defaultProvider: string | null
  options: Pick<PublicStorageConfig, 'provider' | 'name' | 'bucket'>[]
}

class ConfigError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

export { ConfigError as StorageConfigError }

function consoleDatabase(): DatabaseSync {
  const directory = dirname(chatDatabasePath())
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const database = new DatabaseSync(join(directory, 'storage-configs.sqlite'))
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS storage_configs (
      provider TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      bucket TEXT NOT NULL,
      region TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      credentials TEXT NOT NULL,
      revision TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'untested',
      testMessage TEXT,
      isDefault INTEGER NOT NULL DEFAULT 0
    );
  `)
  return database
}

function withDatabase<Value>(operation: (database: DatabaseSync) => Value): Value {
  const database = consoleDatabase()
  try {
    return operation(database)
  }
  finally {
    database.close()
  }
}

function configKeyPath(): string {
  return join(dirname(chatDatabasePath()), '.storage-config.key')
}

function encryptCredentials(provider: Provider, accessKeyId: string, secretAccessKey: string): string {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', readOrCreateConfigKey(configKeyPath()), nonce)
  cipher.setAAD(Buffer.from(provider))
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ accessKeyId, secretAccessKey })),
    cipher.final(),
  ])
  return Buffer.concat([
    nonce,
    cipher.getAuthTag(),
    ciphertext,
  ]).toString('base64')
}

function decryptCredentials(row: ConfigRow): { accessKeyId: string, secretAccessKey: string } {
  const encrypted = Buffer.from(row.credentials, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', readFileSync(configKeyPath()), encrypted.subarray(0, 12))
  decipher.setAAD(Buffer.from(row.provider))
  decipher.setAuthTag(encrypted.subarray(12, 28))
  return JSON.parse(Buffer.concat([
    decipher.update(encrypted.subarray(28)),
    decipher.final(),
  ]).toString())
}

function publicConfig({ provider, name, bucket, region, endpoint, credentials, status, testMessage, isDefault }: ConfigRow): PublicStorageConfig {
  return {
    provider,
    name,
    bucket,
    region,
    endpoint,
    hasCredentials: !!credentials,
    status,
    testMessage: testMessage ?? undefined,
    isDefault: !!isDefault,
  }
}

function readConfig(database: DatabaseSync, provider: Provider): ConfigRow | undefined {
  return database.prepare('SELECT * FROM storage_configs WHERE provider = ?').get(provider) as ConfigRow | undefined
}

function saveConfig(input: ConfigInput): PublicStorageConfig {
  const endpoint = new URL(input.endpoint)
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || !providerHosts[input.provider].test(endpoint.hostname))
    throw new ConfigError('请输入该厂商的 HTTPS 外网 S3 Endpoint。')
  if (input.provider === 'cos' && !/-\d+$/.test(input.bucket))
    throw new ConfigError('腾讯 COS Bucket 名称需要包含 APPID。')

  return withDatabase((database) => {
    const previous = readConfig(database, input.provider)
    const hasNewCredentials = !!(input.accessKeyId && input.secretAccessKey)
    if ((!previous && !hasNewCredentials) || (!!input.accessKeyId !== !!input.secretAccessKey))
      throw new ConfigError('请输入完整的 Access Key 和 Secret Key。')

    const unchanged = previous?.bucket === input.bucket && previous.region === input.region && previous.endpoint === endpoint.origin && !hasNewCredentials
    const credentials = hasNewCredentials
      ? encryptCredentials(input.provider, input.accessKeyId!, input.secretAccessKey!)
      : previous!.credentials
    database.prepare(`
      INSERT INTO storage_configs (provider, name, bucket, region, endpoint, credentials, revision, status, testMessage, isDefault)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET name=excluded.name, bucket=excluded.bucket, region=excluded.region,
        endpoint=excluded.endpoint, credentials=excluded.credentials, revision=excluded.revision,
        status=excluded.status, testMessage=excluded.testMessage, isDefault=excluded.isDefault
    `).run(input.provider, input.name, input.bucket, input.region, endpoint.origin, credentials, unchanged
      ? previous.revision
      : randomUUID(), unchanged ? previous.status : 'untested', unchanged ? previous.testMessage : null, unchanged ? previous.isDefault : 0)
    return publicConfig(readConfig(database, input.provider)!)
  })
}

function filesForConfig(row: ConfigRow, timeout?: number): Files {
  return new Files({
    timeout,
    adapter: s3({
      bucket: row.bucket,
      endpoint: row.endpoint,
      region: row.region,
      credentials: decryptCredentials(row),
    }),
  })
}

function readVerifiedConfigs(database: DatabaseSync): ConfigRow[] {
  return database.prepare('SELECT * FROM storage_configs WHERE status = \'passed\' ORDER BY rowid').all() as (ConfigRow & Record<string, string | number | null>)[]
}

function effectiveConfig(verified: ConfigRow[]): ConfigRow | undefined {
  return verified.length === 1
    ? verified[0]
    : verified.find(row => row.isDefault)
}

export function readStorageServiceSettings(): StorageServiceSettings {
  return withDatabase((database) => {
    const verified = readVerifiedConfigs(database)
    return {
      provider: effectiveConfig(verified)?.provider ?? null,
      defaultProvider: verified.find(row => row.isDefault)?.provider ?? null,
      options: verified.map(({ provider, name, bucket }) => ({ provider, name, bucket })),
    }
  })
}

export function getMediaFiles(provider?: string): { provider: string, files: Files } {
  const row = withDatabase((database) => {
    if (provider !== undefined) {
      const saved = readConfig(database, providerSchema.parse(provider))
      if (!saved)
        throw new ConfigError('找不到该文件对应的对象存储配置。')
      return saved
    }
    const verified = readVerifiedConfigs(database)
    if (!verified.length)
      throw new ConfigError('请在控制台配置对象存储并通过连接测试。')
    const selected = effectiveConfig(verified)
    if (!selected)
      throw new ConfigError('请在控制台选择默认对象存储。')
    return selected
  })
  return {
    provider: row.provider,
    files: filesForConfig(row),
  }
}

export async function revokeTosMedia(key: string): Promise<void> {
  if (!/^pi-agent\/media\/(?:images|videos|documents)\/[a-z0-9-]+(?:\.[a-z0-9]+)*$/i.test(key))
    throw new ConfigError('无效的媒体对象路径。')
  const row = withDatabase(database => readConfig(database, 'tos'))
  if (!row)
    throw new ConfigError('找不到火山 TOS 配置。')
  const url = new URL(row.endpoint)
  url.hostname = `${row.bucket}.${url.hostname}`
  url.pathname = key

  const client = new S3Client({
    endpoint: row.endpoint,
    region: row.region,
    credentials: decryptCredentials(row),
    requestChecksumCalculation: 'WHEN_REQUIRED',
  })
  try {
    await client.send(new PutObjectAclCommand({ Bucket: row.bucket, Key: key, ACL: 'private' }))
  }
  finally {
    client.destroy()
  }
  const response = await fetch(url, {
    method: 'HEAD',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  })
  if (response.status !== 401 && response.status !== 403)
    throw new ConfigError(`TOS 对象私有访问验证失败（匿名请求 HTTP ${response.status}）。`)
}

async function probeConfig(row: ConfigRow): Promise<string | null> {
  const key = `pi-agent/connection-tests/${randomUUID()}.txt`
  const body = Buffer.from(randomUUID())
  const files = filesForConfig(row, 12_000)
  let stage = '上传'
  let failure: string | null = null
  try {
    await files.upload(key, body, { contentType: 'text/plain' })
    stage = '签名下载'
    const url = await files.url(key, { expiresIn: 60 })
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok || Number(response.headers.get('content-length')) > 1024 || await response.text() !== body.toString())
      throw new Error('Invalid probe response')
    stage = '私有读取校验'
    const unsignedUrl = new URL(url)
    unsignedUrl.search = ''
    const anonymous = await fetch(unsignedUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    await anonymous.body?.cancel()
    if (anonymous.status !== 401 && anonymous.status !== 403)
      throw new Error('Anonymous access must be denied')
  }
  catch {
    failure = `${stage}失败，请核对 Endpoint、地域、权限或网络连接。`
  }
  try {
    await files.delete(key)
  }
  catch {
    failure = failure
      ? `${failure}临时对象清理失败。`
      : '临时对象清理失败，请检查删除权限。'
  }
  return failure
}

async function testConfig(provider: Provider): Promise<PublicStorageConfig> {
  const row = withDatabase(database => readConfig(database, provider))
  if (!row)
    throw new ConfigError('找不到该存储配置。', 404)
  const failure = await probeConfig(row)
  return withDatabase((database) => {
    const result = database.prepare(`
      UPDATE storage_configs SET status = ?, testMessage = ?, isDefault = CASE WHEN ? IS NULL THEN isDefault ELSE 0 END
      WHERE provider = ? AND revision = ?
    `).run(failure ? 'failed' : 'passed', failure, failure, provider, row.revision)
    if (!result.changes)
      throw new ConfigError('测试期间配置已变更，请重试。', 409)
    return publicConfig(readConfig(database, provider)!)
  })
}

export function setDefaultStorageConfig(input: unknown): PublicStorageConfig {
  const parsed = providerSchema.safeParse(input)
  if (!parsed.success)
    throw new ConfigError('请选择已通过连接测试的对象存储。')
  const provider = parsed.data
  return withDatabase((database) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = readConfig(database, provider)
      if (row?.status !== 'passed')
        throw new ConfigError('请先通过连接测试。')
      database.prepare('UPDATE storage_configs SET isDefault = (provider = ?)').run(provider)
      database.exec('COMMIT')
      return publicConfig({ ...row, isDefault: 1 })
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  })
}

export async function storageConfigRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url)
    const origin = request.headers.get('origin')
    if ((origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site')
      throw new ConfigError('请求来源无效。', 403)
    if (request.method === 'GET') {
      return Response.json({
        items: withDatabase(database => (database.prepare('SELECT * FROM storage_configs ORDER BY rowid').all() as (ConfigRow & Record<string, string | number | null>)[]).map(publicConfig)),
      }, {
        headers: { 'Cache-Control': 'no-store' },
      })
    }
    if (request.method === 'DELETE') {
      const provider = providerSchema.parse(url.searchParams.get('provider'))
      withDatabase(database => database.prepare('DELETE FROM storage_configs WHERE provider = ?').run(provider))
      return Response.json({ ok: true })
    }

    const body: unknown = await request.json().catch(() => null)
    if (request.method === 'PUT') {
      return Response.json({
        item: saveConfig(configSchema.parse(body)),
      })
    }
    const { provider, action } = z.object({
      provider: providerSchema,
      action: z.enum(['test', 'default']),
    }).parse(body)
    return Response.json({
      item: action === 'test'
        ? await testConfig(provider)
        : setDefaultStorageConfig(provider),
    })
  }
  catch (error) {
    if (error instanceof ConfigError)
      return Response.json({ error: error.message }, { status: error.status })
    if (error instanceof z.ZodError)
      return Response.json({ error: '请检查厂商、配置名称、Bucket、Region 和 Endpoint。' }, { status: 400 })
    return Response.json({ error: '无法处理存储配置，请检查本地存储后重试。' }, { status: 500 })
  }
}
