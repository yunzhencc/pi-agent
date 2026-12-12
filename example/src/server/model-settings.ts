import type { FeatureModelSettings, ModelKind, ModelSetting, ModelSettings, ModelSettingsUpdate } from '@/shared/model/model-settings'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { modelIdentityKey, modelKinds } from '@/shared/model/model-settings'
import { chatDatabasePath } from './history'

type Catalog = Record<ModelKind, readonly Omit<ModelSetting, 'enabled'>[]>

const modelIdentitySchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
})
const settingsListSchema = z.array(modelIdentitySchema.extend({
  enabled: z.boolean(),
}))
const featureSettingsSchema = z.object({
  agent: modelIdentitySchema.nullable(),
  title: modelIdentitySchema.nullable(),
})
const updateSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.enum(modelKinds),
    models: settingsListSchema,
  }),
  z.object({
    kind: z.literal('features'),
    features: featureSettingsSchema,
  }),
])

function withDatabase<Result>(operation: (database: DatabaseSync) => Result): Result {
  const directory = dirname(chatDatabasePath())
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const database = new DatabaseSync(join(directory, 'model-settings.sqlite'))
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS model_settings (
        kind TEXT PRIMARY KEY,
        settings TEXT NOT NULL
      );
    `)
    migrateModelSettings(database)
    return operation(database)
  }
  finally {
    database.close()
  }
}

function inTransaction<Result>(database: DatabaseSync, begin: 'BEGIN' | 'BEGIN IMMEDIATE', operation: () => Result): Result {
  database.exec(begin)
  try {
    const result = operation()
    database.exec('COMMIT')
    return result
  }
  catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

function migrateModelSettings(database: DatabaseSync): void {
  if (Number(database.prepare('PRAGMA user_version').get()?.user_version) >= 1)
    return

  inTransaction(database, 'BEGIN IMMEDIATE', () => {
    const update = database.prepare('UPDATE model_settings SET settings = ? WHERE kind = ?')
    for (const row of database.prepare('SELECT kind, settings FROM model_settings WHERE kind <> \'features\'').all()) {
      if (!String(row.settings).includes('modelink-volcengine'))
        continue
      const settings = settingsListSchema.parse(JSON.parse(String(row.settings)))
      const renamed = settings.map(setting => setting.provider === 'modelink-volcengine'
        ? { ...setting, provider: 'qiniu-volcengine' }
        : setting)
      update.run(JSON.stringify(renamed), row.kind)
    }
    database.exec('PRAGMA user_version = 1')
  })
}

function mergeSettings<Model extends Omit<ModelSetting, 'enabled'>>(
  database: DatabaseSync,
  kind: ModelKind,
  models: readonly Model[],
): (Model & { enabled: boolean })[] {
  const row = database.prepare('SELECT settings FROM model_settings WHERE kind = ?').get(kind)
  const settings = row
    ? settingsListSchema.parse(JSON.parse(String(row.settings)))
    : []
  const remaining = new Map(models.map(model => [
    modelIdentityKey(model),
    model,
  ]))
  const configured = settings.flatMap((setting) => {
    const key = modelIdentityKey(setting)
    const model = remaining.get(key)
    remaining.delete(key)
    return model
      ? [
          { ...model, enabled: setting.enabled },
        ]
      : []
  })
  return [
    ...configured,
    ...Array.from(remaining.values(), model => ({ ...model, enabled: true })),
  ]
}

export function applyModelSettings<Model extends Omit<ModelSetting, 'enabled'>>(kind: ModelKind, models: readonly Model[]): (Model & { enabled: boolean })[] {
  return withDatabase(database => mergeSettings(database, kind, models))
}

function readFeatures(database: DatabaseSync): FeatureModelSettings {
  const row = database.prepare('SELECT settings FROM model_settings WHERE kind = ?').get('features')
  return row
    ? featureSettingsSchema.parse(JSON.parse(String(row.settings)))
    : { agent: null, title: null }
}

export function readFeatureModelSettings(): FeatureModelSettings {
  return withDatabase(readFeatures)
}

function readSettings(database: DatabaseSync, catalog: Catalog): ModelSettings {
  return {
    image: mergeSettings(database, 'image', catalog.image),
    video: mergeSettings(database, 'video', catalog.video),
    text: mergeSettings(database, 'text', catalog.text),
    features: readFeatures(database),
  }
}

function matchesCatalog(update: Exclude<ModelSettingsUpdate, { kind: 'features' }>, catalog: Catalog): boolean {
  const expected = new Set(catalog[update.kind].map(modelIdentityKey))
  return update.models.length === expected.size && update.models.every(model => expected.delete(modelIdentityKey(model)))
}

function json(data: object, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

function invalidUpdate(database: DatabaseSync, update: ModelSettingsUpdate, catalog: Catalog): string | undefined {
  if (update.kind === 'features') {
    const enabled = new Set(mergeSettings(database, 'text', catalog.text).filter(model => model.enabled).map(modelIdentityKey))
    const { agent, title } = update.features
    if ((agent && !enabled.has(modelIdentityKey(agent))) || (title && !enabled.has(modelIdentityKey(title))))
      return '请为功能选择已启用的文本模型，或恢复为自动选择。'
    return
  }

  if (!matchesCatalog(update, catalog))
    return '模型目录已变更，请刷新后重试。'
  if (update.kind === 'text') {
    const features = readFeatures(database)
    const disabled = new Set(update.models.filter(model => !model.enabled).map(modelIdentityKey))
    if (Object.values(features).some(model => model && disabled.has(modelIdentityKey(model))))
      return '该模型正在用于 Agent 对话或会话自动命名，请先在「功能模型」中更换模型，再停用。'
  }
}

export async function modelSettingsRequest(request: Request, catalog: Catalog): Promise<Response> {
  try {
    if (request.method === 'GET')
      return withDatabase(database => inTransaction(database, 'BEGIN', () => json(readSettings(database, catalog))))

    const input = updateSchema.safeParse(await request.json().catch(() => null))
    if (!input.success)
      return json({ error: '模型配置格式无效。' }, 400)
    const update = input.data
    return withDatabase(database => inTransaction(database, 'BEGIN IMMEDIATE', () => {
      const error = invalidUpdate(database, update, catalog)
      if (error)
        return json({ error }, 409)
      const settings = update.kind === 'features'
        ? update.features
        : update.models
      database.prepare(`
        INSERT INTO model_settings (kind, settings) VALUES (?, ?)
        ON CONFLICT(kind) DO UPDATE SET settings = excluded.settings
      `).run(update.kind, JSON.stringify(settings))
      return json(readSettings(database, catalog))
    }))
  }
  catch {
    return json({ error: '无法读取或保存模型配置。' }, 500)
  }
}
