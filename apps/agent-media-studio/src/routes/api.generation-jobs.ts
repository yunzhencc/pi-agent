import { createFileRoute } from '@tanstack/react-router'
import { generationJobResponse } from '@/server/generation-api'

export const Route = createFileRoute('/api/generation-jobs')({
  server: {
    handlers: {
      GET: ({ request }) => generationJobResponse(request),
    },
  },
})
