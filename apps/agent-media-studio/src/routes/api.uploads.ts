import { createFileRoute } from '@tanstack/react-router'
import { uploadDocument } from '@/server/documents'
import { uploadReference } from '@/server/media'

export const Route = createFileRoute('/api/uploads')({
  server: {
    handlers: {
      POST: ({ request }) => new URL(request.url).searchParams.get('kind') === 'document'
        ? uploadDocument(request)
        : uploadReference(request),
    },
  },
})
