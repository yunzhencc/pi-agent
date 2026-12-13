import type { VideoMode, VideoSettings } from '../src/shared/model'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, vi } from 'vitest'
import { readGenerations, readHistory, saveMediaExchange } from '../src/server/history'
import { generateMedia, serveMedia } from '../src/server/media'
import { getMediaFiles } from '../src/server/storage-config'
import { normalizeVideoSettings, selectVideoMode, videoModeOptions } from '../src/shared/model'
import { adapter } from './media-storage-fixture'

const { createVideoClient, submit, waitForResult } = vi.hoisted(() => ({
  createVideoClient: vi.fn(),
  submit: vi.fn(),
  waitForResult: vi.fn(),
}))

vi.mock(import('@yunzhen/pi-ai/qiniu'), async importOriginal => ({
  ...await importOriginal(),
  createQiniuVideoClient: createVideoClient,
}))

it('keeps supported video choices and resets unsupported ones on model change', () => {
  const settings = normalizeVideoSettings('alibaba/wan-3.0', {
    aspectRatio: '21:9',
    resolution: '1080P',
    duration: 12,
    audio: false,
    count: 2,
  })
  assert.deepEqual(normalizeVideoSettings('kling-v2-6', settings), {
    aspectRatio: '16:9',
    duration: 5,
    audio: false,
    count: 2,
  })
  assert.deepEqual(normalizeVideoSettings('kling-v2-5-turbo', settings), { aspectRatio: '16:9', duration: 5, count: 2 })
})

it('retries video downloads and serves the saved MP4 with byte ranges', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chat-videos-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'test-key')
  const mp4 = new Uint8Array([
    0,
    0,
    0,
    12,
    102,
    116,
    121,
    112,
    105,
    115,
    111,
    109,
  ])
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('Invalid video'))
    .mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(mp4.slice(0, 6))
        controller.enqueue(mp4.slice(6))
        controller.close()
      },
    })))
  vi.stubGlobal('fetch', fetch)
  createVideoClient.mockReturnValue({ submit, waitForResult })
  submit.mockResolvedValue({ requestId: 'job-1' })
  waitForResult.mockResolvedValue({ url: 'https://aitoken-video.qnaigc.com/clip.mp4?token=signed' })
  const request = (model?: string, settings?: Partial<VideoSettings>, references?: string[]): Request => new Request('http://localhost/api/videos?sessionId=first', {
    method: 'POST',
    body: JSON.stringify({
      prompt: 'A river in motion',
      model,
      settings,
      references,
    }),
  })
  try {
    assert.equal((await generateMedia(request('kling-v2-6', { resolution: '1080P' }), 'video')).status, 400)
    assert.equal(submit.mock.calls.length, 0)
    assert.equal((await generateMedia(request(undefined, {
      aspectRatio: '21:9',
      resolution: '1080P',
      duration: 12,
      audio: false,
    }), 'video')).status, 502)
    assert.deepEqual(submit.mock.lastCall?.[0], {
      type: 'text',
      prompt: 'A river in motion',
      aspectRatio: '21:9',
      resolution: '1080P',
      duration: 12,
      audio: false,
    })
    assert.deepEqual(readHistory('first'), [])
    assert.equal(createVideoClient.mock.lastCall?.[0].model, 'alibaba/wan-3.0-prime')
    assert.equal(adapter.raw.size, 0)

    const response = await generateMedia(request('kling-v2-6', {
      aspectRatio: '9:16',
      duration: 10,
      audio: false,
      count: 2,
    }), 'video')
    assert.equal(createVideoClient.mock.lastCall?.[0].model, 'kling-v2-6')
    assert.equal(response.status, 200)
    const { user, assistant, warning } = await response.json()
    assert.equal(warning, '已生成 1/2 段视频，其余生成失败。')
    assert.equal(submit.mock.calls.length, 3)
    assert.equal(user.content, 'A river in motion')
    assert.deepEqual(readHistory('first'), [user, assistant])
    assert.deepEqual(readHistory('other'), [])
    assert.deepEqual(submit.mock.lastCall?.[0], {
      type: 'text',
      prompt: 'A river in motion',
      duration: 10,
      aspectRatio: '9:16',
      generateAudio: false,
    })
    const url = `http://localhost/api/videos?sessionId=first&file=${assistant.video}`
    const full = await serveMedia(new Request(url), 'video')
    assert.equal(full.headers.get('content-type'), 'video/mp4')
    assert.deepEqual(new Uint8Array(await full.arrayBuffer()), mp4)

    const range = await serveMedia(new Request(url, {
      headers: { Range: 'bytes=4-7' },
    }), 'video')
    assert.equal(range.status, 206)
    assert.equal(range.headers.get('content-range'), 'bytes 4-7/12')
    assert.deepEqual(new Uint8Array(await range.arrayBuffer()), mp4.slice(4, 8))
    assert.equal((await serveMedia(new Request(url, {
      headers: { Range: 'bytes=12-' },
    }), 'video')).status, 416)

    assert.equal((await serveMedia(new Request(url.replace('sessionId=first', 'sessionId=other')), 'video')).status, 404)

    waitForResult.mockResolvedValueOnce({ url: 'http://127.0.0.1/clip.mp4' })
    assert.equal((await generateMedia(request(), 'video')).status, 502)
    assert.equal(fetch.mock.calls.length, 3)

    const reference = '12345678-1234-1234-1234-123456789abc.png'
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVyQAAAAASUVORK5CYII='
    mkdirSync(join(directory, 'images'))
    writeFileSync(join(directory, 'images', reference), png, 'base64')
    saveMediaExchange('first', { id: 'ref-prompt', role: 'user', content: 'Reference' }, {
      id: 'ref-output',
      role: 'assistant',
      content: '',
      image: reference,
    })
    const beforeReferences = submit.mock.calls.length
    assert.equal((await generateMedia(request('kling-v2-6', undefined, [reference]), 'video')).status, 400)
    assert.equal(submit.mock.calls.length, beforeReferences)
    fetch.mockResolvedValueOnce(new Response(mp4))
    assert.equal((await generateMedia(request('alibaba/wan-3.0-prime', undefined, [reference]), 'video')).status, 200)
    assert.equal(submit.mock.lastCall?.[0].type, 'reference')
    assert.deepEqual(submit.mock.lastCall?.[0].media, [
      { type: 'reference_image', url: `data:image/png;base64,${png}` },
    ])

    const modelUrl = 'https://storage.example/video?signature=temporary'
    const sign = vi.spyOn(getMediaFiles().files, 'url').mockResolvedValue(modelUrl)
    const seedance = (sessionId: string, sourceVideos?: string[], videoMode: VideoMode = 'reference') => generateMedia(new Request(`http://localhost/api/videos?sessionId=${sessionId}`, {
      method: 'POST',
      body: JSON.stringify({
        model: 'bytedance/doubao-seedance-2-5-flash-261115',
        prompt: '继续这段视频',
        ...(sourceVideos
          ? { sourceVideos }
          : { sourceVideo: assistant.video }),
        videoMode,
      }),
    }), 'video')
    assert.equal((await seedance('other')).status, 400)
    assert.equal(sign.mock.calls.length, 0)
    fetch.mockResolvedValueOnce(new Response(mp4))
    const continued = await seedance('first')
    assert.equal(continued.status, 200)
    assert.deepEqual(sign.mock.calls, [
      [
        `pi-agent/media/videos/${assistant.video}`,
        { expiresIn: 900 },
      ],
    ])
    assert.deepEqual(submit.mock.lastCall?.[0].videoUrls, [modelUrl])
    assert.equal(JSON.stringify(await continued.json()).includes(modelUrl), false)
    const sources = ['https://example.com/reference.mov', assistant.video]
    fetch.mockResolvedValueOnce(new Response(mp4))
    const multi = await seedance('first', sources)
    assert.equal(multi.status, 200)
    assert.deepEqual(submit.mock.lastCall?.[0].videoUrls, [sources[0], modelUrl])
    const { user: multiUser } = await multi.json()
    const saved = readGenerations('first')[multiUser.id]?.input
    assert.deepEqual(saved?.mode === 'video' && saved.sourceVideos, sources)
    const beforeLimit = submit.mock.calls.length
    assert.equal((await seedance('first', Array.from({ length: 6 }).fill(sources[0]))).status, 400)
    assert.equal(submit.mock.calls.length, beforeLimit)

    fetch.mockResolvedValueOnce(Response.json({ id: 'qvideo-extend' }))
      .mockResolvedValueOnce(Response.json({
        status: 'succeeded',
        content: { video_url: 'https://aitoken-video.qnaigc.com/extended.mp4' },
      }))
      .mockResolvedValueOnce(new Response(mp4))
    const extended = await seedance('first', sources, 'extend')
    assert.equal(extended.status, 200)
    const [endpoint, requestOptions] = fetch.mock.calls.at(-3)!
    assert.equal(String(endpoint), 'https://api.qnaigc.com/v3/contents/generations/tasks')
    assert.deepEqual(JSON.parse(requestOptions.body), {
      model: 'bytedance/doubao-seedance-2-5-flash-261115',
      content: [
        { type: 'text', text: '继续这段视频' },
        {
          type: 'video_url',
          role: 'reference_video',
          video_url: { url: sources[0] },
        },
        {
          type: 'video_url',
          role: 'reference_video',
          video_url: { url: modelUrl },
        },
      ],
      ratio: 'adaptive',
      duration: 5,
      resolution: '720p',
      generate_audio: true,
      omni_reference_task_type: 'extend',
    })
    assert.equal((await seedance('first', sources, 'edit')).status, 400)
    fetch.mockResolvedValueOnce(Response.json({ id: 'qvideo-edit' }))
      .mockResolvedValueOnce(Response.json({
        status: 'succeeded',
        content: { video_url: 'https://aitoken-video.qnaigc.com/edited.mp4' },
      }))
      .mockResolvedValueOnce(new Response(mp4))
    assert.equal((await seedance('first', [sources[0]], 'edit')).status, 200)
    const editedPayload = JSON.parse(fetch.mock.calls.at(-3)![1].body)
    assert.equal(editedPayload.omni_reference_task_type, 'edit')
    assert.equal(editedPayload.ratio, 'adaptive')
    assert.equal(editedPayload.duration, -1)
    sign.mockRestore()
  }
  finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('enables video modes from the selected model and attached media', () => {
  const enabled = (images: number, videoCount: number) => videoModeOptions('kling-video-o1', images, videoCount)
    .filter(option => !option.reason)
    .map(option => option.mode)
  assert.deepEqual(enabled(0, 0), ['text'])
  assert.deepEqual(enabled(1, 0), ['reference', 'image', 'start-end'])
  assert.deepEqual(enabled(2, 0), ['reference', 'start-end'])
  assert.deepEqual(enabled(4, 0), ['reference'])
  assert.deepEqual(enabled(0, 1), ['reference', 'edit'])
  assert.deepEqual(enabled(2, 1), ['reference', 'edit'])
  assert.equal(selectVideoMode('kling-video-o1', 0, 1, 'edit'), 'edit')
  assert.equal(selectVideoMode('kling-video-o1', 2, 0, 'start-end'), 'start-end')
  assert.equal(selectVideoMode('kling-video-o1', 1, 0, 'start-end'), 'start-end')
  assert.equal(selectVideoMode('alibaba/wan-3.0', 2, 0, 'start-end'), 'reference')
  assert.equal(selectVideoMode('alibaba/wan-3.0', 0, 1), undefined)
  assert.equal(selectVideoMode('kling-v2-6', 1, 0), undefined)
})

it('submits O1 frames and video editing, preserves inputs for replay and checks source ownership', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chat-o1-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'test-key')
  vi.resetModules()
  const { deleteThread, readGenerations } = await import('../src/server/history')
  const { generateMedia, serveMedia, uploadReference } = await import('../src/server/media')
  const sourceBytes = Buffer.from('000000106674797069736f6d00000000', 'hex')
  const fetch = vi.fn(async () => new Response(new Uint8Array(sourceBytes)))
  vi.stubGlobal('fetch', fetch)
  submit.mockClear()
  createVideoClient.mockReturnValue({ submit, waitForResult })
  submit.mockResolvedValue({ requestId: 'job-o1' })
  waitForResult.mockResolvedValue({ url: 'https://aitoken-video.qnaigc.com/clip.mp4' })
  const upload = async (kind: 'image' | 'video', file: File) => {
    const body = new FormData()
    body.set('file', file)
    if (kind === 'video') {
      body.set('poster', new Blob([
        Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg==', 'base64'),
      ]), 'poster.png')
    }
    const response = await uploadReference(new Request(`http://localhost/api/uploads?sessionId=o1&mode=video&kind=${kind}`, { method: 'POST', body }))
    assert.equal(response.status, 200)
    const { file: filename, thumbnail } = await response.json()
    if (kind === 'video') {
      const posterUrl = `http://localhost/api/videos?sessionId=o1&file=${filename}&variant=poster`
      const poster = await serveMedia(new Request(posterUrl), 'video')
      assert.equal(poster.status, 200)
      assert.equal(poster.headers.get('content-type'), 'image/webp')
      assert.equal(Buffer.from(await poster.arrayBuffer()).toString('base64'), thumbnail)
      assert.equal((await serveMedia(new Request(posterUrl.replace('sessionId=o1', 'sessionId=other')), 'video')).status, 404)
    }
    return filename as string
  }
  const run = (videoMode: VideoMode, args: { references?: string[], sourceVideo?: string } = {}, sessionId = 'o1') => generateMedia(new Request(`http://localhost/api/videos?sessionId=${sessionId}`, {
    method: 'POST',
    body: JSON.stringify({
      model: 'kling-video-o1',
      prompt: 'A river in motion',
      videoMode,
      ...args,
    }),
  }), 'video')
  try {
    const start = await upload('image', new File([
      new Uint8Array(Buffer.from('89504e470d0a1a0a01', 'hex')),
    ], 'start.png'))
    const end = await upload('image', new File([
      new Uint8Array(Buffer.from('89504e470d0a1a0a02', 'hex')),
    ], 'end.png'))
    const sourceVideo = await upload('video', new File([
      new Uint8Array(sourceBytes),
    ], 'source.mp4'))
    assert.equal((await run('start-end')).status, 400)
    assert.equal((await run('text', {
      references: [start],
    })).status, 400)
    assert.equal((await run('edit', {})).status, 400)
    assert.equal((await run('edit', { sourceVideo }, 'other')).status, 400)
    assert.equal(submit.mock.calls.length, 0)

    assert.equal((await run('image', {
      references: [start],
    })).status, 200)
    const startUrl = 'data:image/png;base64,iVBORw0KGgoB'
    assert.deepEqual(submit.mock.lastCall?.[0], {
      type: 'image',
      prompt: 'A river in motion',
      duration: 5,
      imageUrl: startUrl,
      tailImageUrl: undefined,
    })
    const singleFrameInput = submit.mock.lastCall?.[0]
    assert.equal((await run('start-end', {
      references: [start],
    })).status, 200)
    assert.deepEqual(submit.mock.lastCall?.[0], singleFrameInput)
    assert.equal((await run('start-end', {
      references: [start, end],
    })).status, 200)
    assert.deepEqual(submit.mock.lastCall?.[0], {
      type: 'image',
      prompt: 'A river in motion',
      duration: 5,
      imageUrl: startUrl,
      tailImageUrl: 'data:image/png;base64,iVBORw0KGgoC',
    })

    const response = await run('edit', {
      references: [start],
      sourceVideo,
    })
    assert.equal(response.status, 200)
    assert.deepEqual(submit.mock.lastCall?.[0], {
      type: 'video-edit',
      prompt: 'A river in motion',
      videoUrl: `data:video/mp4;base64,${sourceBytes.toString('base64')}`,
      imageUrls: [startUrl],
    })
    const { user, assistant } = await response.json()
    const saved = readGenerations('o1')[user.id]?.input
    assert.equal(saved?.mode === 'video' && saved.videoMode, 'edit')
    assert.equal(saved?.mode === 'video' && saved.sourceVideo, sourceVideo)
    assert.equal((await run('edit', { sourceVideo: assistant.video })).status, 200)

    const link = 'https://example.com/source.mp4'
    assert.equal((await run('reference', { sourceVideo: link })).status, 200)
    assert.deepEqual(submit.mock.lastCall?.[0], {
      type: 'video-reference',
      prompt: 'A river in motion',
      duration: 5,
      aspectRatio: '16:9',
      videoUrl: link,
      imageUrls: undefined,
    })
    assert.equal((await run('reference', {
      sourceVideo,
      references: [start],
    })).status, 200)
    assert.equal(submit.mock.lastCall?.[0].type, 'video-reference')
    assert.deepEqual(submit.mock.lastCall?.[0].imageUrls, [startUrl])
    assert.equal((await run('edit', { sourceVideo: link })).status, 200)
    assert.equal(submit.mock.lastCall?.[0].videoUrl, link)
    assert.ok((deleteThread('o1') as { kind: string, filename: string }[]).some(file => file.kind === 'video' && file.filename === sourceVideo))
  }
  finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('submits a queued Wan video, queries it once per step and only downloads during delivery', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chat-queued-video-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'video-stage-key')
  vi.resetModules()
  const { executeQueuedMedia, prepareQueuedMedia } = await import('../src/server/media')
  const { readHistory } = await import('../src/server/history')
  const ticket = {
    requestId: 'wan-task-9',
    statusUrl: 'https://api.qnaigc.com/queue/status',
    resultUrl: 'https://api.qnaigc.com/queue/result',
  }
  const getStatus = vi.fn().mockResolvedValueOnce('running').mockResolvedValueOnce('completed')
  const getResult = vi.fn().mockResolvedValue({ url: 'https://aitoken-video.qnaigc.com/clip.mp4' })
  const mp4 = Buffer.from('0000000c6674797069736f6d', 'hex')
  const fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response(mp4)))
  submit.mockResolvedValue(ticket)
  createVideoClient.mockReturnValue({
    submit,
    getStatus,
    getResult,
    waitForResult,
  })
  vi.stubGlobal('fetch', fetch)
  try {
    const request = new Request('http://localhost/api/videos?sessionId=queued-video', {
      method: 'POST',
      body: JSON.stringify({
        model: 'alibaba/wan-3.0-prime',
        prompt: 'A river flows',
      }),
    })
    const queued = await prepareQueuedMedia(request, 'video')
    assert(!(queued instanceof Response))
    assert.equal(queued.stage, 'submit')
    const initial = { id: 'local-video-task', ...queued }
    const signal = new AbortController().signal
    const withLease = async <T>(action: () => T): Promise<T> => action()
    const advance = (step: Pick<typeof initial, 'payload'> & { stage: 'sync' | 'submit' | 'poll' | 'deliver' }) => executeQueuedMedia(
      { id: initial.id, threadId: initial.threadId, ...step },
      signal,
      withLease,
    )
    const submitted = await advance(initial)
    assert('stage' in submitted)
    assert.equal(submitted.stage, 'poll')
    assert.deepEqual(submitted.payload.pending?.[0].ticket, ticket)
    const waiting = await advance(submitted)
    assert('stage' in waiting)
    assert.equal(waiting.stage, 'poll')
    assert.equal(getStatus.mock.calls.length, 1)
    const complete = await advance(waiting)
    assert('stage' in complete)
    assert.equal(complete.stage, 'deliver')
    assert.equal(getStatus.mock.calls.length, 2)
    assert.equal(getResult.mock.calls.length, 0)

    const delivered = await advance(complete)
    assert('status' in delivered)
    assert.equal(delivered.status, 'succeeded')
    assert.equal(getResult.mock.calls.length, 1)
    assert.equal(fetch.mock.calls.length, 1)
    const saved = readHistory(queued.threadId)
    assert.equal(saved[0]?.id, initial.id)
    assert(saved[1]?.video)
  }
  finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
