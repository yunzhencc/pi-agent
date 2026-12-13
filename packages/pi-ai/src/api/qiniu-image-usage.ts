import type { ImageUsage } from './image-usage.js'
import { isRecord } from '@earendil-works/pi-ai/api/json-request'
import { imageUsage, tokenCount } from './image-usage.js'

export function qiniuImageUsage(value: unknown, modelId: string, baseUrl: string): ImageUsage | undefined {
  if (!['https://api.qnaigc.com/queue', 'https://api.modelink.ai/queue'].includes(baseUrl.replace(/\/$/, ''))
    || !/^openai\/gpt-image-2(?:\.[56]-(?:flare|sunburst))?$/.test(modelId)
    || !isRecord(value) || !isRecord(value.usage) || value.svg_usage !== undefined) {
    return
  }
  const { input_tokens: input, output_tokens: output, total_tokens: total, input_tokens_details: inputDetails, output_tokens_details: outputDetails } = value.usage
  if (!tokenCount(input) || !tokenCount(output) || !tokenCount(total) || total !== input + output
    || !isRecord(inputDetails) || !isRecord(outputDetails)) {
    return
  }
  const { text_tokens: text, image_tokens: image } = inputDetails
  if (!tokenCount(text) || !tokenCount(image) || text + image !== input || outputDetails.image_tokens !== output)
    return
  // Modelink GPT Image list rates, USD per million tokens.
  return imageUsage((text * 5 + image * 8) / 1e6, output * 30 / 1e6, { input, output })
}
