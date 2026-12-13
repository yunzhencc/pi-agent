import type { ServiceSettings } from '@/shared/model/service-settings'
import { createFileRoute } from '@tanstack/react-router'
import { readSearchProviderConnections, readSearchProviderSelection, saveSearchProviderSelection } from '@/server/search-provider-config'
import { readStorageServiceSettings, setDefaultStorageConfig, StorageConfigError } from '@/server/storage-config'
import { isSearchProviderSelection } from '@/shared/model/search-provider-config'

function json(value: ServiceSettings | { error: string }, status = 200): Response {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

function readSettings(): Response {
  return json({
    search: {
      selection: readSearchProviderSelection(),
      providers: readSearchProviderConnections(),
    },
    storage: readStorageServiceSettings(),
  })
}

async function handleServiceSettings(request: Request): Promise<Response> {
  try {
    if (request.method === 'GET')
      return readSettings()

    const input = await request.json().catch(() => null)
    if (input?.kind === 'search' && isSearchProviderSelection(input.selection)) {
      if (!saveSearchProviderSelection(input.selection))
        return json({ error: '请先配置该搜索供应商的 API Key。' }, 409)
      return readSettings()
    }

    if (input?.kind === 'storage') {
      setDefaultStorageConfig(input.provider)
      return readSettings()
    }

    return json({ error: '服务配置格式无效。' }, 400)
  }
  catch (error) {
    if (error instanceof StorageConfigError)
      return json({ error: error.message }, error.status)
    return json({ error: '无法读取或保存服务设置。' }, 500)
  }
}

export const Route = createFileRoute('/api/service-settings')({
  server: {
    handlers: {
      GET: ({ request }) => handleServiceSettings(request),
      PUT: ({ request }) => handleServiceSettings(request),
    },
  },
})
