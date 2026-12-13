import type { Dispatch, SetStateAction } from 'react'
import type { ChatThread } from '@/shared/api'
import { useCallback, useEffect, useRef, useState } from 'react'
import { requestThreadPage } from '../api/history'

export function useThreadList(): {
  threads: ChatThread[]
  setThreads: Dispatch<SetStateAction<ChatThread[]>>
  pageStatus: 'idle' | 'loading' | 'error' | 'done'
  nextCursor: string | null | undefined
  loadMore: () => void
  removeThread: (id: string) => void
} {
  const [threads, setThreads] = useState<ChatThread[]>([])
  const [pageStatus, setPageStatus] = useState<'idle' | 'loading' | 'error' | 'done'>('loading')
  const [nextCursor, setNextCursor] = useState<string | null>()
  const cursor = useRef<string | null | undefined>(undefined)
  const pending = useRef<AbortController | undefined>(undefined)
  const removed = useRef(new Set<string>())

  const loadMore = useCallback((): void => {
    if (pending.current || cursor.current === null)
      return
    const request = new AbortController()
    pending.current = request
    setPageStatus('loading')
    void requestThreadPage(cursor.current, request.signal)
      .then(({ sessions, nextCursor, hasMore }) => {
        if (request.signal.aborted)
          return
        if (hasMore && (!nextCursor || nextCursor === cursor.current))
          throw new Error('无效的会话列表游标。')
        cursor.current = nextCursor
        setNextCursor(nextCursor)
        setThreads((items) => {
          const known = new Set(items.map(item => item.id))
          return [
            ...items,
            ...sessions.filter(thread => !known.has(thread.id) && !removed.current.has(thread.id)),
          ]
        })
        setPageStatus(hasMore ? 'idle' : 'done')
      })
      .catch(() => {
        if (!request.signal.aborted)
          setPageStatus('error')
      })
      .finally(() => {
        if (pending.current === request)
          pending.current = undefined
      })
  }, [])

  useEffect(() => {
    loadMore()
    return () => {
      pending.current?.abort()
      pending.current = undefined
    }
  }, [loadMore])

  function removeThread(id: string): void {
    removed.current.add(id)
    setThreads(items => items.filter(item => item.id !== id))
  }

  return {
    threads,
    setThreads,
    pageStatus,
    nextCursor,
    loadMore,
    removeThread,
  }
}
