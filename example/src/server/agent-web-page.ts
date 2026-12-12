import type { ToolCall, ToolResultMessage } from '@earendil-works/pi-ai'
import { z } from 'zod'
import { toolResult } from './agent-web-search'
import { readWebPage } from './web-page-reader.ts'

export const webPageTool = {
  name: 'read_web_page',
  description: 'Read a public webpage explicitly linked by the user in the current message.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', maxLength: 2048 },
    },
    required: ['url'],
    additionalProperties: false,
  },
}

export interface WebPageProgress { status: 'started' | 'finished' }

export interface AgentWebPage {
  available: () => boolean
  hasContent: () => boolean
  execute: (call: ToolCall) => Promise<ToolResultMessage>
  appendix: () => string
}

export const maxWebPageReads = 2
const inputSchema = z.object({
  url: z.string().trim().max(2048),
}).strict()

function normalizedUrl(value: string): string | undefined {
  const url = URL.parse(value)
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password)
    return url.href
}

function suppliedUrls(message: string): Set<string> {
  const urls = new Set<string>()
  for (const match of message.matchAll(/https?:\/\/[^\s<>"`，。！？；、）】]+/giu)) {
    const candidate = match[0].replace(/[.,;!\]}]+$/, '')
    const opens = candidate.match(/\(/g)?.length ?? 0
    const closes = candidate.match(/\)/g)?.length ?? 0
    const suffix = candidate.match(/\)+$/)?.[0].length ?? 0
    const extra = Math.min(suffix, Math.max(0, closes - opens))
    const url = normalizedUrl(candidate.slice(0, candidate.length - extra))
    if (url)
      urls.add(url)
  }
  return urls
}

export function createAgentWebPage(
  userMessage: string,
  signal: AbortSignal,
  onProgress: (progress: WebPageProgress) => void,
): AgentWebPage {
  const urls = suppliedUrls(userMessage)
  const attempted = new Set<string>()
  const sources = new Map<string, boolean>()
  let failed = 0

  async function execute(call: ToolCall): Promise<ToolResultMessage> {
    const input = inputSchema.safeParse(call.arguments)
    const url = input.success && normalizedUrl(input.data.url)
    if (!url || !urls.has(url))
      return toolResult(call, '只能读取当前用户消息中明确提供的公开网页链接。', true)
    if (attempted.has(url))
      return toolResult(call, '此链接已经尝试读取，请使用已有结果。', true)
    if (attempted.size >= maxWebPageReads)
      return toolResult(call, '本轮已达到网页读取数量上限。', true)

    attempted.add(url)
    onProgress({ status: 'started' })
    try {
      const page = await readWebPage(url, signal)
      signal.throwIfAborted()
      if (!page.content.trim())
        throw new Error('Empty page')
      sources.set(url, page.complete)
      return toolResult(call, JSON.stringify(page))
    }
    catch {
      signal.throwIfAborted()
      failed++
      return toolResult(call, '无法读取此网页正文。请说明读取失败，勿根据标题或其他来源推测原文。', true)
    }
    finally {
      onProgress({ status: 'finished' })
    }
  }

  function appendix(): string {
    const links = Array.from(sources, ([url, complete], index) => `${index + 1}. [原文](<${url}>)${complete ? '' : '（仅提取到部分正文）'}`)
    if (failed)
      links.push('有链接未能读取正文。')
    return links.length
      ? `\n\n**网页读取**\n\n${links.join('\n')}`
      : ''
  }

  return {
    available: () => attempted.size < Math.min(urls.size, maxWebPageReads),
    hasContent: () => sources.size > 0,
    execute,
    appendix,
  }
}
