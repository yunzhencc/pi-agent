import type { ImageApi, ImageModel } from '@earendil-works/pi-ai'

export function imageModelsByApi<Api extends ImageApi>(
  provider: string,
  api: Api,
  baseUrl: string,
  models: Record<string, string>,
): Record<string, Record<string, ImageModel<Api>>> {
  const entries = Object.entries(models).map(([id, name]) => [
    `image:${id}`,
    {
      type: 'image',
      id,
      name,
      api,
      provider,
      baseUrl,
      input: ['text', 'image'],
      output: ['image'],
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      },
    } satisfies ImageModel<Api>,
  ])
  return {
    [api]: Object.fromEntries(entries),
  }
}
