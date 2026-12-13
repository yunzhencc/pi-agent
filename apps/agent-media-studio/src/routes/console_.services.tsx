import { createFileRoute } from '@tanstack/react-router'
import { ServiceSettingsConsole } from '@/pages/console/service-settings-console'

export const Route = createFileRoute('/console_/services')({
  component: ServiceSettingsConsole,
})
