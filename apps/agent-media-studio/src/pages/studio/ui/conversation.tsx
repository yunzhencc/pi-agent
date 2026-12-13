import type { JSX } from 'react'
import type { useConversationSidebarSize } from '../model/use-conversation-sidebar-size'
import type { StudioCatalogs } from '@/shared/api'
import { MediaSessionContext } from '../model/media-session-context'
import { useStudioConversation } from '../model/use-studio-conversation'
import { ArtifactDetail } from './artifact-detail'
import { ConversationSidebar, ConversationTitle } from './conversation-sidebar'
import { ConversationTimeline } from './conversation-timeline'
import { StudioComposer } from './studio-composer'

export function Conversation({ catalogs, resizeHandle }: {
  catalogs: StudioCatalogs
  resizeHandle: ReturnType<typeof useConversationSidebarSize>['handle']
}): JSX.Element {
  const { title, showStartLayout, sidebar, timeline, composer, artifact } = useStudioConversation(catalogs)

  return (
    <MediaSessionContext value={timeline.threadId}>
      <ConversationSidebar resizeHandle={resizeHandle} {...sidebar} />
      <div className="playground" data-conversation={showStartLayout ? undefined : true}>
        <header className="absolute inset-x-0 top-0 z-2 flex h-16 items-center px-5 [@media(max-width:540px)]:hidden">
          <ConversationTitle title={title} />
        </header>
        <ConversationTimeline {...timeline} />
        <StudioComposer {...composer} />
        {artifact && <ArtifactDetail {...artifact} />}
      </div>
    </MediaSessionContext>
  )
}
