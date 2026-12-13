export async function captureVideoPoster(file: File, signal: AbortSignal): Promise<Blob | null> {
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(2_000),
  ])
  try {
    await new Promise<void>((resolve, reject) => {
      deadline.throwIfAborted()
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
      video.addEventListener('loadeddata', () => resolve(), { once: true })
      video.addEventListener('error', () => reject(video.error), { once: true })
      video.preload = 'auto'
      video.muted = true
      video.playsInline = true
      video.src = url
    })
    const { videoWidth, videoHeight } = video
    if (!videoWidth || !videoHeight)
      return null
    const scale = Math.min(1, 128 / Math.max(videoWidth, videoHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(videoWidth * scale))
    canvas.height = Math.max(1, Math.round(videoHeight * scale))
    const context = canvas.getContext('2d')
    if (!context)
      return null
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/webp'))
  }
  catch {
    return null
  }
  finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
