import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export interface WebPage {
  url: string
  title?: string
  content: string
  complete: boolean
}

const maxPageChars = 30_000
const sliceChars = 8_000
const maxSlices = 5
const timeoutMs = 40_000
const unreadable = '无法读取此网页的正文。页面可能需要登录、动态加载或限制访问。'

// MCP only returns text blocks in the pinned package. Recognize its exact
// continuation envelope, never execute tool names or arguments from the page.
const firstFooter = /\n\n---\nShowing (\d+) of (\d+) chars, \d+ of \d+ bytes, and \d+ of \d+ lines\. Use get_search_content\(\{ responseId: "([a-z0-9]{1,40})", urlIndex: 0, offset: (\d+) \}\) for the next slice\.$/
const completeFooter = /^\n---\nFull content is stored as responseId "([a-z0-9]{1,40})"\. Use get_search_content\(\{ responseId: "\1", urlIndex: 0, offset: 0 \}\) to retrieve it\.$/
const nextFooter = /\n\n---\nShowing chars (\d+)-(\d+) of (\d+)\.(?: Use get_search_content\(\{ responseId: "([a-z0-9]{1,40})", urlIndex: 0, offset: (\d+), limit: \d+ \}\) for the next slice\.)?$/

function publicUrl(value: string): string {
  if (value.length > 2048)
    throw new Error('网页链接过长。')
  const url = URL.parse(value)
  const hostname = url?.hostname.replace(/\.$/, '').toLowerCase() ?? ''
  // Leave DNS and redirect checks to the direct fetch provider as well; reject
  // literal IPs, local names, credentials and non-standard ports before spawn.
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port
    || !hostname.includes('.') || isIP(hostname) || /\.(?:local|localhost|internal|onion)$/.test(hostname)) {
    throw new Error('只能读取公开的 HTTP(S) 网页链接。')
  }
  return url.href
}

interface PageSlice {
  content: string
  total: number
  responseId?: string
  title?: string
}

function safeCount(value: string | undefined): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0)
    throw new Error(unreadable)
  return number
}

type ToolResult = Awaited<ReturnType<Client['callTool']>>

function textBlocks(result: ToolResult): string[] {
  if (result.isError || !Array.isArray(result.content) || !result.content.length || result.content.some(block => block.type !== 'text'))
    throw new Error(unreadable)
  return result.content.map(block => block.type === 'text'
    ? block.text
    : '')
}

function firstSlice(result: ToolResult): PageSlice {
  const [text, metadata, ...extra] = textBlocks(result)
  if (!text?.trim() || extra.length)
    throw new Error(unreadable)
  if (metadata !== undefined) {
    if (!completeFooter.test(metadata) || text.length > sliceChars)
      throw new Error(unreadable)
    return { content: text, total: text.length }
  }

  const footer = firstFooter.exec(text)
  if (!footer)
    throw new Error(unreadable)
  const offset = safeCount(footer[1])
  const total = safeCount(footer[2])
  if (footer.index !== offset || offset > sliceChars || offset >= total || safeCount(footer[4]) !== offset)
    throw new Error(unreadable)
  return {
    content: text.slice(0, offset),
    total,
    responseId: footer[3],
  }
}

function subsequentSlice(result: ToolResult, previous: PageSlice, offset: number): PageSlice {
  const [text, ...extra] = textBlocks(result)
  const footer = text && nextFooter.exec(text)
  if (!footer || extra.length || safeCount(footer[1]) !== offset || safeCount(footer[3]) !== previous.total)
    throw new Error(unreadable)

  const end = safeCount(footer[2])
  const hasMore = end < previous.total
  if (end <= offset || end > previous.total || end > Math.min(offset + sliceChars, maxPageChars)
    || (hasMore
      ? footer[4] !== previous.responseId || safeCount(footer[5]) !== end
      : footer[4] !== undefined)) {
    throw new Error(unreadable)
  }

  const start = footer.index - (end - offset)
  const title = /^# ([\s\S]+)\n\n$/.exec(text.slice(0, start))?.[1]
  if (start <= 0 || !title)
    throw new Error(unreadable)
  return {
    ...previous,
    title: title.trim().slice(0, 200).toWellFormed(),
    content: previous.content + text.slice(start, footer.index),
  }
}

async function readSlices(client: Client, url: string, signal: AbortSignal): Promise<PageSlice> {
  let page = firstSlice(await client.callTool({
    name: 'fetch_content',
    arguments: {
      url,
      mode: 'readable',
      proxy: '',
    },
  }, undefined, { signal }))
  for (let index = 1; index < maxSlices && page.responseId && page.content.length < Math.min(page.total, maxPageChars); index++) {
    const offset = page.content.length
    try {
      page = subsequentSlice(await client.callTool({
        name: 'get_search_content',
        arguments: {
          responseId: page.responseId,
          urlIndex: 0,
          offset,
          limit: Math.min(maxPageChars - offset, sliceChars),
        },
      }, undefined, { signal }), page, offset)
    }
    catch {
      break
    }
  }
  return page
}

export async function readWebPage(value: string, signal: AbortSignal): Promise<WebPage> {
  const url = publicUrl(value)
  signal.throwIfAborted()
  const requestSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(timeoutMs),
  ])
  const directory = await mkdtemp(join(tmpdir(), 'pi-adapters-page-'))
  const client = new Client({ name: 'pi-ai-adapters-page-reader', version: '1.0.0' })
  try {
    await writeFile(join(directory, 'web-search.json'), JSON.stringify({
      maxInlineContentChars: sliceChars,
      fetch: {
        allowedModes: ['readable'],
      },
      fetchRouting: {
        providers: ['http'],
      },
      fetchContent: { redirects: 'same-origin' },
      githubClone: { enabled: false },
      githubPrIssue: { enabled: false },
      youtube: { enabled: false },
      image: { enabled: false },
      pdf: { enabled: false },
    }), { mode: 0o600 })
    requestSignal.throwIfAborted()
    const manifestUrl = import.meta.resolve('pi-web-access/package.json')
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [
        fileURLToPath(new URL('dist/mcp-cli.js', manifestUrl)),
      ],
      env: { PI_CODING_AGENT_DIR: directory, PI_WEB_ACCESS_CACHE_ROOT: directory },
      stderr: 'ignore',
    }), { signal: requestSignal })
    const page = await readSlices(client, url, requestSignal)
    signal.throwIfAborted()
    const title = page.title ?? /^#\s+([^\n]+)/.exec(page.content)?.[1]?.trim().slice(0, 200).toWellFormed()
    return {
      url,
      ...(title && { title }),
      content: page.content,
      complete: page.content.length === page.total,
    }
  }
  catch {
    signal.throwIfAborted()
    throw new Error(unreadable)
  }
  finally {
    await client.close().catch(() => {})
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}
