import { createFileRoute } from '@tanstack/react-router'
import { searchProviderConfigRequest } from '@/server/search-provider-config'

export const Route = createFileRoute('/api/search-provider-config')({
  server: {
    handlers: {
      GET: ({ request }) => searchProviderConfigRequest(request),
      PUT: ({ request }) => searchProviderConfigRequest(request),
    },
  },
})
