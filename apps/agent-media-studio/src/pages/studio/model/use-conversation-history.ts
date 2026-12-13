import type { ChatMessage, ConversationHistory, GenerationDetails } from '@/shared/api'
import { useRef, useState } from 'react'
import { historyRequest } from '../api/history'
import { groupGenerationMessages } from './group-generation-messages'

export function useConversationHistory(threadId: string, restored: boolean, activeThread: { current: string }): {
  historyMessages: ChatMessage[]
  generations: Record<string, GenerationDetails>
  older: number | null
  olderStatus: 'idle' | 'loading' | 'error'
  firstItemIndex: number
  loadOlder: () => Promise<void>
  resetOlder: () => void
  installHistory: (page: Omit<ConversationHistory, 'mode'>, threadId: string) => void
} {
  const [historyMessages, setHistoryMessages] = useState<ChatMessage[]>([])
  const [generations, setGenerations] = useState<Record<string, GenerationDetails>>({})
  const [older, setOlder] = useState<number | null>(null)
  const [olderStatus, setOlderStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [firstItemIndex, setFirstItemIndex] = useState(1_000_000)
  const historyThread = useRef<string | undefined>(undefined)
  const olderRequest = useRef<symbol | undefined>(undefined)

  function resetOlder(): void {
    olderRequest.current = undefined
    setOlderStatus('idle')
  }

  function installHistory(page: Omit<ConversationHistory, 'mode'>, id: string): void {
    const { messages, generations, before } = page
    const sameThread = historyThread.current === id
    historyThread.current = id
    if (!sameThread) {
      setHistoryMessages(messages)
      setGenerations(generations ?? {})
      setOlder(before ?? null)
      setFirstItemIndex(1_000_000)
      return
    }
    const incoming = new Map(messages.map(message => [message.id, message]))
    setHistoryMessages((current) => {
      const previous = new Set(current.map(message => message.id))
      return [
        ...current.map(message => incoming.get(message.id) ?? message),
        ...messages.filter(message => !previous.has(message.id)),
      ]
    })
    setGenerations(current => ({
      ...current,
      ...generations,
    }))
  }

  async function loadOlder(): Promise<void> {
    if (!restored || older === null || olderRequest.current)
      return
    const request = Symbol('older messages')
    const isCurrent = (): boolean => activeThread.current === threadId && olderRequest.current === request
    olderRequest.current = request
    setOlderStatus('loading')
    try {
      const response = await historyRequest('GET', threadId, undefined, { before: older })
      const { messages, generations, before } = await response.json() as ConversationHistory
      if (!isCurrent())
        return
      const shown = new Set(historyMessages.map(message => message.id))
      const prepended = messages.filter(message => !shown.has(message.id))
      const { children } = groupGenerationMessages(prepended)
      setFirstItemIndex(index => index - prepended.length + children.size)
      setHistoryMessages(current => [
        ...prepended,
        ...current,
      ])
      setGenerations(current => ({
        ...generations,
        ...current,
      }))
      setOlder(before ?? null)
      setOlderStatus('idle')
    }
    catch {
      if (isCurrent())
        setOlderStatus('error')
    }
    finally {
      if (olderRequest.current === request)
        olderRequest.current = undefined
    }
  }

  return {
    historyMessages,
    generations,
    older,
    olderStatus,
    firstItemIndex,
    loadOlder,
    resetOlder,
    installHistory,
  }
}
