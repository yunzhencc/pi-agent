import { createModels } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'
import { createVolcengineImageClient, createVolcengineImageProvider, createVolcengineLayerClient } from '../src/index.js'

const base = { z_index: 0, url: 'https://media.example/base.png' }
const layer = {
  z_index: 1,
  url: 'https://media.example/text.png',
  name: '标题',
  description: '顶部白色文字',
  output_format: 'png',
  bounding_box: {
    absolute: [10, 20, 300, 90],
    normalized: [10, 20, 293, 88],
  },
  text_recognition: {
    text: '你好',
    lines: [
      {
        runs: [
          {
            text: '你好',
            style: { bold: true },
          },
        ],
      },
    ],
  },
}
const reference = 'https://media.example/input.png'

it.each(['ark', 'modelink'] as const)('forwards the Seedream 5.5 background to %s only when selected', async (target) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
    data: [
      { b64_json: 'AA==', output_format: 'png', background: 'transparent' },
    ],
  }))
  const client = createVolcengineImageClient({ target, apiKey: 'test-key', fetch })
  for (const background of [
    undefined,
    'auto',
    'opaque',
    'transparent',
  ] as const) {
    const result = await client.generateImages({ prompt: 'A dog', background })
    expect(result.stopReason).toBe('stop')
    const payload = JSON.parse(String(fetch.mock.lastCall?.[1]?.body))
    expect(payload.background).toBe(background)
    expect(payload.output_format).toBe('png')
  }
})

it('rejects unsupported Seedream 5.0 background settings before requesting generation', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const client = createVolcengineImageClient({ model: 'doubao-seedream-5-0-pro-260628', apiKey: 'test-key', fetch })
  expect(await client.generateImages({ prompt: 'A dog', background: 'auto' })).toMatchObject({
    stopReason: 'error',
    errorMessage: expect.stringContaining('does not support'),
  })
  expect(await client.generateImages({ prompt: 'A dog', background: 'transparent' })).toMatchObject({
    stopReason: 'error',
    errorMessage: expect.stringContaining('alpha channel'),
  })
  expect(fetch).not.toHaveBeenCalled()
})

describe('volcengine layer decomposition', () => {
  it.each([
    ['ark', 'https://ark.cn-beijing.volces.com/api/v3/images/generations', 'doubao-seedream-5-5-261028'],
    ['modelink', 'https://api.qnaigc.com/volcengine/v3/images/generations', 'bytedance/doubao-seedream-5.5'],
  ] as const)('uses the same synchronous protocol with the %s endpoint', async (target, endpoint, model) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      created: 123,
      model,
      data: [
        layer,
        { ...base, bounding_box: null },
      ],
      usage: { generated_images: 2 },
    }, {
      headers: { 'x-request-id': 'request-1' },
    }))
    const client = createVolcengineLayerClient({ target, apiKey: 'test-key', fetch })
    const result = await client.decomposeImage({
      image: reference,
      prompt: '拆出文字',
      size: '1K',
      maxImages: 4,
      textRecognition: true,
    })
    expect(result).toEqual({
      base,
      layers: [layer],
      created: 123,
      model,
      requestId: 'request-1',
      usage: { generated_images: 2 },
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, options] = fetch.mock.calls[0]
    expect(String(url)).toBe(endpoint)
    expect(options).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer test-key')
    expect(JSON.parse(options?.body as string)).toEqual({
      model,
      prompt: '拆出文字',
      image: reference,
      size: '1K',
      output_format: 'png',
      response_format: 'url',
      layer_decomposition: true,
      layer_decomposition_options: { max_images: 4, text_recognition: true },
    })
  })

  it.each([
    ['doubao-seedream-5-5-261028', '3840x2160', 0.93],
    ['doubao-seedream-5-0-pro-260628', '2048x2048', 0.75],
    ['doubao-seedream-5-0-flash-260915', '2048x2048', 0.36],
    ['doubao-seedream-5-5-261028', '4000x2200', undefined],
    ['doubao-seedream-5-5-261028', undefined, undefined],
    ['custom-model', '2048x2048', undefined],
  ])('prices %s by actual layer sizes with final size %s', async (model, size, total) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      data: [
        { ...base, size: '2610x1000' },
        { ...layer, size: '2048x2048' },
        { ...layer, z_index: 2, size },
      ],
      usage: { generated_images: 3 },
    }))
    const client = createVolcengineLayerClient({ model, apiKey: 'test', fetch })
    const result = await client.decomposeImage({ image: reference, size: '1K' })
    expect(result.usage?.generated_images).toBe(3)
    if (total === undefined) {
      expect(result.usage?.cost).toBeUndefined()
    }
    else {
      expect(result.usage?.cost?.currency).toBe('CNY')
      expect(result.usage?.cost?.total).toBeCloseTo(total, 8)
    }
  })

  it('rejects invalid input before an outbound request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const client = createVolcengineLayerClient({ apiKey: 'test', fetch })
    await expect(client.decomposeImage({ image: reference, maxImages: 101 })).rejects.toThrow('maxImages')
    await expect(client.decomposeImage({ image: 'data:image/webp;base64,AA==' })).rejects.toThrow('PNG/JPEG')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects an incomplete layer result without retrying a billable request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      data: [layer],
    }))
    const client = createVolcengineLayerClient({ apiKey: 'test', fetch })
    await expect(client.decomposeImage({ image: reference })).rejects.toThrow('invalid layer order')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

it.each([
  [
    'ark',
    'volcengine',
    'doubao-seedream-5-5-261028',
    undefined,
  ],
  [
    'ark',
    'volcengine',
    'doubao-seedream-5-0-flash-260915',
    0.12,
  ],
  [
    'ark',
    'volcengine',
    'doubao-seedream-5-0-pro-260628',
    0.32,
  ],
  [
    'modelink',
    'qiniu-volcengine',
    'bytedance/doubao-seedream-5.5',
    2 * 0.007246 + 0.018841,
  ],
  [
    'modelink',
    'qiniu-volcengine',
    'bytedance/doubao-seedream-5.0-pro',
    undefined,
  ],
  [
    'modelink',
    'qiniu-volcengine',
    'bytedance/doubao-seedream-5.0-flash',
    undefined,
  ],
] as const)('registers %s generation and calculates supported pricing for %s / %s', async (target, provider, id, total) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
    data: [
      { b64_json: 'AA==', output_format: 'png', size: '1024x1024' },
    ],
    usage: {
      generated_images: 1,
      input_images: 2,
      output_tokens: 4096,
      total_tokens: 4096,
    },
  }, {
    headers: { 'x-tt-logid': 'ark-123' },
  }))
  const models = createModels()
  models.setProvider(createVolcengineImageProvider({ target }))
  const model = models.getModelOfType('image', provider, id)!
  const result = await models.generateImages(model, {
    input: [
      { type: 'text', text: '红色圆形' },
    ],
  }, {
    size: '1K',
    apiKey: 'test',
    fetch,
  })
  expect(result).toMatchObject({
    stopReason: 'stop',
    api: 'image-volcengine',
    responseId: 'ark-123',
    output: [
      { type: 'image', mimeType: 'image/png', data: 'AA==' },
    ],
  })
  if (total === undefined) {
    expect(result.usage).toBeUndefined()
  }
  else {
    expect(result.usage?.cost.total).toBeCloseTo(total, 8)
    if (target === 'ark')
      expect(result.usage?.cost).toHaveProperty('currency', 'CNY')
    else
      expect(result.usage?.cost).not.toHaveProperty('currency')
  }
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({
    model: id,
    prompt: '红色圆形',
    size: '1K',
    output_format: 'png',
    response_format: 'b64_json',
  })
})
