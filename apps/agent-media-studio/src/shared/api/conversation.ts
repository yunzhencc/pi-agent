import type { GenerationDetails, ReferencePosition } from './generation'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  references?: string[]
  referencePositions?: ReferencePosition[]
  documents?: string[]
  documentAttachments?: DocumentAttachment[]
  documentPositions?: DocumentPosition[]
  image?: string
  video?: string
}

export interface DocumentAttachment {
  id: string
  name: string
}

export interface DocumentPosition {
  offset: number
  documentIndex: number
}

export interface ChatThread {
  id: string
  title: string
}

export type SessionMode = 'agent' | 'image' | 'video'

export interface ChatThreadPage {
  sessions: ChatThread[]
  nextCursor: string | null
  hasMore: boolean
}

export interface ConversationHistory {
  title?: string
  before?: number | null
  generations?: Record<string, GenerationDetails>
  messages: ChatMessage[]
  mode: SessionMode | null
}
