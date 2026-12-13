import type { Editor } from '@tiptap/react'
import type { ConversationRun } from './conversation-run'
import type { CreationMode } from './creation-mode'
import type { ArtifactPreview } from './generation-presentation'
import type { ChatMessage, ChatThread, GenerationDetails } from '@/shared/api'
import type { ModelSummary } from '@/shared/api/catalogs'
import type { ImageCapabilities, ImageSettings, VideoMode, VideoModelId, VideoSettings } from '@/shared/model'

export interface ComposerState {
  editor: Editor | null
  mode: CreationMode
  savedMode: CreationMode | null
  restored: boolean
  busy: boolean
  hasText: boolean
  inert: boolean
  error?: string
  referenceCount: number
  modelCatalog: { provider?: string, models: readonly ModelSummary[] } | null
  model?: ModelSummary
  image?: { capabilities: ImageCapabilities, settings: ImageSettings, onChange: (settings: ImageSettings) => void }
  video: {
    model: VideoModelId
    settings: VideoSettings
    onChange: (settings: VideoSettings) => void
    mode?: VideoMode
    modes: { mode: VideoMode, reason?: string, warning?: string }[]
    selectMode: (mode: VideoMode) => void
    maxImageReferences: number
    maxVideoReferences: number
    videoCount: number
  }
  changeMode: (mode: CreationMode) => Promise<boolean>
  selectModel: (id: string) => void
  addLocalFiles: (files: File[]) => Promise<void>
  send: () => Promise<void>
}

export interface TimelineState {
  threadId: string
  historyMessages: ChatMessage[]
  activeRun?: ConversationRun
  generations: Record<string, GenerationDetails>
  pagination: {
    older: number | null
    olderStatus: 'idle' | 'loading' | 'error'
    firstItemIndex: number
    loadOlder: () => Promise<void>
  }
  showingHistory: boolean
  showStartLayout: boolean
  inert: boolean
  disabled: boolean
  error: string
  quoteUnavailable?: string
  onPreview: (preview: ArtifactPreview, trigger: HTMLButtonElement) => void
  quoteImage: (file: string) => void
  quoteVideo: (file: string) => void
  videoQuoteUnavailable?: string
  editGeneration: (generation: GenerationDetails) => Promise<void>
  retryGeneration: (generation: GenerationDetails) => Promise<void>
}

export interface SidebarState {
  threads: ChatThread[]
  pageStatus: 'idle' | 'loading' | 'error' | 'done'
  nextCursor: string | null | undefined
  onLoadMore: () => void
  current: string
  title: string
  busy: boolean
  running: ReadonlyMap<string, { mode: 'agent' | 'image' | 'video', pending: boolean }>
  onSelect: (id: string) => void
  onRename: (id: string, title: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onNew: () => void
}

export interface StudioState {
  title: string
  showStartLayout: boolean
  sidebar: SidebarState
  timeline: TimelineState
  composer: ComposerState
  artifact?: {
    preview: ArtifactPreview
    onSelect: (index: number) => void
    onClose: () => void
  }
}
