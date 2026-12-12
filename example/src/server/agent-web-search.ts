import type { ToolCall, ToolResultMessage } from '@earendil-works/pi-ai'
import type { getWebSearch, WebSearchSource } from './web-search'
import { z } from 'zod'

export const webSearchTool = {
  name: 'web_search',
  description: 'Search the public web for current information and source links.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 128 },
      limit: { type: 'integer', minimum: 1, maximum: 10 },
    },
    required: ['query'],
    additionalProperties: false,
  },
}

const searchInput = z.object({
  query: z.string().trim().min(1).max(128),
  limit: z.number().int().min(1).max(10).default(5),
}).strict()

export const maxWebSearches = 3
const maxSources = 15

export interface AgentWebSearch {
  available: () => boolean
  execute: (call: ToolCall) => Promise<ToolResultMessage>
  appendix: () => string
}

export type WebSearchProgress = { status: 'started', query: string } | { status: 'finished' }

export function toolResult(call: ToolCall, text: string, isError = false): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId: call.id,
    toolName: call.name,
    content: [
      { type: 'text', text },
    ],
    isError,
    timestamp: Date.now(),
  }
}

export function createAgentWebSearch(
  search: NonNullable<ReturnType<typeof getWebSearch>>,
  signal: AbortSignal,
  onProgress: (progress: WebSearchProgress) => void,
): AgentWebSearch {
  const sources = new Map<string, WebSearchSource & { source: number }>()
  let searches = 0
  let issue = ''

  async function execute(call: ToolCall): Promise<ToolResultMessage> {
    const input = searchInput.safeParse(call.arguments)
    if (!input.success)
      return toolResult(call, '请输入 1 至 128 字符的搜索词，结果数量须为 1 至 10。', true)
    if (searches >= maxWebSearches || sources.size >= maxSources)
      return toolResult(call, '本轮搜索已达上限。请使用现有结果。', true)

    searches++
    onProgress({ status: 'started', query: input.data.query })
    try {
      const results = await search(input.data.query, input.data.limit, signal)
      signal.throwIfAborted()
      const found = []
      for (const result of results) {
        const existing = sources.get(result.url)
        if (existing) {
          found.push(existing)
        }
        else if (sources.size < maxSources) {
          const source = { ...result, source: sources.size + 1 }
          sources.set(result.url, source)
          found.push(source)
        }
      }
      if (!found.length)
        issue = '本次联网搜索没有返回可引用的来源。'
      return toolResult(call, JSON.stringify({ results: found }))
    }
    catch {
      signal.throwIfAborted()
      issue = '本次联网搜索失败，未能核实在线资料。'
      return toolResult(call, issue, true)
    }
    finally {
      onProgress({ status: 'finished' })
    }
  }

  function appendix(): string {
    if (sources.size === 0) {
      return issue
        ? `\n\n> ${issue}`
        : ''
    }
    const items = Array.from(sources.values(), ({ source, title, url }) => {
      const label = title.replace(/[\r\n]+/g, ' ').replace(/[\\[\]<>]/g, '\\$&')
      return `${source}. [${label}](<${url}>)`
    })
    return `\n\n**来源**\n\n${items.join('\n')}`
  }

  return {
    available: () => searches < maxWebSearches && sources.size < maxSources,
    execute,
    appendix,
  }
}
