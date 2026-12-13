export const modelProviderDefinitions = {
  qiniu: {
    name: '七牛云',
    baseUrl: 'https://api.qnaigc.com/v1',
  },
  volcengine: {
    name: '火山云',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  },
} as const

export type ModelProviderId = keyof typeof modelProviderDefinitions

export interface ModelProviderConnection {
  provider: ModelProviderId
  displayName: string
  baseUrl: string
  hasApiKey: boolean
  saved: boolean
}

export interface ModelProviderConnectionValues {
  provider: ModelProviderId
  displayName: string
  baseUrl: string
  apiKey: string
}
