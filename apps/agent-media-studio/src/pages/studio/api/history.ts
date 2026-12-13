import type { ChatMessage, ChatThreadPage, SessionMode } from '@/shared/api'

export class HistoryError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function historyRequest(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', threadId?: string, input?: ChatMessage | { mode: SessionMode } | { title: string }, page?: { before?: number }): Promise<Response> {
  const url = threadId
    ? `/api/history?sessionId=${encodeURIComponent(threadId)}`
    : '/api/history'
  const response = await fetch(page
    ? `${url}&page=1${page.before === undefined
      ? ''
      : `&before=${page.before}`}`
    : url, {
    method,
    headers: input
      ? { 'Content-Type': 'application/json' }
      : undefined,
    body: input
      ? JSON.stringify(input)
      : undefined,
  })
  if (!response.ok) {
    const failure = await response.json().catch(() => null)
    throw new HistoryError(response.status, failure?.error || (method === 'PUT'
      ? '切换创作模式失败，请重试。'
      : '无法访问本地对话记录'))
  }
  return response
}

export async function requestThreadPage(cursor: string | undefined, signal: AbortSignal): Promise<ChatThreadPage> {
  const query = cursor === undefined
    ? ''
    : `?cursor=${encodeURIComponent(cursor)}`
  const response = await fetch(`/api/history${query}`, { signal })
  if (!response.ok)
    throw new Error('无法读取最近对话。')
  return response.json() as Promise<ChatThreadPage>
}
