import { createFileRoute } from '@tanstack/react-router'
import { SearchProvidersConsole } from '@/pages/console/search-providers-console'

export const Route = createFileRoute('/console_/search-providers')({
  component: SearchProvidersConsole,
})
