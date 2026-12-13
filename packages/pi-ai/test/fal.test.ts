import { Buffer } from 'node:buffer'
import { createModels } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'
import { createFalImageProvider } from '../src/index.js'

const modelId = 'fal-ai/flux-2'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII='

describe('fal.ai image provider', () => {
  it.each([false, true])('completes a FLUX.2 job with references = %s', async (edit) => {
    const cdn = 'https://v3.fal.media/files/image.png'
    const job = 'https://queue.fal.run/fal-ai/flux-2/requests/flux-job-1'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: 'flux-job-1', status_url: `${job}/status`, response_url: job }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ status: 'IN_QUEUE' }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }, {
        headers: { 'x-fal-billable-units': '99' },
      }))
      .mockResolvedValueOnce(Response.json({
        images: [
          { url: cdn },
        ],
      }, edit
        ? {
            headers: { 'x-fal-billable-units': '2' },
          }
        : undefined))
      .mockResolvedValueOnce(new Response(Buffer.from(png, 'base64'), {
        headers: { 'content-type': 'image/png' },
      }))
    const models = createModels()
    models.setProvider(createFalImageProvider({ pollIntervalMs: 1 }))
    const model = models.getModelOfType('image', 'fal-queue', modelId)!
    const result = await models.generateImages(model, {
      input: [
        { type: 'text', text: 'A red circle' },
        ...(edit
          ? [
              { type: 'image' as const, mimeType: 'image/png', data: png },
            ]
          : []),
      ],
    }, {
      apiKey: 'fal-test',
      fetch,
      size: '1K',
      aspectRatio: '16:9',
    })
    expect(result).toMatchObject({
      stopReason: 'stop',
      responseId: 'flux-job-1',
      output: [
        { type: 'image', mimeType: 'image/png', data: png },
      ],
    })
    if (edit)
      expect(result.usage?.cost).toMatchObject({ total: 0.024, totalFromProvider: false })
    else
      expect(result.usage).toBeUndefined()
    expect(fetch.mock.calls.map(([url, request]) => [
      String(url),
      new Headers(request?.headers).get('authorization'),
    ])).toEqual([
      [`https://queue.fal.run/${modelId}${edit ? '/edit' : ''}`, 'Key fal-test'],
      [`${job}/status`, 'Key fal-test'],
      [`${job}/status`, 'Key fal-test'],
      [job, 'Key fal-test'],
      [cdn, null],
    ])
    expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({
      prompt: 'A red circle',
      num_images: 1,
      image_size: { width: 1024, height: 576 },
      ...(edit
        ? {
            image_urls: [`data:image/png;base64,${png}`],
          }
        : {}),
    })
  })

  it('rejects out-of-range dimensions before submitting', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const models = createModels()
    models.setProvider(createFalImageProvider())
    const model = models.getModelOfType('image', 'fal-queue', modelId)!
    expect(await models.generateImages(model, {
      input: [
        { type: 'text', text: 'A red circle' },
      ],
    }, {
      apiKey: 'test',
      fetch,
      size: '1K',
      aspectRatio: '8:1',
    })).toMatchObject({
      stopReason: 'error',
      errorMessage: 'FLUX.2 image dimensions must be between 512 and 2048 pixels',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a lookalike media hostname without downloading', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ request_id: 'flux-job-1' }))
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(Response.json({
        images: [
          { url: 'https://v3.fal.media.example.org/image.png' },
        ],
      }))
    const models = createModels()
    models.setProvider(createFalImageProvider())
    const model = models.getModelOfType('image', 'fal-queue', modelId)!
    expect(await models.generateImages(model, {
      input: [
        { type: 'text', text: 'A red circle' },
      ],
    }, { apiKey: 'test', fetch })).toMatchObject({
      stopReason: 'error',
      responseId: 'flux-job-1',
      errorMessage: 'Image queue returned an unexpected media origin',
    })
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})
