import type { ImageSettings } from '../src/shared/model'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, vi } from 'vitest'
import { readGenerations, readHistory } from '../src/server/history'
import { generateMedia, serveMedia } from '../src/server/media'
import { modelProviderConfigRequest } from '../src/server/model-provider-config'
import { modelSettingsRequest } from '../src/server/model-settings'
import { imageCapabilities, normalizeImageSettings } from '../src/shared/model'

const { createSeedreamClient, generateImages, generateSeedream } = vi.hoisted(() => ({
  createSeedreamClient: vi.fn(),
  generateImages: vi.fn(),
  generateSeedream: vi.fn(),
}))
vi.mock(import('@yunzhen/pi-ai/qiniu'), async importOriginal => ({
  ...await importOriginal(),
  createQiniuImageClient: () => ({ generateImages }),
}))

vi.mock(import('@yunzhen/pi-ai/volcengine'), async importOriginal => ({
  ...await importOriginal(),
  createVolcengineImageClient: createSeedreamClient.mockReturnValue({ generateImages: generateSeedream }),
}))

it('keeps supported settings and falls back on incompatible model switches', () => {
  const banana = imageCapabilities('google/nano-banana-2.1')
  const lite = imageCapabilities('google/nano-banana-2-lite')
  const selected = normalizeImageSettings(banana, { size: '2K', aspectRatio: '16:9', count: 4 })
  const narrowed = normalizeImageSettings(lite, selected)
  assert.deepEqual(narrowed, { size: '1K', aspectRatio: '16:9', count: 4 })
  assert.deepEqual(normalizeImageSettings(banana, narrowed), narrowed)
  assert.equal(normalizeImageSettings(lite, { aspectRatio: '1:8' }).aspectRatio, 'auto')
})

it('lists the eight Seedream 5.5 presets and allows replaying previously saved ratios', () => {
  const model = 'bytedance/doubao-seedream-5.5'
  const capabilities = imageCapabilities(model)
  assert.deepEqual(capabilities.aspectRatio.values, [
    '1:1',
    '9:16',
    '16:9',
    '3:4',
    '4:3',
    '3:2',
    '2:3',
    '21:9',
  ])
  assert.equal(normalizeImageSettings(capabilities).aspectRatio, '16:9')
  const replay = imageCapabilities(model, { acceptLegacyRatios: true })
  for (const aspectRatio of ['auto', '4:5', '5:4'])
    assert.equal(normalizeImageSettings(replay, { aspectRatio }).aspectRatio, aspectRatio)
})

it('routes an explicitly selected Ark model using saved credentials and stops new requests when disabled', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chat-ark-images-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('ARK_API_KEY', '')
  vi.stubEnv('VOLCENGINE_API_KEY', '')
  vi.resetModules()
  const { generateMedia, getMediaModels, getModelSettingsCatalog } = await import('../src/server/media')
  const request = (body: object) => new Request('http://localhost/api/images?sessionId=ark', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  try {
    assert(!getMediaModels().image.models.some(item => item.provider === 'volcengine'))
    const catalog = getModelSettingsCatalog()
    const ark = catalog.image.find(item => item.provider === 'volcengine')
    assert(ark)
    const config = await modelProviderConfigRequest(new Request('http://localhost/api/model-provider-config', {
      method: 'PUT',
      body: JSON.stringify({
        provider: 'volcengine',
        baseUrl: 'https://ark.example.test/api/v3/',
        apiKey: 'saved-test-key',
        displayName: '',
      }),
    }))
    assert.equal(config.status, 200)
    assert(getMediaModels().image.models.some(item => item.provider === 'volcengine'))
    assert.equal((await generateMedia(request({ prompt: 'river', model: ark.modelId }))).status, 400)
    generateSeedream.mockResolvedValueOnce({
      stopReason: 'stop',
      output: [
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVyQAAAAASUVORK5CYII=' },
      ],
    })
    const input = { prompt: 'river', model: ark.modelId, provider: ark.provider }
    const result = await generateMedia(request(input))
    assert.equal(result.status, 200)
    assert.deepEqual(createSeedreamClient.mock.lastCall?.[0], {
      target: 'ark',
      apiKey: 'saved-test-key',
      endpoint: 'https://ark.example.test/api/v3/images/generations',
    })
    assert.equal((await result.json()).generation.input.provider, 'volcengine')

    const save = await modelSettingsRequest(new Request('http://localhost/api/model-settings', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'image',
        models: catalog.image.map(item => ({ ...item, enabled: item !== ark })),
      }),
    }), { ...catalog, text: [] })
    assert.equal(save.status, 200)
    assert(!getMediaModels().image.models.some(item => item.provider === ark.provider && item.id === ark.modelId))
    assert.equal((await generateMedia(request(input))).status, 400)
  }
  finally {
    createSeedreamClient.mockClear()
    generateSeedream.mockClear()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('validates image settings, forwards dimensions and saves the successful images', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-images-'))
  vi.stubEnv('CHAT_DB_PATH', join(dir, 'chat.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'test-key')
  const request = (model?: string, settings?: Partial<ImageSettings>, references?: string[], sessionId = 'first'): Request => new Request(`http://localhost/api/images?sessionId=${sessionId}`, {
    method: 'POST',
    body: JSON.stringify({
      prompt: 'Draw a river',
      model,
      settings,
      references,
    }),
  })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVyQAAAAASUVORK5CYII='
  try {
    assert.equal((await generateMedia(request('kling-v2-6'))).status, 400)
    assert.equal((await generateMedia(request('google/nano-banana-2-lite', { size: '2K' }))).status, 400)
    assert.equal((await generateMedia(request('google/nano-banana-2-lite', { background: 'transparent' }))).status, 400)
    assert.equal((await generateMedia(request('bytedance/doubao-seedream-5.5', { background: 'invalid' as ImageSettings['background'] }))).status, 400)
    assert.equal(generateImages.mock.calls.length, 0)
    generateImages.mockResolvedValueOnce({ stopReason: 'error', output: [] })
    assert.equal((await generateMedia(request())).status, 502)
    assert.deepEqual(readHistory('first'), [])
    assert.equal(generateImages.mock.lastCall?.[0].model, 'google/nano-banana-2-lite')

    generateSeedream.mockResolvedValueOnce({
      stopReason: 'stop',
      output: [
        { type: 'image', mimeType: 'image/png', data: png },
      ],
    })
    generateSeedream.mockResolvedValueOnce({ stopReason: 'error', output: [] })
    generateSeedream.mockImplementationOnce(() => generateSeedream.mock.results[0].value)
    generateSeedream.mockResolvedValueOnce({ stopReason: 'error', output: [] })
    const response = await generateMedia(request('bytedance/doubao-seedream-5.5', {
      size: '1.5K',
      aspectRatio: '16:9',
      count: 4,
      background: 'transparent',
    }))
    assert.equal(generateSeedream.mock.calls.length, 4)
    for (const [payload] of generateSeedream.mock.calls) {
      assert.deepEqual(payload, {
        model: 'bytedance/doubao-seedream-5.5',
        prompt: 'Draw a river',
        size: '2048x1152',
        background: 'transparent',
      })
    }
    assert.equal(response.status, 200)
    const { user, assistant, additionalImages, generation, warning } = await response.json()
    assert.equal(user.content, 'Draw a river')
    assert.deepEqual(readHistory('first'), [user, assistant, ...additionalImages])
    assert.equal(additionalImages.length, 1)
    assert.equal(warning, '已生成 2/4 张图片，其余生成失败。')
    assert.deepEqual(readHistory('other'), [])
    assert.deepEqual(readGenerations('first'), {
      [user.id]: {
        modelName: 'Seedream 5.5',
        input: {
          mode: 'image',
          prompt: 'Draw a river',
          model: 'bytedance/doubao-seedream-5.5',
          settings: {
            size: '1.5K',
            aspectRatio: '16:9',
            count: 4,
            background: 'transparent',
          },
        },
      },
    })
    assert.deepEqual(generation, readGenerations('first')[user.id])
    assert.deepEqual(readGenerations('other'), {})
    const image = await serveMedia(new Request(`http://localhost/api/images?sessionId=first&file=${assistant.image}`))
    assert.equal(image.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), png)
    assert.equal((await serveMedia(new Request('http://localhost/api/images?file=..%2Fchat.sqlite'))).status, 404)

    assert.equal((await generateMedia(request(undefined, undefined, [assistant.image], 'other'))).status, 400)
    assert.equal(generateImages.mock.calls.length, 1)
    generateImages.mockResolvedValueOnce({
      stopReason: 'stop',
      output: [
        { type: 'image', mimeType: 'image/png', data: png },
      ],
    })
    const referenced = await generateMedia(request(undefined, undefined, [assistant.image]))
    assert.equal(referenced.status, 200)
    assert.deepEqual(generateImages.mock.lastCall?.[0].references, [
      { data: png, mimeType: 'image/png' },
    ])
    const { user: referencedUser } = await referenced.json()
    assert.deepEqual(readGenerations('first')[referencedUser.id].input.references, [assistant.image])
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('submits a Kling series once and replays all images from the saved settings', async () => {
  const model = 'kling/kling-image-4.0'
  const capabilities = imageCapabilities(model)
  const settings = normalizeImageSettings(capabilities, { generationMode: 'series', count: 1 })
  assert.deepEqual(settings, {
    size: '2K',
    aspectRatio: 'auto',
    generationMode: 'series',
    count: 2,
  })
  assert.equal(normalizeImageSettings(imageCapabilities('google/nano-banana-2.1'), settings).generationMode, undefined)

  const dir = mkdtempSync(join(tmpdir(), 'chat-kling-series-'))
  vi.stubEnv('CHAT_DB_PATH', join(dir, 'chat.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'test-key')
  vi.resetModules()
  const { readGenerations, readHistory } = await import('../src/server/history')
  const { generateMedia, serveMedia } = await import('../src/server/media')
  generateImages.mockClear()
  const request = (sessionId: string, settings: ImageSettings) => new Request(`http://localhost/api/images?sessionId=${sessionId}`, {
    method: 'POST',
    body: JSON.stringify({ prompt: 'Draw a river in two seasons', model, settings }),
  })
  const output = [
    { type: 'image', mimeType: 'image/png', data: 'AQ==' },
    { type: 'image', mimeType: 'image/png', data: 'Ag==' },
  ]
  try {
    assert.equal((await generateMedia(request('series', { ...settings, count: 1 }))).status, 400)
    assert.equal(generateImages.mock.calls.length, 0)
    generateImages.mockResolvedValueOnce({ stopReason: 'stop', output })
    const response = await generateMedia(request('series', settings))
    assert.equal(response.status, 200)
    assert.equal(generateImages.mock.calls.length, 1)
    assert.deepEqual(generateImages.mock.lastCall?.[0].kling, { mode: 'series', count: 2 })

    const { user, assistant, additionalImages, warning } = await response.json() as {
      user: { id: string }
      assistant: { image: string }
      additionalImages: { image: string }[]
      warning?: string
    }
    assert.equal(warning, undefined)
    assert.equal(additionalImages.length, 1)
    assert.deepEqual(readHistory('series'), [user, assistant, ...additionalImages])
    for (const [index, { image }] of [assistant, ...additionalImages].entries()) {
      const media = await serveMedia(new Request(`http://localhost/api/images?sessionId=series&file=${image}`))
      assert.equal(Buffer.from(await media.arrayBuffer()).toString('base64'), output[index].data)
    }
    const saved = readGenerations('series')[user.id].input
    assert.equal(saved.mode, 'image')
    assert.deepEqual(saved.settings, settings)
    generateImages.mockResolvedValueOnce({ stopReason: 'stop', output })
    assert.equal((await generateMedia(request('replay', saved.settings))).status, 200)
    assert.equal(generateImages.mock.calls.length, 2)
    assert.deepEqual(generateImages.mock.lastCall?.[0].kling, { mode: 'series', count: 2 })

    generateImages.mockResolvedValueOnce({ stopReason: 'stop', output })
    assert.equal((await generateMedia(request('legacy', { size: '2K', aspectRatio: 'auto', count: 2 }))).status, 200)
    assert.equal(generateImages.mock.calls.length, 3)
    assert.deepEqual(generateImages.mock.lastCall?.[0].kling, { mode: 'single', count: 2 })
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('persists a provider ticket across queue stages and publishes its image once', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chat-queued-image-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'stage-test-key')
  vi.resetModules()
  const { executeQueuedMedia, prepareQueuedMedia } = await import('../src/server/media')
  const { readHistory } = await import('../src/server/history')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVyQAAAAASUVORK5CYII=', 'base64')
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ request_id: 'qiniu-task-9' }))
    .mockResolvedValueOnce(Response.json({ status: 'IN_PROGRESS' }))
    .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
    .mockResolvedValueOnce(Response.json({
      images: [
        { url: 'https://aitoken-image.qnaigc.com/image.png' },
      ],
    }))
    .mockResolvedValueOnce(new Response(png, {
      headers: { 'content-type': 'image/png' },
    }))
  vi.stubGlobal('fetch', fetch)
  try {
    const prepared = await prepareQueuedMedia(new Request('http://localhost/api/images?sessionId=queued-image', {
      method: 'POST',
      body: JSON.stringify({ prompt: 'Draw an image' }),
    }))
    assert(!(prepared instanceof Response))
    assert.equal(prepared.stage, 'submit')
    const first = { id: 'local-task', ...prepared }
    const signal = new AbortController().signal
    const withLease = async <T>(action: () => T): Promise<T> => action()
    const advance = (task: Parameters<typeof executeQueuedMedia>[0]) => executeQueuedMedia(
      {
        ...task,
        payload: JSON.parse(JSON.stringify(task.payload)),
      },
      signal,
      withLease,
    )
    const submitted = await advance(first)
    assert('stage' in submitted)
    assert.equal(submitted.stage, 'poll')
    assert.equal(submitted.payload.pending?.[0].ticket.requestId, 'qiniu-task-9')
    assert.equal(fetch.mock.calls.length, 1)
    assert(!JSON.stringify(submitted.payload).includes('stage-test-key'))

    const stillRunning = await advance({
      ...first,
      ...submitted,
    })
    assert('stage' in stillRunning)
    assert.equal(stillRunning.stage, 'poll')
    assert.equal(stillRunning.delayMs, 2000)
    assert.equal(fetch.mock.calls.length, 2)

    const complete = await advance({
      ...first,
      ...stillRunning,
    })
    assert('stage' in complete)
    assert.equal(complete.stage, 'deliver')
    assert.equal(fetch.mock.calls.length, 3)
    const delivery = {
      ...first,
      ...complete,
    }
    assert.equal((await advance(delivery) as { status: string }).status, 'succeeded')
    assert.equal((await advance(delivery) as { status: string }).status, 'succeeded')
    assert.equal(fetch.mock.calls.length, 5)
    const history = readHistory(prepared.threadId)
    assert.equal(history.length, 2)
    assert.equal(history[0].id, 'local-task')
    assert(history[1].image)
  }
  finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
