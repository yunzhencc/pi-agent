export const searchProviderDefinitions = {
  deepseek: { name: 'DeepSeek' },
} as const

export type SearchProviderId = keyof typeof searchProviderDefinitions
export type SearchProviderSelection = 'env' | 'disabled' | SearchProviderId

export function isSearchProviderSelection(value: unknown): value is SearchProviderSelection {
  return typeof value === 'string' && (value === 'env' || value === 'disabled' || Object.hasOwn(searchProviderDefinitions, value))
}

export interface SearchProviderConnection {
  provider: SearchProviderId
  hasApiKey: boolean
  saved: boolean
}

export interface SearchProviderConnectionValues {
  provider: SearchProviderId
  apiKey: string
}
