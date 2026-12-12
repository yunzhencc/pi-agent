import type { SearchProviderConnection, SearchProviderSelection } from './search-provider-config'

export interface ServiceSettings {
  search: {
    selection: SearchProviderSelection
    providers: SearchProviderConnection[]
  }
  storage: {
    provider: string | null
    defaultProvider: string | null
    options: { provider: string, name: string, bucket: string }[]
  }
}

export type ServiceSettingsUpdate
  = | { kind: 'search', selection: SearchProviderSelection }
    | { kind: 'storage', provider: string }
