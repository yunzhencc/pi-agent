import { createFileRoute } from '@tanstack/react-router'
import { modelProviderConfigRequest } from '@/server/model-provider-config'

export const Route = createFileRoute('/api/model-provider-config')({
  server: {
    handlers: {
      GET: ({ request }) => modelProviderConfigRequest(request),
      PUT: ({ request }) => modelProviderConfigRequest(request),
    },
  },
})
