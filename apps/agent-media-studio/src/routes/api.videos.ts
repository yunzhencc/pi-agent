import { createFileRoute } from '@tanstack/react-router'
import { queueMedia } from '@/server/generation-api'
import { serveMedia } from '@/server/media'

export const Route = createFileRoute('/api/videos')({
  server: {
    handlers: {
      GET: ({ request }) => serveMedia(request, 'video'),
      POST: ({ request }) => queueMedia(request, 'video'),
    },
  },
})
