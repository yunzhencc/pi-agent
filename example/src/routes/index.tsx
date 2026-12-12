import type { JSX } from 'react'
import type { StudioCatalogs } from '@/shared/api'
import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { StudioLoading, StudioPage } from '@/pages/studio'

const getCreationModels = createServerFn({ method: 'GET' }).handler(async () => {
  const [{ getAgentModels }, { getMediaModels }] = await Promise.all([
    import('../server/agent'),
    import('../server/media'),
  ])
  return {
    agent: getAgentModels(),
    ...getMediaModels(),
  } satisfies StudioCatalogs
})

export const Route = createFileRoute('/')({
  loader: () => getCreationModels(),
  component: StudioRoute,
  pendingComponent: StudioLoading,
})

function StudioRoute(): JSX.Element {
  return <StudioPage catalogs={Route.useLoaderData()} />
}
