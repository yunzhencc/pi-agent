import { createFileRoute } from '@tanstack/react-router'
import { StorageConsole } from '@/pages/console/storage-console'

export const Route = createFileRoute('/console')({
  component: StorageConsole,
})
