import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { it, vi } from 'vitest'
import { readGenerations, readHistory, readSessionMode } from '../src/server/history'
import { generateMedia, resolveReferences, serveMedia, uploadReference } from '../src/server/media'
import { readMediaObject } from '../src/server/media-storage'
import { getMediaFiles } from '../src/server/storage-config'

const { generateImages } = vi.hoisted(() => ({
  generateImages: vi.fn(),
}))
vi.mock(import('pi-ai-adapters/qiniu'), async importOriginal => ({
  ...await importOriginal(),
  createQiniuImageClient: () => ({ generateImages }),
}))

function upload(image: Blob, query = 'sessionId=owner'): Promise<Response> {
  const form = new FormData()
  form.append('file', image, 'reference.png')
  return uploadReference(new Request(`http://localhost/api/uploads?${query}`, { method: 'POST', body: form }))
}

it('validates uploads and resolves the stored bytes only in the uploading session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'example-uploads-'))
  vi.stubEnv('CHAT_DB_PATH', join(dir, 'chat.sqlite'))
  vi.stubEnv('QINIU_API_KEY', 'test-key')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg=='
  try {
    const disguised = new Blob(['<svg/>'], { type: 'image/png' })
    assert.equal((await upload(disguised)).status, 415)
    assert.equal((await upload(disguised, 'sessionId=../bad')).status, 400)
    assert.equal((await upload(new Blob([
      Buffer.from(png, 'base64'),
      new Uint8Array(20 * 1024 * 1024),
    ]))).status, 413)
    const gif = Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAA=', 'base64')
    assert.equal((await upload(new Blob([gif]), 'sessionId=owner&mode=video')).status, 415)

    const uploaded = await upload(new Blob([
      Buffer.from(png, 'base64'),
    ]))
    assert.equal(uploaded.status, 200)
    const { file, thumbnail: inlineThumbnail } = await uploaded.json()
    assert.match(file, /^[a-f0-9-]{36}\.png$/)
    const readyPreview = await sharp(Buffer.from(inlineThumbnail, 'base64')).metadata()
    assert.deepEqual([readyPreview.format, readyPreview.width, readyPreview.height], ['webp', 2, 2])
    const header = Buffer.from(png, 'base64')
    const limit = 20 * 1024 * 1024
    const largeUpload = await upload(new Blob([
      header,
      new Uint8Array(limit - header.length),
    ]))
    assert.equal(largeUpload.status, 200)
    const { file: largeFile } = await largeUpload.json()
    const references = await resolveReferences('owner', [file, largeFile])
    assert.deepEqual(references.map(reference => Buffer.byteLength(reference.data, 'base64')), [header.length, limit])
    assert.deepEqual(readHistory('owner'), [])
    assert.equal(readSessionMode('owner'), null)
    const preview = await serveMedia(new Request(`http://localhost/api/images?sessionId=owner&file=${file}`))
    for (const suffix of ['', '&size=128']) {
      assert.equal((await serveMedia(new Request(`http://localhost/api/images?file=${file}${suffix}`))).status, 404)
      assert.equal((await serveMedia(new Request(`http://localhost/api/images?sessionId=other&file=${file}${suffix}`))).status, 404)
    }
    assert.equal(preview.headers.get('cache-control'), 'private, no-store')
    assert.equal(preview.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await preview.arrayBuffer()).toString('base64'), png)

    const portrait = await sharp({
      create: {
        width: 640,
        height: 2560,
        channels: 3,
        background: 'white',
      },
    }).png().toBuffer()
    const { file: portraitFile } = await (await upload(new Blob([
      new Uint8Array(portrait),
    ]))).json()
    for (const size of [128, 256, 512, 1024, 2048]) {
      const request = () => new Request(`http://localhost/api/images?sessionId=owner&file=${file}&size=${size}`)
      const thumbnail = await serveMedia(request())
      const portraitResponse = await serveMedia(new Request(`http://localhost/api/images?sessionId=owner&file=${portraitFile}&size=${size}`))
      const { width, height } = await sharp(Buffer.from(await portraitResponse.arrayBuffer())).metadata()
      assert.deepEqual([width, height], [size / 4, size])
      assert.equal(thumbnail.status, 200)
      assert.equal(thumbnail.headers.get('content-type'), 'image/webp')
      const bytes = Buffer.from(await thumbnail.arrayBuffer())
      const small = await sharp(bytes).metadata()
      assert.deepEqual([small.width, small.height], [2, 2])
      assert.equal(bytes.toString('ascii', 8, 12), 'WEBP')
      assert.deepEqual(await readMediaObject('image', `${file}.${size}.webp`), bytes)
      assert.deepEqual(Buffer.from(await (await serveMedia(request())).arrayBuffer()), bytes)
    }

    for (const [query, size] of [
      ['variant=chip', 128],
      ['variant=preview', 512],
      ['size=513', 1024],
      ['size=4096', 2048],
      ['size=0', 512],
    ]) {
      const response = await serveMedia(new Request(`http://localhost/api/images?sessionId=owner&file=${file}&${query}`))
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readMediaObject('image', `${file}.${size}.webp`))
    }

    const prompt = 'Draw 图片1 again'
    const generate = (id: string, offset = 5, model?: string) => generateMedia(new Request(`http://localhost/api/images?sessionId=${id}`, {
      method: 'POST',
      body: JSON.stringify({
        prompt,
        model,
        references: [file],
        referencePositions: [
          { offset, referenceIndex: 0 },
        ],
      }),
    }))
    assert.equal((await generate('stranger')).status, 400)
    assert.equal((await generate('owner', 4)).status, 400)
    assert.equal(generateImages.mock.calls.length, 0)
    generateImages.mockResolvedValueOnce({
      stopReason: 'stop',
      output: [
        { type: 'image', mimeType: 'image/png', data: png },
      ],
    })
    const generated = await generate('owner')
    assert.equal(generated.status, 200)
    const { user } = await generated.json()
    assert.deepEqual(readGenerations('owner')[user.id].input.referencePositions, [
      { offset: 5, referenceIndex: 0 },
    ])
    assert.equal(generateImages.mock.lastCall?.[0].prompt, prompt)
    assert.deepEqual(generateImages.mock.lastCall?.[0].references, [
      { data: png, mimeType: 'image/png' },
    ])

    const url = 'https://storage.example/private-image?signature=temporary'
    const sign = vi.spyOn(getMediaFiles().files, 'url').mockResolvedValue(url)
    const kling = 'kling/kling-image-4.0'
    assert.equal((await generate('stranger', 5, kling)).status, 400)
    assert.equal(sign.mock.calls.length, 0)
    generateImages.mockResolvedValueOnce({
      stopReason: 'stop',
      output: [
        { type: 'image', mimeType: 'image/png', data: png },
      ],
    })
    const signedGeneration = await generate('owner', 5, kling)
    assert.equal(signedGeneration.status, 200)
    assert.deepEqual(sign.mock.calls, [
      [
        `pi-agent/media/images/${file}`,
        { expiresIn: 900 },
      ],
    ])
    assert.deepEqual(generateImages.mock.lastCall?.[0].references, [
      { url },
    ])
    assert.equal(JSON.stringify(await signedGeneration.json()).includes(url), false)
    assert.equal(JSON.stringify(readGenerations('owner')).includes(url), false)
    sign.mockRestore()
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})
