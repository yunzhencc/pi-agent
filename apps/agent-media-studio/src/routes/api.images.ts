import { createFileRoute } from '@tanstack/react-router'
import { queueMedia } from '@/server/generation-api'
import { serveMedia } from '@/server/media'

export const Route = createFileRoute('/api/images')({
  server: {
    handlers: {
      GET: ({ request }) => serveMedia(request),
      POST: ({ request }) => queueMedia(request, 'image'),
    },
  },
})
