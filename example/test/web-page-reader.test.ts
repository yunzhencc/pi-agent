import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { readWebPage } from '../src/server/web-page-reader'

const mcp = vi.hoisted(() => ({
  connect: vi.fn(),
  callTool: vi.fn(),
  close: vi.fn(async () => {}),
  transport: vi.fn(),
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    connect = mcp.connect
    callTool = mcp.callTool
    close = mcp.close
  },
}))

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: class {
    constructor(options: unknown) {
      mcp.transport(options)
    }
  },
}))

const url = 'https://example.com/article'
const responseId = 'testpage123'
const next = (offset: number): string => `get_search_content({ responseId: "${responseId}", urlIndex: 0, offset: ${offset} })`

function textResult(...blocks: string[]): { content: { type: 'text', text: string }[] } {
  return {
    content: blocks.map(text => ({ type: 'text', text })),
  }
}

function first(content: string, total: number): ReturnType<typeof textResult> {
  const offset = content.length
  return textResult(`${content}\n\n---\nShowing ${offset} of ${total} chars, ${offset} of ${total} bytes, and 1 of 2 lines. Use ${next(offset)} for the next slice.`)
}

function continuation(content: string, offset: number, total: number): ReturnType<typeof textResult> {
  const end = offset + content.length
  const hint = end < total
    ? ` Use get_search_content({ responseId: "${responseId}", urlIndex: 0, offset: ${end}, limit: 8000 }) for the next slice.`
    : ''
  return textResult(`# 标题\n\n${content}\n\n---\nShowing chars ${offset}-${end} of ${total}.${hint}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  mcp.callTool.mockReset()
  mcp.connect.mockReset()
})

it('reads a public page with an isolated direct-reader config and no search credentials', async () => {
  const page = '# 标题\n\n正文'
  mcp.callTool.mockResolvedValue(textResult(page, `\n---\nFull content is stored as responseId "${responseId}". Use ${next(0)} to retrieve it.`))
  mcp.connect.mockImplementation(() => {
    const env = mcp.transport.mock.lastCall?.[0].env
    const config = JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR, 'web-search.json'), 'utf8'))
    expect(config.fetchRouting.providers).toEqual(['http'])
    expect(config.fetchContent.redirects).toBe('same-origin')
    expect(config.pdf.enabled).toBe(false)
    expect(env.DEEPSEEK_API_KEY).toBeUndefined()
  })
  expect(await readWebPage(url, new AbortController().signal)).toEqual({
    url,
    title: '标题',
    content: page,
    complete: true,
  })
  expect(mcp.callTool.mock.lastCall?.[0]).toEqual({
    name: 'fetch_content',
    arguments: { url, mode: 'readable', proxy: '' },
  })
  expect(existsSync(mcp.transport.mock.lastCall?.[0].env.PI_CODING_AGENT_DIR)).toBe(false)
  expect(mcp.close).toHaveBeenCalledOnce()
})

it('reads consecutive pages through the same MCP session and preserves exact text', async () => {
  mcp.callTool.mockResolvedValueOnce(first('begin', 14))
    .mockResolvedValueOnce(continuation('\nlast', 5, 14))
    .mockResolvedValueOnce(continuation(' end', 10, 14))
  expect(await readWebPage(url, new AbortController().signal)).toEqual({
    url,
    title: '标题',
    content: 'begin\nlast end',
    complete: true,
  })
  expect(mcp.connect).toHaveBeenCalledOnce()
  expect(mcp.callTool.mock.calls.slice(1).map(([input]) => input.arguments.offset)).toEqual([5, 10])
})

it('marks a broken continuation as partial', async () => {
  mcp.callTool.mockResolvedValueOnce(first('partial', 150))
    .mockResolvedValueOnce({
      isError: true,
      ...textResult('Cache unavailable'),
    })
  expect(await readWebPage(url, new AbortController().signal)).toMatchObject({ content: 'partial', complete: false })
})

it('stops at the text budget and marks a long page as partial', async () => {
  const chunk = 'x'.repeat(8000)
  const total = 31_000
  mcp.callTool.mockResolvedValueOnce(first(chunk, total))
    .mockResolvedValueOnce(continuation(chunk, 8000, total))
    .mockResolvedValueOnce(continuation(chunk, 16_000, total))
    .mockResolvedValueOnce(continuation(chunk.slice(0, 6000), 24_000, total))
  const page = await readWebPage(url, new AbortController().signal)
  expect(page.content).toHaveLength(30_000)
  expect(page.complete).toBe(false)
  expect(mcp.callTool.mock.lastCall?.[0].arguments.limit).toBe(6000)
})

it('refuses local, credentialed and non-web targets without starting MCP', async () => {
  for (const target of [
    'file:///etc/hosts',
    'http://localhost/a',
    'http://127.0.0.1/a',
    'http://[::1]/a',
    'https://user@example.com',
    'https://example.com:8443',
  ])
    await expect(readWebPage(target, new AbortController().signal)).rejects.toThrow('公开')
  expect(mcp.connect).not.toHaveBeenCalled()
})

it('reports unreadable pages and hides raw MCP errors', async () => {
  mcp.callTool.mockResolvedValue({
    isError: true,
    ...textResult('Error: private MCP path'),
  })
  await expect(readWebPage(url, new AbortController().signal)).rejects.toThrow('无法读取此网页的正文')
  expect(mcp.close).toHaveBeenCalledOnce()
})
