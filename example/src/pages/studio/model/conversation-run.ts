import type { AbstractAgent } from '@ag-ui/client'
import type { CreationMode } from './creation-mode'
import type { ChatMessage, GenerationDetails } from '@/shared/api'

export interface ConversationRun {
  mode: CreationMode
  messages?: (AbstractAgent['messages'][number] & Pick<ChatMessage, 'documentAttachments' | 'documentPositions' | 'references' | 'referencePositions'>)[]
  generation?: GenerationDetails
  searchQuery?: string
  readingWebPage?: boolean
  pending: boolean
  revision: number
  error?: string
}
