import type { ImageThumbnailSize } from '@/shared/model/image-thumbnail'

export function mediaUrl(sessionId: string, kind: 'image' | 'video', file: string, size?: ImageThumbnailSize): string {
  const params = new URLSearchParams({ sessionId, file })
  if (size)
    params.set('size', String(size))
  return `/api/${kind}s?${params}`
}
