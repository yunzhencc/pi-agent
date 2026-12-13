import { createFileRoute } from '@tanstack/react-router'
import { storageConfigRequest } from '@/server/storage-config'

export const Route = createFileRoute('/api/storage-configs')({
  server: {
    handlers: {
      GET: ({ request }) => storageConfigRequest(request),
      PUT: ({ request }) => storageConfigRequest(request),
      POST: ({ request }) => storageConfigRequest(request),
      DELETE: ({ request }) => storageConfigRequest(request),
    },
  },
})
