import type { ImageUsage } from './image-usage.js'
import type { VolcengineImageRequest, VolcengineImageResponse } from './volcengine-images.js'
import { imageUsage, tokenCount } from './image-usage.js'

const arkImageEndpoint = 'https://ark.cn-beijing.volces.com/api/v3/images/generations'
const smallImagePixels = 2_610_000

function imagePixels(size: string | undefined): number {
  const match = /^(\d{1,5})x(\d{1,5})$/.exec(size ?? '')
  return match
    ? Number(match[1]) * Number(match[2])
    : 0
}

export function volcengineImageUsage(endpoint: string, request: VolcengineImageRequest, response: VolcengineImageResponse): ImageUsage | undefined {
  const usage = response.usage
  const count = usage?.generated_images
  if (!tokenCount(count) || count === 0 || count !== response.data.length || request.layer_decomposition)
    return
  const tokens = usage?.output_tokens ?? usage?.total_tokens
  const output = tokenCount(tokens)
    ? tokens
    : undefined
  if (['https://api.qnaigc.com/volcengine/v3/images/generations', 'https://api.modelink.ai/volcengine/v3/images/generations'].includes(endpoint)
    && request.model === 'bytedance/doubao-seedream-5.5') {
    const inputs = usage?.input_images
    if (!tokenCount(inputs) || response.data.some((image) => {
      const size = /^(\d{1,5})x(\d{1,5})$/.exec(image.size ?? '')
      return !size || size.slice(1).some(side => Number(side) < 1 || Number(side) > 1536)
    })) {
      return
    }
    return imageUsage(inputs * 0.007246, count * 0.018841, { output })
  }
  if (endpoint !== arkImageEndpoint)
    return
  switch (request.model) {
    case 'doubao-seedream-4-0-260415':
      return imageUsage(0, count * 0.20, { currency: 'CNY', output })
    case 'doubao-seedream-5-0-flash-260915':
      return imageUsage(0, count * 0.12, { currency: 'CNY', output })
    case 'doubao-seedream-5-0-pro-260628': {
      const inputs = usage?.input_images
      const pixels = imagePixels(response.data[0].size)
      if (!tokenCount(inputs) || count !== 1 || pixels === 0)
        return
      const price = pixels <= smallImagePixels
        ? 0.30
        : 0.60
      return imageUsage(Math.max(0, inputs - 1) * 0.02, price, { currency: 'CNY', output })
    }
  }
}

export function volcengineLayerCost(endpoint: string, model: string, response: VolcengineImageResponse): ImageUsage['cost'] | undefined {
  if (endpoint !== arkImageEndpoint)
    return
  const count = response.usage?.generated_images
  if (count !== undefined && count !== response.data.length)
    return

  let cents = 0
  for (const image of response.data) {
    const pixels = imagePixels(image.size)
    const price = pixels > 0
      ? layerPriceCents(model, pixels)
      : undefined
    if (price === undefined)
      return
    cents += price
  }
  // The decomposition request always has exactly one input image.
  return imageUsage(model === 'doubao-seedream-5-5-261028'
    ? 0.05
    : 0, cents / 100, { currency: 'CNY' }).cost
}

function layerPriceCents(model: string, pixels: number): number | undefined {
  switch (model) {
    case 'doubao-seedream-5-5-261028':
      if (pixels <= smallImagePixels)
        return 13
      if (pixels <= 4_630_000)
        return 23
      if (pixels <= 8_300_000)
        return 52
      return undefined
    case 'doubao-seedream-5-0-pro-260628':
      return pixels <= smallImagePixels
        ? 15
        : 30
    case 'doubao-seedream-5-0-flash-260915':
      return 12
  }
}
