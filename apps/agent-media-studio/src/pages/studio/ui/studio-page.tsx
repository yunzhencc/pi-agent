import type { CSSProperties, JSX } from 'react'
import type { StudioCatalogs } from '@/shared/api'
import { CopilotKitProvider } from '@copilotkit/react-core/v2'
import { Loader } from '@mantine/core'
import { useMergedRef } from '@mantine/hooks'
import { ClientOnly } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { useConversationSidebarSize } from '../model/use-conversation-sidebar-size'
import { Conversation } from './conversation'

export function StudioLoading(): JSX.Element {
  return (
    <div className="fixed inset-0 grid place-items-center" role="status" aria-label="正在打开对话">
      <Loader color="gray" aria-hidden="true" />
    </div>
  )
}

export function StudioPage({ catalogs }: { catalogs: StudioCatalogs }): JSX.Element {
  const shell = useRef<HTMLElement>(null)
  const sidebar = useConversationSidebarSize()
  const shellRef = useMergedRef(shell, sidebar.ref)

  useEffect(() => {
    const viewport = window.visualViewport
    const element = shell.current
    if (!viewport || !element)
      return

    const fitViewport = (): void => {
      element.style.setProperty('--visible-height', `${viewport.height}px`)
      element.style.setProperty('--visible-top', `${viewport.offsetTop}px`)
    }

    fitViewport()
    viewport.addEventListener('resize', fitViewport)
    viewport.addEventListener('scroll', fitViewport)
    return () => {
      viewport.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('scroll', fitViewport)
    }
  }, [])

  return (
    <main ref={shellRef} className="playground-shell" style={{ '--conversation-sidebar-width': `${sidebar.width}px` } as CSSProperties}>
      <ClientOnly fallback={<StudioLoading />}>
        <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
          <Conversation catalogs={catalogs} resizeHandle={sidebar.handle} />
        </CopilotKitProvider>
      </ClientOnly>
    </main>
  )
}
