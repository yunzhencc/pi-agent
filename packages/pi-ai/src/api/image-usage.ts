import type { AssistantImages, Usage } from '@earendil-works/pi-ai'

export type ImageCostCurrency = 'USD' | 'CNY'

export interface ImageUsage extends Usage {
  cost: Usage['cost'] & {
    /** Currency of all cost fields. Omitted means USD. */
    currency?: ImageCostCurrency
  }
}

export interface ImageGenerationResult extends AssistantImages {
  usage?: ImageUsage
}

export function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function imageUsage(inputCost: number, outputCost: number, { input = 0, output, currency }: { input?: number, output?: number, currency?: ImageCostCurrency } = {}): ImageUsage {
  return {
    input,
    output: output ?? 0,
    cacheRead: 0,
    cacheWrite: 0,
    imageOutput: output,
    totalTokens: input + (output ?? 0),
    cost: {
      input: inputCost,
      output: outputCost,
      cacheRead: 0,
      cacheWrite: 0,
      total: inputCost + outputCost,
      totalFromProvider: false,
      ...(currency === undefined
        ? {}
        : { currency }),
    },
  }
}
