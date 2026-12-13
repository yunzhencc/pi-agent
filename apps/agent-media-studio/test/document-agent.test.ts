import type { AssistantMessage, TranscriptContext } from '@earendil-works/pi-ai'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventType } from '@ag-ui/core'
import { firstValueFrom, toArray } from 'rxjs'
import { it, vi } from 'vitest'
import { getAgentModels, summarizeTitle } from '../src/server/agent'
import { claimSessionMode, saveMessage, saveUploadedDocument } from '../src/server/history'
import { modelProviderConfigRequest } from '../src/server/model-provider-config'
import { modelSettingsRequest } from '../src/server/model-settings'
import { createQiniuAgent, getTextModelSettingsCatalog, qiniuChatModels } from '../src/server/qiniu-chat'

const { getWebSearch, readWebPage, streamSimple } = vi.hoisted(() => ({
  getWebSearch: vi.fn(),
  readWebPage: vi.fn(),
  streamSimple: vi.fn(),
}))
vi.mock('../src/server/web-search', () => ({ getWebSearch }))
vi.mock('../src/server/web-page-reader', () => ({ readWebPage }))
vi.mock('@earendil-works/pi-ai/api/openai-completions', async importOriginal => ({
  ...await importOriginal<typeof import('@earendil-works/pi-ai/api/openai-completions')>(),
  fetchDeferred: undefined,
  cancelDeferred: undefined,
  streamSimple,
}))

it('inlines short documents, reads long ones in chunks and denies foreign or unattached documents', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'document-agent-'))
  vi.stubEnv('CHAT_DB_PATH', join(dir, 'chat.sqlite'))
  try {
    const model = qiniuChatModels.find(item => item.api === 'openai-completions')!
    const short = { id: 'short', name: 'short.docx', text: '短文档正文' }
    const long = { id: 'long', name: 'long.pdf', text: `${'字'.repeat(5999)}🌊尾段` }
    assert.ok(saveUploadedDocument('thread', short))
    assert.ok(saveUploadedDocument('thread', long))
    assert.ok(saveUploadedDocument('thread', { ...short, id: 'unattached', text: '会话内未提交的正文' }))
    assert.ok(saveUploadedDocument('other', { ...short, id: 'foreign', text: '其他会话的正文' }))
    assert.ok(claimSessionMode('thread', 'agent'))
    assert.ok(saveMessage('thread', {
      id: 'message',
      role: 'user',
      content: '请阅读附件',
      documents: [short.id, long.id],
    }))

    function reply(content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason'] = 'stop'): AssistantMessage {
      return {
        role: 'assistant',
        content,
        api: model.api,
        model: model.id,
        provider: model.provider,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            total: 0,
          },
        },
        stopReason,
        timestamp: Date.now(),
      }
    }

    const call = (id: string, attachmentId: string, offset: number) => ({
      type: 'toolCall' as const,
      id,
      name: 'read_document',
      arguments: { attachmentId, offset },
    })
    streamSimple.mockImplementationOnce(async function* (_model, context: TranscriptContext) {
      assert.match(JSON.stringify(context), /短文档正文/)
      assert.doesNotMatch(JSON.stringify(context), /尾段/)
      assert.match(JSON.stringify(context), /read_document/)
      yield {
        type: 'done',
        message: reply([
          call('part-one', long.id, 0),
          call('denied', 'foreign', 0),
          call('unattached', 'unattached', 0),
        ], 'toolUse'),
      }
    }).mockImplementationOnce(async function* (_model, context: TranscriptContext) {
      const results = context.messages.filter(message => message.role === 'toolResult')
      assert.equal(results.length, 3)
      assert.equal(results[1]?.isError, true)
      assert.equal(results[2]?.isError, true)
      const chunk = results[0]?.content[0]
      assert.equal(chunk?.type, 'text')
      const { nextOffset, text } = JSON.parse(chunk.text)
      assert.equal(nextOffset, 5999)
      assert.equal(text, '字'.repeat(5999))
      yield {
        type: 'done',
        message: reply([
          call('part-two', long.id, nextOffset),
        ], 'toolUse'),
      }
    }).mockImplementationOnce(async function* (_model, context: TranscriptContext) {
      const result = context.messages.at(-1)
      assert.equal(result?.role, 'toolResult')
      const chunk = result.content[0]
      assert.equal(chunk?.type, 'text')
      assert.deepEqual(JSON.parse(chunk.text), {
        name: long.name,
        offset: 5999,
        text: '🌊尾段',
        nextOffset: null,
      })
      yield { type: 'text_delta', delta: '已阅读两份文档' }
      yield {
        type: 'done',
        message: reply([
          { type: 'text', text: '已阅读两份文档' },
        ]),
      }
    })

    const agent = createQiniuAgent('test-key', model.id)
    const events = await firstValueFrom(agent.run({
      threadId: 'thread',
      runId: 'run',
      state: {},
      messages: [],
      tools: [],
      context: [],
      forwardedProps: {},
    }).pipe(toArray()))
    assert.deepEqual(events.map(event => event.type), [
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ], JSON.stringify(events))
    assert.equal(streamSimple.mock.calls.length, 3)

    const text = getTextModelSettingsCatalog()
    const response = await modelSettingsRequest(new Request('http://localhost/api/model-settings', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'text',
        models: text.map(item => ({ ...item, enabled: item.modelId !== model.id })),
      }),
    }), { image: [], video: [], text })
    assert.equal(response.status, 200)
    const blocked = await firstValueFrom(agent.run({
      threadId: 'thread',
      runId: 'blocked',
      state: {},
      messages: [],
      tools: [],
      context: [],
      forwardedProps: { modelId: model.id },
    }).pipe(toArray()))
    assert.equal(blocked.at(-1)?.type, EventType.RUN_ERROR)
    assert.equal(streamSimple.mock.calls.length, 3)
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('uses the configured Agent default and can follow or override it for conversation titles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-agent-'))
  vi.stubEnv('CHAT_DB_PATH', join(dir, 'chat.sqlite'))
  try {
    const provider = 'qiniu'
    const text = getTextModelSettingsCatalog()
    const [defaultModel, titleModel] = qiniuChatModels.filter(model => model.api === 'openai-completions')
    assert.ok(defaultModel && titleModel)
    const put = (path: string, body: unknown) => new Request(`http://localhost/api/${path}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
    const baseUrl = 'https://qiniu.test/v1'
    const connection = await modelProviderConfigRequest(put('model-provider-config', {
      provider,
      displayName: '',
      apiKey: 'test-key',
      baseUrl,
    }))
    assert.equal(connection.status, 200)

    function configure(title: string | null): Promise<Response> {
      return modelSettingsRequest(put('model-settings', {
        kind: 'features',
        features: {
          agent: { provider, modelId: defaultModel.id },
          title: title && { provider, modelId: title },
        },
      }), { image: [], video: [], text })
    }

    streamSimple.mockImplementation(async function* (model) {
      assert.equal(model.baseUrl, baseUrl)
      yield {
        type: 'done',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: model.id },
          ],
          stopReason: 'stop',
        },
      }
    })
    assert.equal((await configure(null)).status, 200)
    assert.equal(getAgentModels()?.defaultId, defaultModel.id)
    assert.equal(await summarizeTitle('测试标题'), defaultModel.id)

    assert.equal((await configure(titleModel.id)).status, 200)
    assert.equal(getAgentModels()?.defaultId, defaultModel.id)
    assert.equal(await summarizeTitle('测试标题'), titleModel.id)
  }
  finally {
    streamSimple.mockReset()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([
  { works: true, appendix: /\[Example Source\]\(<https:\/\/example\.org\/report>\)/ },
  { works: false, appendix: /联网搜索失败，未能核实在线资料/ },
])('streams search progress and the verified source or failure notice ($works)', async ({ works, appendix }) => {
  const dir = mkdtempSync(join(tmpdir(), 'search-agent-'))
  vi.stubEnv('CHAT_DB_PATH', join(dir, 'chat.sqlite'))
  try {
    vi.resetModules()
    const { claimSessionMode, saveMessage } = await import('../src/server/history')
    const { createQiniuAgent, qiniuChatModels } = await import('../src/server/qiniu-chat')
    const model = qiniuChatModels.find(item => item.api === 'openai-completions')!
    assert.ok(claimSessionMode('thread', 'agent'))
    assert.ok(saveMessage('thread', { id: 'prompt', role: 'user', content: '请查一下最新资料' }))
    const search = vi.fn(async () => {
      if (!works)
        throw new Error('search provider details')
      return [
        { title: 'Example Source', url: 'https://example.org/report' },
      ]
    })
    getWebSearch.mockReturnValue(search)
    streamSimple.mockImplementationOnce(async function* (_model, context: TranscriptContext) {
      const system = context.messages[0]
      assert.equal(system?.role, 'system')
      assert.deepEqual(system.toolsAdded?.map(tool => tool.name), ['web_search'])
      yield {
        type: 'done',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [
            {
              type: 'toolCall',
              id: 'search',
              name: 'web_search',
              arguments: { query: '公开资料' },
            },
          ],
        },
      }
    }).mockImplementationOnce(async function* (_model, context: TranscriptContext) {
      const result = context.messages.at(-1)
      assert.equal(result?.role, 'toolResult')
      assert.equal(result.isError, !works)
      if (works)
        assert.match(JSON.stringify(result.content), /example\.org/)
      else
        assert.doesNotMatch(JSON.stringify(result.content), /provider details/)
      yield { type: 'text_delta', delta: '答复' }
      yield {
        type: 'done',
        message: { role: 'assistant', content: [], stopReason: 'stop' },
      }
    })

    const events = await firstValueFrom(createQiniuAgent('test-key', model.id).run({
      threadId: 'thread',
      runId: 'search-run',
      state: {},
      messages: [],
      tools: [],
      context: [],
      forwardedProps: {},
    }).pipe(toArray()))
    assert.equal(search.mock.calls.length, 1, JSON.stringify(events))
    assert.deepEqual(search.mock.calls[0]?.slice(0, 2), ['公开资料', 5])
    const progress = events.filter(event => event.type === EventType.CUSTOM)
    assert.deepEqual(progress.map(event => [event.name, event.value]), [
      [
        'web_search',
        { status: 'started', query: '公开资料' },
      ],
      [
        'web_search',
        { status: 'finished' },
      ],
    ])
    assert.match(events.filter(event => event.type === EventType.TEXT_MESSAGE_CONTENT).map(event => event.delta).join(''), appendix)
    assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED)
  }
  finally {
    getWebSearch.mockReset()
    streamSimple.mockReset()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['complete', 'partial', 'failed'] as const)('reads only the current user link and surfaces %s page reads without search credentials', async (outcome) => {
  const directory = mkdtempSync(join(tmpdir(), 'page-agent-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  try {
    vi.resetModules()
    const { claimSessionMode, saveMessage } = await import('../src/server/history')
    const { createQiniuAgent, qiniuChatModels } = await import('../src/server/qiniu-chat')
    const model = qiniuChatModels.find(item => item.api === 'openai-completions')!
    const url = 'https://example.org/article'
    const other = 'https://example.net/unrelated'
    assert.ok(claimSessionMode('thread', 'agent'))
    assert.ok(saveMessage('thread', { id: 'prior', role: 'assistant', content: other }))
    assert.ok(saveMessage('thread', { id: 'prompt', role: 'user', content: `请总结[这篇文章](${url})。` }))
    getWebSearch.mockReturnValue(undefined)
    if (outcome === 'failed')
      readWebPage.mockRejectedValue(new Error('private upstream details'))
    else
      readWebPage.mockResolvedValue({ url, content: '提取到的网页正文', complete: outcome === 'complete' })

    streamSimple.mockImplementationOnce(async function* (_model, context: TranscriptContext) {
      const system = context.messages[0]
      assert.equal(system?.role, 'system')
      assert.deepEqual(system.toolsAdded?.map(tool => tool.name), ['read_web_page'])
      yield {
        type: 'done',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [other, url].map((value, index) => ({
            type: 'toolCall',
            id: `read-${index}`,
            name: 'read_web_page',
            arguments: { url: value },
          })),
        },
      }
    }).mockImplementationOnce(async function* (_model, context: TranscriptContext) {
      const results = context.messages.filter(message => message.role === 'toolResult')
      assert.equal(results.length, 2)
      assert.equal(results[0]?.isError, true)
      assert.equal(results[1]?.isError, outcome === 'failed')
      if (outcome !== 'failed')
        assert.match(JSON.stringify(results[1]?.content), /提取到的网页正文/)
      assert.doesNotMatch(JSON.stringify(results[1]?.content), /private upstream/)
      yield { type: 'text_delta', delta: '答复' }
      yield {
        type: 'done',
        message: { role: 'assistant', content: [], stopReason: 'stop' },
      }
    })

    const events = await firstValueFrom(createQiniuAgent('test-key', model.id).run({
      threadId: 'thread',
      runId: 'page-run',
      state: {},
      messages: [],
      tools: [],
      context: [],
      forwardedProps: {},
    }).pipe(toArray()))
    assert.equal(readWebPage.mock.calls.length, 1, JSON.stringify(events))
    assert.equal(readWebPage.mock.calls[0]?.[0], url)
    assert.deepEqual(events.filter(event => event.type === EventType.CUSTOM).map(event => [event.name, event.value]), [
      [
        'read_web_page',
        { status: 'started' },
      ],
      [
        'read_web_page',
        { status: 'finished' },
      ],
    ])
    const answer = events.filter(event => event.type === EventType.TEXT_MESSAGE_CONTENT).map(event => event.delta).join('')
    if (outcome === 'failed') {
      assert.match(answer, /未能读取正文/)
      assert.doesNotMatch(answer, /example\.org/)
    }
    else {
      assert.match(answer, /\[原文\]\(<https:\/\/example\.org\/article>\)/)
      assert.equal(answer.includes('仅提取到部分正文'), outcome === 'partial')
    }
    assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED)
  }
  finally {
    getWebSearch.mockReset()
    readWebPage.mockReset()
    streamSimple.mockReset()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
