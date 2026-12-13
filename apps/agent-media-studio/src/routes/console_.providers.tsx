import { createFileRoute } from '@tanstack/react-router'
import { ModelProvidersConsole } from '@/pages/console/model-providers-console'

export const Route = createFileRoute('/console_/providers')({
  component: ModelProvidersConsole,
})
