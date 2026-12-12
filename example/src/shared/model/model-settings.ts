export const modelKinds = ['image', 'video', 'text'] as const
export type ModelKind = (typeof modelKinds)[number]

export interface ModelIdentity {
  provider: string
  modelId: string
}

export interface ModelSetting extends ModelIdentity {
  name: string
  enabled: boolean
  acceptsImages?: boolean
}

export interface FeatureModelSettings {
  agent: ModelIdentity | null
  title: ModelIdentity | null
}

export type ModelSettings = Record<ModelKind, ModelSetting[]> & {
  features: FeatureModelSettings
}

export type ModelSettingsUpdate
  = | { kind: ModelKind, models: (ModelIdentity & Pick<ModelSetting, 'enabled'>)[] }
    | { kind: 'features', features: FeatureModelSettings }

export function modelIdentityKey(model: ModelIdentity): string {
  return JSON.stringify([model.provider, model.modelId])
}

const providerLabels: Record<string, string> = {
  'qiniu': '七牛云',
  'qiniu-queue': '七牛云',
  'qiniu-volcengine': '七牛云',
  'volcengine': '火山方舟',
}

export function modelProviderLabel(provider: string): string {
  return Object.hasOwn(providerLabels, provider)
    ? providerLabels[provider]
    : provider
}
