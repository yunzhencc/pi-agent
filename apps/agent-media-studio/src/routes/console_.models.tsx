import { createFileRoute } from '@tanstack/react-router'
import { ModelSettingsConsole } from '@/pages/console/model-settings-console'

export const Route = createFileRoute('/console_/models')({
  component: ModelSettingsConsole,
})
