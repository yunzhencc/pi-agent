export const imageThumbnailSizes = [128, 256, 512, 1024, 2048] as const

export type ImageThumbnailSize = typeof imageThumbnailSizes[number]

export function thumbnailName(filename: string, size: ImageThumbnailSize): string {
  return `${filename}.${size}.webp`
}

export function selectThumbnailSize(requested: number): ImageThumbnailSize {
  if (requested > 0)
    return imageThumbnailSizes.find(size => size >= requested) ?? 2048
  return 512
}
