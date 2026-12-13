import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readSearchProviderCredentials, readSearchProviderSelection } from './search-provider-config'

export interface WebSearchSource {
  title: string
  url: string
  snippet?: string
}

type WebSearch = (query: string, limit: number, signal: AbortSignal) => Promise<WebSearchSource[]>

const provider = 'deepseek'
const timeoutMs = 40_000
const transportEnvKeys = [
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
]

function publicLink(value: string): URL | undefined {
  const url = URL.parse(value)
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
    return url
}

// The pinned MCP server sends its search results as text, with a final numbered Sources section.
function parseSources(text: string, limit: number): WebSearchSource[] {
  const marker = '\n**Sources:**\n'
  const index = text.lastIndexOf(marker)
  if (index === -1)
    return []

  const snippets = new Map<string, string>()
  const body = text.slice(0, index).replace(/^\*\*Provider:\*\*[^\n]*\n\n/, '').trim()
  for (const chunk of body.split('\n\n')) {
    const match = chunk.match(/^(?:(.*?)\n)?Source: .+? \((https?:\/\/\S+)\)$/s)
    const snippet = match?.[1]?.trim()
    if (snippet)
      snippets.set(match![2]!, snippet.slice(0, 800).toWellFormed())
  }

  const sources = new Map<string, WebSearchSource>()
  const lines = text.slice(index + marker.length)
  for (const match of lines.matchAll(/^\d+\. ([^\n]+)\n[ \t]+(https?:\/\/\S+)[ \t]*$/gm)) {
    const rawUrl = match[2]!
    const url = publicLink(rawUrl)
    if (!url || sources.has(url.href))
      continue
    const title = match[1]!.trim().slice(0, 300).toWellFormed() || url.hostname
    const snippet = snippets.get(rawUrl)
    sources.set(url.href, {
      title,
      url: url.href,
      ...(snippet && { snippet }),
    })
    if (sources.size >= limit)
      break
  }
  return [
    ...sources.values(),
  ]
}

function resolveSearchKey(): string | undefined {
  try {
    const selection = readSearchProviderSelection()
    if (selection === 'disabled')
      return
    if (selection === provider)
      return readSearchProviderCredentials(provider)?.apiKey
    if (selection === 'env' && process.env.WEB_SEARCH_PROVIDER?.trim().toLowerCase() === provider)
      return process.env.SEARCH_DEEPSEEK_API_KEY?.trim()
  }
  catch {
    // Keep ordinary chat available when saved search configuration cannot be read.

  }
}

export function getWebSearch(): WebSearch | undefined {
  const apiKey = resolveSearchKey()
  if (!apiKey)
    return
  return async (query, limit, signal) => {
    const term = query.trim()
    if (!term || [...term].length > 128 || !Number.isInteger(limit) || limit < 1 || limit > 10)
      throw new Error('网页搜索参数无效。')
    signal.throwIfAborted()
    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(timeoutMs),
    ])
    // Isolate each invocation from local Pi settings, including provider credentials.
    const directory = await mkdtemp(join(tmpdir(), 'pi-adapters-search-'))
    const client = new Client({ name: 'pi-ai-adapters-example', version: '1.0.0' })
    try {
      requestSignal.throwIfAborted()
      const env: Record<string, string> = {
        DEEPSEEK_API_KEY: apiKey,
        PI_CODING_AGENT_DIR: directory,
      }
      for (const name of transportEnvKeys) {
        if (process.env[name])
          env[name] = process.env[name]
      }
      const manifestUrl = import.meta.resolve('pi-web-access/package.json')
      const serverPath = fileURLToPath(new URL('dist/mcp-cli.js', manifestUrl))
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [serverPath],
        env,
        stderr: 'ignore',
      }), { signal: requestSignal })
      const result = await client.callTool({
        name: 'web_search',
        arguments: {
          query: term,
          numResults: limit,
          provider,
          includeContent: false,
        },
      }, undefined, { signal: requestSignal })
      if (result.isError || !Array.isArray(result.content))
        throw new Error('网页搜索服务未能返回结果。')
      return parseSources(result.content.flatMap(item => item.type === 'text'
        ? [item.text]
        : []).join('\n'), limit)
    }
    finally {
      await client.close().catch(() => {})
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    }
  }
}
