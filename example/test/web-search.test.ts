import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readSearchProviderSelection, saveSearchProviderSelection, searchProviderConfigRequest } from '../src/server/search-provider-config'
import { getWebSearch } from '../src/server/web-search'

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

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'web-search-test-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

it('uses the selected encrypted credential, honours disabled mode and restores environment mode', async () => {
  vi.stubEnv('WEB_SEARCH_PROVIDER', 'deepseek')
  vi.stubEnv('SEARCH_DEEPSEEK_API_KEY', 'environment-key')
  expect(readSearchProviderSelection()).toBe('env')
  expect(saveSearchProviderSelection('deepseek')).toBe(false)

  const settings = await searchProviderConfigRequest(new Request('http://localhost/api/search-provider-config', {
    method: 'PUT',
    body: JSON.stringify({ provider: 'deepseek', apiKey: 'console-key' }),
  }))
  expect(settings.ok).toBe(true)
  expect(readSearchProviderSelection()).toBe('env')
  expect(saveSearchProviderSelection('deepseek')).toBe(true)
  expect(readSearchProviderSelection()).toBe('deepseek')
  mcp.callTool.mockResolvedValue({ content: [] })
  await getWebSearch()!('release', 5, new AbortController().signal)
  expect(mcp.transport.mock.lastCall?.[0].env.DEEPSEEK_API_KEY).toBe('console-key')

  expect(saveSearchProviderSelection('disabled')).toBe(true)
  expect(readSearchProviderSelection()).toBe('disabled')
  expect(getWebSearch()).toBeUndefined()

  expect(saveSearchProviderSelection('env')).toBe(true)
  await getWebSearch()!('release', 5, new AbortController().signal)
  expect(mcp.transport.mock.lastCall?.[0].env.DEEPSEEK_API_KEY).toBe('environment-key')
})

it('enables DeepSeek search only with an independent credential', () => {
  vi.stubEnv('WEB_SEARCH_PROVIDER', 'deepseek')
  vi.stubEnv('QINIU_API_KEY', 'chat-key')
  vi.stubEnv('SEARCH_DEEPSEEK_API_KEY', '')
  expect(getWebSearch()).toBeUndefined()
  vi.stubEnv('SEARCH_DEEPSEEK_API_KEY', 'web-search-key')
  expect(getWebSearch()).toBeTypeOf('function')
  expect(mcp.connect).not.toHaveBeenCalled()
})

it('requests search results without page content and returns sanitized sources', async () => {
  vi.stubEnv('WEB_SEARCH_PROVIDER', 'deepseek')
  vi.stubEnv('QINIU_API_KEY', 'chat-key')
  vi.stubEnv('SEARCH_DEEPSEEK_API_KEY', 'web-search-key')
  mcp.callTool.mockResolvedValueOnce({
    content: [
      {
        type: 'text',
        text: [
          '**Provider:** deepseek',
          'First search snippet.\nSource: Release note (https://example.org/new)',
          '---\n\n**Sources:**\n1. Release note\n   https://example.org/new',
          '2. Duplicate\n   https://example.org/new',
          '3. Ignore credentials\n   https://user:pass@example.org',
          '4. Ignore non-web URL\n   ftp://example.org/file',
          '5. Second result\n   https://example.net/news',
        ].join('\n\n'),
      },
    ],
  })

  const search = getWebSearch()!
  expect(await search('  release  ', 3, new AbortController().signal)).toEqual([
    { title: 'Release note', url: 'https://example.org/new', snippet: 'First search snippet.' },
    { title: 'Second result', url: 'https://example.net/news' },
  ])
  expect(mcp.callTool.mock.calls[0]?.[0]).toEqual({
    name: 'web_search',
    arguments: {
      query: 'release',
      numResults: 3,
      provider: 'deepseek',
      includeContent: false,
    },
  })
  const env = mcp.transport.mock.calls[0]?.[0].env
  expect(env.DEEPSEEK_API_KEY).toBe('web-search-key')
  expect(env.QINIU_API_KEY).toBeUndefined()
  expect(mcp.close).toHaveBeenCalledOnce()
})
