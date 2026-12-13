import { createFileRoute } from '@tanstack/react-router'
import { getModelSettingsCatalog } from '@/server/media'
import { modelSettingsRequest } from '@/server/model-settings'
import { getTextModelSettingsCatalog } from '@/server/qiniu-chat'

function handleModelSettings(request: Request): Promise<Response> {
  return modelSettingsRequest(request, {
    ...getModelSettingsCatalog(),
    text: getTextModelSettingsCatalog(),
  })
}

export const Route = createFileRoute('/api/model-settings')({
  server: {
    handlers: {
      GET: ({ request }) => handleModelSettings(request),
      PUT: ({ request }) => handleModelSettings(request),
    },
  },
})
