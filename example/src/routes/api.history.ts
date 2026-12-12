import type { ConversationHistory, DocumentPosition } from '@/shared/api'
import { createFileRoute } from '@tanstack/react-router'
import { summarizeTitle } from '@/server/agent'
import { resolveDocumentAttachments } from '@/server/documents'
import { withIdleGenerationThread } from '@/server/generation-queue'
import { claimSessionMode, deleteThread, isDeletedThread, isGenerationMode, parseThreadCursor, readGenerations, readHistory, readHistoryPage, readSessionMode, readThreadPage, readThreadTitle, readTitlePrompt, renameThread, saveAutomaticTitle, saveMessage, switchSessionMode } from '@/server/history'
import { removeThreadMedia, resolveReferences } from '@/server/media'
import { validReferencePositions } from '@/shared/api'

async function messageReferences(threadId: string, message: {
  role: string
  content: string
  references?: unknown
  referencePositions?: unknown
}): Promise<string[] | undefined> {
  if (message.references === undefined && message.referencePositions === undefined)
    return undefined
  if (message.role !== 'user')
    throw new Error('Only user messages accept attachments')
  const files = await resolveReferences(threadId, message.references, true)
  const references = files.map(file => file.filename)
  if (!references.length || !validReferencePositions(message.content, references, message.referencePositions))
    throw new Error('Invalid image positions')
  return references
}

function validDocumentPositions(input: unknown, contentLength: number, documentCount: number): input is DocumentPosition[] {
  if (!Array.isArray(input) || !documentCount)
    return false
  let previousOffset = 0
  const seen = new Set<number>()
  for (const position of input) {
    const { offset, documentIndex } = position ?? {}
    if (!Number.isInteger(offset) || offset < previousOffset || offset > contentLength
      || !Number.isInteger(documentIndex) || documentIndex < 0 || documentIndex >= documentCount) {
      return false
    }
    previousOffset = offset
    seen.add(documentIndex)
  }
  return seen.size === documentCount
}

export const Route = createFileRoute('/api/history')({
  server: {
    handlers: {
      GET: ({ request }) => {
        const params = new URL(request.url).searchParams
        const threadId = params.get('sessionId')
        if (threadId === null) {
          const token = params.get('cursor')
          const cursor = token === null
            ? undefined
            : parseThreadCursor(token)
          if (token !== null && !cursor)
            return Response.json({ error: '无效的会话列表游标。' }, { status: 400 })
          return Response.json(readThreadPage(cursor))
        }
        if (threadId && isDeletedThread(threadId))
          return Response.json({ error: '此对话已删除。' }, { status: 410 })
        if (params.has('page')) {
          const before = params.get('before')
          const cursor = before === null
            ? undefined
            : Number(before)
          if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 1))
            return Response.json({ error: '无效的历史记录游标。' }, { status: 400 })
          return Response.json({
            ...readHistoryPage(threadId, cursor),
            mode: readSessionMode(threadId),
            title: readThreadTitle(threadId),
          } satisfies ConversationHistory)
        }
        const messages = readHistory(threadId)
        const generations = readGenerations(threadId)
        return Response.json({
          messages,
          generations,
          mode: readSessionMode(threadId),
        } satisfies ConversationHistory)
      },
      POST: async ({ request }) => {
        const threadId = new URL(request.url).searchParams.get('sessionId')
        if (!threadId || !/^[a-z0-9-]{1,64}$/i.test(threadId))
          return new Response('Invalid thread', { status: 400 })
        const message = await request.json().catch(() => null)
        if (!message || typeof message.id !== 'string' || message.id.length > 100
          || !['user', 'assistant'].includes(message.role)
          || typeof message.content !== 'string' || !message.content.trim() || message.content.length > 100_000) {
          return new Response('Invalid message', { status: 400 })
        }
        let references: string[] | undefined
        try {
          references = await messageReferences(threadId, message)
        }
        catch {
          return Response.json({ error: '无法读取此会话中的参考图，或引用位置无效。' }, { status: 400 })
        }
        const documentAttachments = message.role === 'user'
          ? resolveDocumentAttachments(threadId, message.documents)
          : undefined
        if (message.documents !== undefined && !documentAttachments)
          return Response.json({ error: '无法读取此会话中的文档附件，或附件数量超过限制。' }, { status: 400 })
        const positions: unknown = message.documentPositions
        if (positions !== undefined && !validDocumentPositions(positions, message.content.length, documentAttachments?.length ?? 0))
          return Response.json({ error: '文档附件位置无效。' }, { status: 400 })
        const access = await withIdleGenerationThread(threadId, () => message.role === 'assistant'
          ? readSessionMode(threadId) === 'agent'
          : claimSessionMode(threadId, 'agent'))
        if (access.busy || !access.value) {
          return Response.json({ error: '此对话无法发送 Agent 消息。' }, { status: 409 })
        }
        if (!saveMessage(threadId, {
          id: message.id,
          role: message.role,
          content: message.content,
          ...(references && { references, referencePositions: message.referencePositions }),
          ...(documentAttachments && {
            documents: documentAttachments.map(({ id }) => id),
            documentAttachments,
            documentPositions: positions?.map(({ offset, documentIndex }) => ({ offset, documentIndex })),
          }),
        })) {
          return Response.json({ error: '无法保存此消息。' }, { status: 409 })
        }
        return new Response(null, { status: 204 })
      },
      PUT: async ({ request }) => {
        const threadId = new URL(request.url).searchParams.get('sessionId')
        const input = await request.json().catch(() => null)
        if (!threadId || !/^[a-z0-9-]{1,64}$/i.test(threadId) || !isGenerationMode(input?.mode))
          return Response.json({ error: '无效的生成模式。' }, { status: 400 })
        const result = await withIdleGenerationThread(threadId, () => switchSessionMode(threadId, input.mode))
        if (result.busy || !result.value)
          return Response.json({ error: '此对话无法切换生成模式。' }, { status: 409 })
        return new Response(null, { status: 204 })
      },
      PATCH: async ({ request }) => {
        const threadId = new URL(request.url).searchParams.get('sessionId')
        if (!threadId || !/^[a-z0-9-]{1,64}$/i.test(threadId))
          return new Response('Invalid thread', { status: 400 })
        const input = await request.json().catch(() => null)
        if (input && typeof input === 'object' && 'title' in input) {
          const title = typeof input.title === 'string'
            ? input.title.trim()
            : ''
          if (!title || Array.from(title).length > 20)
            return Response.json({ error: '对话名称须为 1 至 20 个字符。' }, { status: 400 })
          return renameThread(threadId, title)
            ? Response.json({ title })
            : Response.json({ error: '找不到此对话。' }, { status: 404 })
        }
        if (typeof input?.messageId !== 'string' || input.messageId.length > 100) {
          return new Response('Invalid title request', { status: 400 })
        }
        const prompt = readTitlePrompt(threadId, input.messageId)
        if (prompt) {
          const title = await summarizeTitle(prompt).catch(() => '')
          if (title && saveAutomaticTitle(threadId, title))
            return Response.json({ title })
        }
        return new Response(null, { status: 204 })
      },
      DELETE: async ({ request }) => {
        const threadId = new URL(request.url).searchParams.get('sessionId')
        if (!threadId || !/^[a-z0-9-]{1,64}$/i.test(threadId))
          return Response.json({ error: '无效的会话。' }, { status: 400 })
        const result = await withIdleGenerationThread(threadId, () => deleteThread(threadId))
        if (result.busy || result.value === 'busy')
          return Response.json({ error: '请等待当前任务结束后再删除对话。' }, { status: 409 })
        const files = result.value
        if (files === 'missing')
          return Response.json({ error: '找不到此对话。' }, { status: 404 })
        await removeThreadMedia(files)
        return new Response(null, { status: 204 })
      },
    },
  },
})
