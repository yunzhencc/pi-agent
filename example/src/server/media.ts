import type { ImageQueueTicket, ImageReference, VideoQueueClient, VideoQueueStatus } from 'pi-ai-adapters'
import type { QiniuGenerateImagesRequest, QiniuKlingO1VideoInput } from 'pi-ai-adapters/qiniu'
import type { VolcengineGenerateImagesRequest, VolcengineVideoInput } from 'pi-ai-adapters/volcengine'
import type { ThreadMediaFile } from './history'
import type { GenerationDetails, GenerationInput, MediaCatalogs, ReferencePosition } from '@/shared/api'
import type { MediaCatalog, ModelSummary } from '@/shared/api/catalogs'
import type { ImageSettings, VideoMode, VideoModelId, VideoSettings } from '@/shared/model'
import type { ImageThumbnailSize } from '@/shared/model/image-thumbnail'
import type { ModelSetting } from '@/shared/model/model-settings'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { createQiniuImageClient, createQiniuImageProvider, createQiniuImageQueueClient, createQiniuVideoClient, qiniuSeedance25FlashModel } from 'pi-ai-adapters/qiniu'
import { createVolcengineImageClient, createVolcengineImageProvider, createVolcengineVideoClient } from 'pi-ai-adapters/volcengine'
import sharp from 'sharp'
import { localVideoSource, maxGenerationReferences, maxReferenceFileBytes, maxSourceVideoBytes, validReferencePositions, validVideoSource } from '@/shared/api'
import { findCatalogModel, modelSelectionKey } from '@/shared/api/catalogs'
import { imageCapabilities, isWanModel, klingImageModel, normalizeImageSettings, normalizeVideoSettings, videoCapabilities, videoModeOptions, videoSubmitRestriction } from '@/shared/model'
import { imageThumbnailSizes, selectThumbnailSize, thumbnailName } from '@/shared/model/image-thumbnail'
import { claimSessionMode, hasImageArtifact, hasPublishedMediaExchange, hasStoredMedia, hasVideoArtifact, isDeletedThread, publishQueuedMediaExchange, saveMediaExchange, saveUploadedMedia, trackThreadRun } from './history'
import { deleteMediaObject, readMediaObject, signModelMediaObject, statMediaObject, writeMediaObject } from './media-storage'
import { readModelProviderCredentials } from './model-provider-config'
import { applyModelSettings } from './model-settings'
import { getMediaFiles } from './storage-config'

const queueImageModels = createQiniuImageProvider().getAllModels?.() ?? []
const seedreamModels = createVolcengineImageProvider({ target: 'modelink' }).getAllModels?.() ?? []
const arkImageModels = createVolcengineImageProvider({ target: 'ark' }).getAllModels?.() ?? []
const qiniuQueueProvider = 'qiniu-queue'
const qiniuVolcengineProvider = 'qiniu-volcengine'
const arkProvider = 'volcengine'

const videoModels = [
  { id: 'alibaba/wan-3.0-prime', name: 'Wan 3.0 Prime' },
  { id: 'alibaba/wan-3.0', name: 'Wan 3.0' },
  { id: qiniuSeedance25FlashModel, name: 'Seedance 2.5 Flash' },
  { id: 'kling-video-o1', name: 'Kling Video O1' },
  { id: 'kling-v2-6', name: 'Kling 2.6 Pro' },
  { id: 'kling-v2-5-turbo', name: 'Kling 2.5 Turbo' },
] as const

function mediaImageCapabilities(model: string, acceptLegacyRatios = false): ReturnType<typeof imageCapabilities> {
  const capabilityId = model.startsWith('doubao-seedream-5-5-')
    ? 'bytedance/doubao-seedream-5.5'
    : model.startsWith('doubao-seedream-')
      ? 'bytedance/doubao-seedream'
      : model
  return imageCapabilities(capabilityId, { acceptLegacyRatios })
}

const mediaModels: MediaCatalogs = {
  image: {
    defaultId: modelSelectionKey({ provider: qiniuQueueProvider, id: 'google/nano-banana-2-lite' }),
    models: [
      ...queueImageModels,
      ...seedreamModels,
      ...arkImageModels,
    ].map(({ id, name, provider }) => ({
      id,
      name,
      provider,
      capabilities: mediaImageCapabilities(id),
    })),
  },
  video: {
    defaultId: modelSelectionKey({ provider: qiniuQueueProvider, id: videoModels[0].id }),
    models: videoModels.map(model => ({ ...model, provider: qiniuQueueProvider })),
  },
}

type MediaKind = 'image' | 'video'

interface MediaConnection {
  apiKey: string
  baseUrl?: string
}

export function getModelSettingsCatalog(): Record<MediaKind, Omit<ModelSetting, 'enabled'>[]> {
  return {
    image: mediaModels.image.models.map(({ id, provider, name }) => ({ provider, modelId: id, name })),
    video: mediaModels.video.models.map(({ id, provider, name }) => ({ provider, modelId: id, name })),
  }
}

function enabledCatalog<Model extends ModelSummary>(
  kind: MediaKind,
  catalog: MediaCatalog<Model>,
  canUse: (model: ModelSummary) => boolean = () => true,
): MediaCatalog<Model> {
  const rows = catalog.models.map(model => ({
    provider: model.provider,
    modelId: model.id,
    name: model.name,
    model,
  }))
  const models = applyModelSettings(kind, rows)
    .filter(({ enabled, model }) => enabled && canUse(model))
    .map(({ model }) => model)
  const defaultId = models.some(model => modelSelectionKey(model) === catalog.defaultId)
    ? catalog.defaultId
    : models[0] && modelSelectionKey(models[0])
  return { models, defaultId }
}

export function getMediaModels(): MediaCatalogs {
  let arkAvailable: boolean
  try {
    arkAvailable = Boolean(mediaConnection(arkProvider))
  }
  catch {
    arkAvailable = false
  }
  return {
    image: enabledCatalog('image', mediaModels.image, model => model.provider !== arkProvider || arkAvailable),
    video: enabledCatalog('video', mediaModels.video),
  }
}

function mediaConnection(provider: string): MediaConnection | undefined {
  const stored = readModelProviderCredentials(provider === arkProvider
    ? 'volcengine'
    : 'qiniu')
  if (stored)
    return stored
  const apiKey = provider === arkProvider
    ? process.env.ARK_API_KEY?.trim() || process.env.VOLCENGINE_API_KEY?.trim()
    : process.env.QINIU_API_KEY?.trim() || (provider === qiniuVolcengineProvider
      ? process.env.MODELINK_API_KEY?.trim()
      : undefined)
  return apiKey
    ? { apiKey }
    : undefined
}

function qiniuEndpoint(baseUrl: string | undefined, path: string): string | undefined {
  if (!baseUrl)
    return
  const base = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')
  return `${base}${path}`
}

const maxVideoBytes = 100 * 1024 * 1024

function uploadedImageFormat(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
    return 'png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff')
    return 'jpeg'
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6)))
    return 'gif'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'webp'
  if (bytes.toString('latin1', 4, 8) === 'ftyp') {
    const boxEnd = Math.min(bytes.readUInt32BE(0), bytes.length)
    for (let offset = 8; offset + 4 <= boxEnd; offset += 4) {
      if (offset !== 12 && ['avif', 'avis'].includes(bytes.toString('latin1', offset, offset + 4)))
        return 'avif'
    }
  }
}

function uploadedVideoFormat(bytes: Buffer): 'mp4' | 'mov' | undefined {
  const brand = bytes.toString('latin1', 8, 12)
  if (bytes.length >= 16 && bytes.toString('latin1', 4, 8) === 'ftyp') {
    if (brand === 'qt  ')
      return 'mov'
    if (/^(?:iso[2-9m]|mp4[12]|avc1|M4V )$/.test(brand))
      return 'mp4'
  }
}

export async function uploadReference(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams
  const threadId = query.get('sessionId')
  const kind = query.get('kind') === 'video'
    ? 'video'
    : 'image'
  const maxBytes = kind === 'video'
    ? maxSourceVideoBytes
    : maxReferenceFileBytes
  const mediaLabel = kind === 'video'
    ? '源视频'
    : '参考图片'
  if (!threadId || !/^[a-z0-9-]{1,64}$/i.test(threadId))
    return Response.json({ error: '无效的会话。' }, { status: 400 })
  if (!request.body || !/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? ''))
    return Response.json({ error: `请选择${mediaLabel}。` }, { status: 400 })

  // Bound the entire multipart body, including requests without Content-Length.
  const maxBody = maxBytes + 64 * 1024
  let received = 0
  const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      if (received > maxBody)
        throw new Error('Upload too large')
      controller.enqueue(chunk)
    },
  }))
  const form = await new Response(body, { headers: request.headers }).formData().catch(() => null)
  const file = form?.get('file')
  if (received > maxBody || (file instanceof Blob && file.size > maxBytes))
    return Response.json({ error: `${mediaLabel}不能超过 ${maxBytes / 1024 / 1024} MB。` }, { status: 413 })
  if (!(file instanceof Blob) || form?.getAll('file').length !== 1)
    return Response.json({ error: `请选择${mediaLabel}。` }, { status: 400 })
  const bytes = Buffer.from(await file.arrayBuffer())
  const format = kind === 'video'
    ? uploadedVideoFormat(bytes)
    : uploadedImageFormat(bytes)
  if (!format) {
    return Response.json({
      error: kind === 'video'
        ? '请选择 MP4 或 MOV 视频。'
        : '请选择 PNG、JPEG、WebP、GIF 或 AVIF 图片。',
    }, { status: 415 })
  }
  if (kind === 'image' && ['video', 'agent'].includes(query.get('mode') ?? '') && !['png', 'jpeg', 'webp'].includes(format))
    return Response.json({ error: '参考图片须为 PNG、JPEG 或 WebP。' }, { status: 415 })

  const poster = kind === 'video'
    ? form.get('poster')
    : null
  return storeUploadedMedia(threadId, kind, format, bytes, poster)
}

async function storeUploadedMedia(threadId: string, kind: MediaKind, format: string, bytes: Buffer, poster: FormDataEntryValue | null): Promise<Response> {
  const filename = `${crypto.randomUUID()}.${format}`
  const preview = kind === 'image'
    ? createImageThumbnail(bytes, 128).catch(() => undefined)
    : readUploadedPoster(poster)
  await writeMediaObject(kind, filename, bytes)
  try {
    saveUploadedMedia(threadId, filename, kind)
  }
  catch (error) {
    await deleteMediaObject(kind, filename)
    if (isDeletedThread(threadId))
      return Response.json({ error: '此对话已删除。' }, { status: 410 })
    throw error
  }
  let thumbnail = await preview
  if (kind === 'video' && thumbnail)
    thumbnail = await saveVideoPoster(filename, thumbnail)
  return Response.json({
    file: filename,
    thumbnail: thumbnail?.toString('base64'),
  })
}

function videoPosterName(filename: string): string {
  return `${filename}.poster.webp`
}

async function readUploadedPoster(poster: FormDataEntryValue | null): Promise<Buffer | undefined> {
  if (!(poster instanceof Blob) || poster.size > 32 * 1024)
    return
  try {
    const bytes = Buffer.from(await poster.arrayBuffer())
    const image = sharp(bytes, { limitInputPixels: 128 * 128 })
    const { width, height, format } = await image.metadata()
    if (!width || !height || width > 128 || height > 128 || (format !== 'webp' && format !== 'png'))
      return
    return await image.webp().toBuffer()
  }
  catch {
    return undefined
  }
}

async function saveVideoPoster(filename: string, poster: Buffer): Promise<Buffer | undefined> {
  const name = videoPosterName(filename)
  try {
    await writeMediaObject('video', name, poster, 'image/webp')
    if (hasStoredMedia('video', filename))
      return poster
    await deleteMediaObject('video', name)
  }
  catch {
    return undefined
  }
}

function mediaFormat(kind: MediaKind, filename: string): string | undefined {
  const format = /^[a-f0-9-]{36}\.(png|jpeg|webp|gif|avif|mp4|mov)$/.exec(filename)?.[1]
  return (kind === 'video') === (format === 'mp4' || format === 'mov')
    ? format
    : undefined
}

function createImageThumbnail(source: Buffer, size: ImageThumbnailSize): Promise<Buffer> {
  return sharp(source).autoOrient().resize({
    width: size,
    height: size,
    fit: 'inside',
    withoutEnlargement: true,
  }).webp().toBuffer()
}

const pendingThumbnails = new Map<string, Promise<void>>()

async function serveThumbnail(filename: string, size: ImageThumbnailSize): Promise<Response> {
  const name = thumbnailName(filename, size)
  const read = (): Promise<Buffer | null> => readMediaObject('image', name).catch(() => null)
  let bytes = await read()
  if (!bytes) {
    let pending = pendingThumbnails.get(name)
    if (!pending) {
      pending = (async () => {
        const source = await readMediaObject('image', filename)
        const thumbnail = await createImageThumbnail(source, size)
        if (hasStoredMedia('image', filename)) {
          await writeMediaObject('image', name, thumbnail)
          if (!hasStoredMedia('image', filename))
            await deleteMediaObject('image', name)
        }
      })().finally(() => pendingThumbnails.delete(name))
      pendingThumbnails.set(name, pending)
    }
    await pending.catch(() => {})
    bytes = await read()
  }
  if (!bytes)
    return new Response(null, { status: 404 })
  return thumbnailResponse(bytes)
}

function thumbnailResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/webp',
      'Content-Length': String(bytes.length),
      'Cache-Control': 'private, no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function removeThreadMedia(files: ThreadMediaFile[]): Promise<void> {
  await Promise.allSettled(files.flatMap(({ kind, filename }) => {
    if (kind === 'document') {
      return /^[0-9a-f-]{36}$/i.test(filename)
        ? [
            deleteMediaObject(kind, filename),
          ]
        : []
    }
    if (!mediaFormat(kind, filename))
      return []
    const names = kind === 'image'
      ? [
          filename,
          ...imageThumbnailSizes.map(size => thumbnailName(filename, size)),
          `${filename}.chip.webp`,
          `${filename}.preview.webp`,
        ]
      : [
          filename,
          videoPosterName(filename),
        ]
    return names.map(name => deleteMediaObject(kind, name))
  }))
}

function requestedThumbnail(kind: MediaKind, params: URLSearchParams): ImageThumbnailSize | null | undefined {
  if (kind !== 'image')
    return
  if (params.has('size')) {
    const size = Number(params.get('size'))
    return Number.isSafeInteger(size)
      ? selectThumbnailSize(size)
      : null
  }
  switch (params.get('variant')) {
    case 'chip': return 128
    case 'preview': return 512
  }
}

async function serveVideoPoster(filename: string): Promise<Response> {
  const poster = await readMediaObject('video', videoPosterName(filename)).catch(() => null)
  return poster
    ? thumbnailResponse(poster)
    : new Response(null, { status: 404 })
}

const mimeSubtypes: Partial<Record<string, string>> = { mov: 'quicktime' }

export async function serveMedia(request: Request, kind: MediaKind = 'image'): Promise<Response> {
  const params = new URL(request.url).searchParams
  const filename = params.get('file') ?? ''
  const format = mediaFormat(kind, filename)
  const threadId = params.get('sessionId')
  if (!format || !threadId || !(kind === 'image'
    ? hasImageArtifact(threadId, filename)
    : hasVideoArtifact(threadId, filename))) {
    return new Response(null, { status: 404 })
  }
  if (kind === 'video' && params.get('variant') === 'poster')
    return serveVideoPoster(filename)
  const thumbnail = requestedThumbnail(kind, params)
  if (thumbnail === null)
    return new Response(null, { status: 400 })
  if (thumbnail)
    return serveThumbnail(filename, thumbnail)
  const headers = new Headers({
    'Content-Type': `${kind}/${mimeSubtypes[format] ?? format}`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
  const range = request.headers.get('range')
  if (kind !== 'video' || !range) {
    const file = await readMediaObject(kind, filename).catch(() => null)
    if (!file)
      return new Response(null, { status: 404 })
    headers.set('Content-Length', String(file.length))
    return new Response(new Uint8Array(file), { headers })
  }

  const metadata = await statMediaObject(kind, filename).catch(() => null)
  if (!metadata)
    return new Response(null, { status: 404 })
  const { size } = metadata
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  const first = match?.[1]
  const last = match?.[2]
  const start = first
    ? Number(first)
    : Math.max(0, size - Number(last))
  const end = first && last
    ? Math.min(size - 1, Number(last))
    : size - 1
  if (!match || (!first && !last) || !Number.isSafeInteger(start) || start > end) {
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  headers.set('Content-Length', String(end - start + 1))
  const bytes = await readMediaObject(kind, filename, { start, end })
  return new Response(new Uint8Array(bytes), { status: 206, headers })
}

interface ResolvedReference {
  filename: string
  data: string
  mimeType: string
}

export async function resolveReferences(threadId: string, input: unknown, video = false, imageLimit = maxGenerationReferences): Promise<ResolvedReference[]> {
  if (input === undefined)
    return []
  if (!Array.isArray(input) || input.length > imageLimit)
    throw new Error(`最多引用 ${imageLimit} 张图片。`)

  const references: ResolvedReference[] = []
  for (const filename of new Set(input)) {
    const format = typeof filename === 'string' && /^[a-f0-9-]{36}\.(png|jpeg|webp|gif|avif)$/.exec(filename)?.[1]
    if (!format || !hasImageArtifact(threadId, filename))
      throw new Error('找不到此会话中的参考图片。')
    if (video && !['png', 'jpeg', 'webp'].includes(format))
      throw new Error('参考图片须为 PNG、JPEG 或 WebP。')
    const bytes = await readMediaObject('image', filename)
    references.push({
      filename,
      data: bytes.toString('base64'),
      mimeType: `image/${format}`,
    })
  }
  return references
}

interface VideoSource {
  model: VideoModelId
  mode: VideoMode
  sources: string[]
  urls: string[]
}

function klingO1Input(settings: VideoSettings, prompt: string, images: string[], video: VideoSource): QiniuKlingO1VideoInput {
  const duration = settings.duration as 5 | 10
  const aspectRatio = settings.aspectRatio as '16:9' | '9:16' | '1:1'
  switch (video.mode) {
    case 'image':
    case 'start-end':
      return {
        type: 'image',
        prompt,
        duration,
        imageUrl: images[0]!,
        tailImageUrl: images[1],
      }
    case 'reference':
      return video.urls[0]
        ? {
            type: 'video-reference',
            prompt,
            duration,
            aspectRatio,
            videoUrl: video.urls[0],
            imageUrls: images.length ? images : undefined,
          }
        : {
            type: 'reference',
            prompt,
            duration,
            aspectRatio,
            imageUrls: images,
          }
    case 'edit':
      return {
        type: 'video-edit',
        prompt,
        videoUrl: video.urls[0]!,
        imageUrls: images.length ? images : undefined,
      }
    case 'text':
      return {
        type: 'text',
        prompt,
        duration,
        aspectRatio,
      }
    case 'image-reference':
    case 'extend':
      throw new Error(`Kling O1 does not support mode ${video.mode}`)
  }
}

async function submitSeedanceFlash(prompt: string, settings: VideoSettings, references: ResolvedReference[], connection: MediaConnection, signal: AbortSignal, video: VideoSource): Promise<QueuedVideoTicket> {
  const images = references.map(({ data, mimeType }) => `data:${mimeType};base64,${data}`)
  const { aspectRatio, duration, resolution, audio } = settings
  const options = {
    prompt,
    duration,
    resolution: resolution === '480P'
      ? '480p' as const
      : '720p' as const,
    generateAudio: audio,
  }
  const submitOptions = { signal }
  if (video.mode === 'edit' || video.mode === 'extend') {
    const client = seedanceEditClient(connection)
    const ticket = await client.submit({
      ...options,
      type: 'reference',
      taskType: video.mode,
      duration: video.mode === 'edit'
        ? -1
        : duration,
      aspectRatio: 'adaptive',
      media: [
        ...images.map(url => ({ type: 'image' as const, url })),
        ...video.urls.map(url => ({ type: 'video' as const, url })),
      ],
    }, submitOptions)
    return { protocol: 'seedance-edit', ticket }
  }
  const client = createQiniuVideoClient({ ...connection, model: qiniuSeedance25FlashModel })
  const ratio = aspectRatio === 'adaptive'
    ? 'auto'
    : aspectRatio
  const ticket = video.mode === 'image' || video.mode === 'start-end'
    ? await client.submit({
        ...options,
        type: 'image',
        imageUrl: images[0]!,
        tailImageUrl: images[1],
      }, submitOptions)
    : video.mode === 'reference' || video.mode === 'image-reference'
      ? await client.submit({
          ...options,
          type: 'reference',
          aspectRatio: ratio,
          imageUrls: images.length ? images : undefined,
          videoUrls: video.mode === 'reference' && video.urls.length
            ? video.urls
            : undefined,
        }, submitOptions)
      : await client.submit({ ...options, type: 'text', aspectRatio: ratio }, submitOptions)
  return { protocol: 'video', ticket }
}

type QueuedVideoTicket
  = { protocol: 'seedance-edit', ticket: { requestId: string } }
    | { protocol: 'video', ticket: ImageQueueTicket }

function seedanceEditClient(connection: MediaConnection): VideoQueueClient<VolcengineVideoInput> {
  return createVolcengineVideoClient({
    apiKey: connection.apiKey,
    endpoint: qiniuEndpoint(connection.baseUrl, '/v3/contents/generations/tasks')
      ?? 'https://api.qnaigc.com/v3/contents/generations/tasks',
    model: qiniuSeedance25FlashModel,
  })
}

function queuedVideoClient(model: VideoModelId, connection: MediaConnection): Pick<VideoQueueClient<never, ImageQueueTicket>, 'getStatus' | 'getResult' | 'waitForResult'> {
  if (isWanModel(model))
    return createQiniuVideoClient({ ...connection, model })
  if (model === qiniuSeedance25FlashModel)
    return createQiniuVideoClient({ ...connection, model })
  if (model === 'kling-video-o1')
    return createQiniuVideoClient({ ...connection, model })
  if (model === 'kling-v2-6')
    return createQiniuVideoClient({ ...connection, model })
  return createQiniuVideoClient(connection)
}

async function submitVideo(model: VideoModelId, prompt: string, settings: VideoSettings, references: ResolvedReference[], connection: MediaConnection, signal: AbortSignal, video: VideoSource): Promise<QueuedVideoTicket> {
  if (model === qiniuSeedance25FlashModel)
    return submitSeedanceFlash(prompt, settings, references, connection, signal, video)
  if (isWanModel(model)) {
    const client = createQiniuVideoClient({ ...connection, model })
    const { aspectRatio, resolution, duration, audio } = settings
    const options = {
      prompt,
      aspectRatio,
      resolution,
      duration,
      audio,
    }
    const ticket = await client.submit(references.length
      ? {
          ...options,
          type: 'reference',
          media: references.map(({ data, mimeType }) => ({ type: 'reference_image', url: `data:${mimeType};base64,${data}` })),
        }
      : { ...options, type: 'text' }, { signal })
    return { protocol: 'video', ticket }
  }

  if (model === 'kling-video-o1') {
    const client = createQiniuVideoClient({ ...connection, model })
    const images = references.map(({ data, mimeType }) => `data:${mimeType};base64,${data}`)
    const ticket = await client.submit(klingO1Input(settings, prompt, images, video), { signal })
    return { protocol: 'video', ticket }
  }

  const client = model === 'kling-v2-6'
    ? createQiniuVideoClient({ ...connection, model })
    : createQiniuVideoClient(connection)
  const ticket = await client.submit({
    type: 'text',
    prompt,
    aspectRatio: settings.aspectRatio as '16:9' | '9:16' | '1:1',
    duration: settings.duration as 5 | 10,
    ...(model === 'kling-v2-6' && { generateAudio: settings.audio }),
  }, { signal })
  return { protocol: 'video', ticket }
}

async function videoResultUrl(model: VideoModelId, prompt: string, settings: VideoSettings, references: ResolvedReference[], connection: MediaConnection, signal: AbortSignal, video: VideoSource): Promise<string> {
  const ticket = await submitVideo(model, prompt, settings, references, connection, signal, video)
  const waitOptions = { signal, timeoutMs: 600_000 }
  const result = ticket.protocol === 'seedance-edit'
    ? await seedanceEditClient(connection).waitForResult(ticket.ticket, waitOptions)
    : await queuedVideoClient(model, connection).waitForResult(ticket.ticket, waitOptions)
  return result.url
}

async function saveVideo(filename: string, url: string, signal: AbortSignal): Promise<void> {
  const download = new URL(url)
  if (download.origin !== 'https://aitoken-video.qnaigc.com' || download.username || download.password)
    throw new Error('Unexpected video origin')

  const response = await fetch(download, { signal, redirect: 'error' })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxVideoBytes)
    throw new Error('Video download failed')

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  try {
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      size += value.byteLength
      if (size > maxVideoBytes)
        throw new Error('Video exceeds the size limit')
      chunks.push(value)
    }
    const bytes = Buffer.concat(chunks, size)
    if (size < 8 || bytes.toString('ascii', 4, 8) !== 'ftyp')
      throw new Error('Expected an MP4 video')
    await writeMediaObject('video', filename, bytes)
  }
  finally {
    await reader.cancel().catch(() => {})
  }
}

function seedreamSize({ size, aspectRatio }: ImageSettings): string {
  if (aspectRatio === 'auto')
    return size
  const [width, height] = aspectRatio.split(':').map(Number)
  const edge = Number.parseFloat(size) * 1024
  const scale = edge / Math.sqrt(width * height)
  return `${Math.round(width * scale)}x${Math.round(height * scale)}`
}

async function imageRequest(model: ModelSummary, prompt: string, settings: ImageSettings, sources: ResolvedReference[]): Promise<QiniuGenerateImagesRequest & VolcengineGenerateImagesRequest> {
  const kling = model.id === klingImageModel
  const references: ImageReference[] = kling
    ? await Promise.all(sources.map(async ({ filename }) => ({ url: await signModelMediaObject('image', filename) })))
    : sources.map(({ data, mimeType }) => ({ data, mimeType }))
  const seedream = model.provider === arkProvider || model.provider === qiniuVolcengineProvider
  return {
    model: model.id,
    prompt,
    ...(references.length && { references }),
    ...(kling && {
      kling: { mode: settings.generationMode ?? 'single', count: settings.count },
    }),
    size: seedream
      ? seedreamSize(settings)
      : settings.size,
    ...(seedream && settings.background !== undefined && { background: settings.background }),
    ...(seedream || settings.aspectRatio === 'auto'
      ? {}
      : { aspectRatio: settings.aspectRatio }),
  }
}

async function generateImages(model: ModelSummary, prompt: string, settings: ImageSettings, sources: ResolvedReference[], connection: MediaConnection, signal: AbortSignal, sequential = false): Promise<{ format: string, data: string }[]> {
  const direct = model.provider === arkProvider
  const seedream = direct || model.provider === qiniuVolcengineProvider
  const endpoint = direct
    ? connection.baseUrl && `${connection.baseUrl.replace(/\/+$/, '')}/images/generations`
    : qiniuEndpoint(connection.baseUrl, '/volcengine/v3/images/generations')
  const client = seedream
    ? createVolcengineImageClient({
        apiKey: connection.apiKey,
        target: direct ? 'ark' : 'modelink',
        ...(endpoint && { endpoint }),
      })
    : createQiniuImageClient(connection)
  const request = await imageRequest(model, prompt, settings, sources)
  const count = model.id === klingImageModel
    ? 1
    : settings.count
  const requests: Promise<Awaited<ReturnType<typeof client.generateImages>> | undefined>[] = []
  for (let index = 0; index < count; index++) {
    signal.throwIfAborted()
    const pending = client.generateImages(request, { signal }).catch(() => undefined)
    if (sequential)
      await pending
    requests.push(pending)
  }
  return (await Promise.all(requests)).flatMap((result) => {
    if (result?.stopReason !== 'stop')
      return []
    const images = result.output.filter(item => item.type === 'image')
    return (model.id === klingImageModel
      ? images
      : images.slice(0, 1)).flatMap(({ data, mimeType }) => {
      const format = /^image\/(png|jpeg|webp|gif|avif)$/.exec(mimeType)?.[1]
      return data && format
        ? [
            { data, format },
          ]
        : []
    })
  })
}

function readSettings<Settings extends ImageSettings | VideoSettings>(
  input: unknown,
  normalize: (input: Partial<Record<keyof Settings, unknown>>) => Settings,
): Settings | undefined {
  if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input)))
    return
  const supplied = (input ?? {}) as Partial<Record<keyof Settings, unknown>>
  const settings = normalize(supplied)
  if (Object.entries(supplied).every(([key, value]) => Object.hasOwn(settings, key) && settings[key as keyof Settings] === value))
    return settings
}

async function resolveGenerationReferences(threadId: string, input: unknown, videoModel: VideoModelId | undefined): Promise<ResolvedReference[] | Response> {
  try {
    return await resolveReferences(threadId, input, videoModel !== undefined, videoModel
      ? videoCapabilities(videoModel).maxImageReferences
      : undefined)
  }
  catch (error) {
    return Response.json({
      error: error instanceof Error && !('code' in error)
        ? error.message
        : '无法读取参考图片。',
    }, { status: 400 })
  }
}

function requestedVideoSources(input: { sourceVideo?: unknown, sourceVideos?: unknown }): unknown {
  if (input.sourceVideos !== undefined)
    return input.sourceVideos
  return input.sourceVideo === undefined
    ? []
    : [input.sourceVideo]
}

async function resolveVideoSource(threadId: string, model: VideoModelId | undefined, input: { videoMode?: unknown, sourceVideo?: unknown, sourceVideos?: unknown }, references: ResolvedReference[], prompt: string): Promise<VideoSource | Response | undefined> {
  if (!model)
    return
  const sources = requestedVideoSources(input)
  if (!Array.isArray(sources) || !sources.every(validVideoSource))
    return Response.json({ error: '无效的视频附件。' }, { status: 400 })
  const { maxVideoReferences } = videoCapabilities(model)
  if (sources.length > maxVideoReferences)
    return Response.json({ error: `所选模型最多接受 ${maxVideoReferences} 段视频。` }, { status: 400 })
  const mode = input.videoMode === undefined
    ? (references.length || sources.length
        ? 'reference'
        : 'text')
    : input.videoMode
  const option = videoModeOptions(model, references.length, sources.length).find(option => option.mode === mode)
  if (!option || option.reason)
    return Response.json({ error: option?.reason ?? '所选模型不支持此视频模式。' }, { status: 400 })

  const restriction = videoSubmitRestriction(option.mode, sources.length)
  if (restriction)
    return Response.json({ error: restriction }, { status: 400 })

  const urls: string[] = []
  const ignoreVideos = model === qiniuSeedance25FlashModel
    && (mode === 'image' || mode === 'start-end' || mode === 'image-reference')
  for (const source of ignoreVideos
    ? []
    : sources) {
    const url = await sourceVideoUrl(threadId, source, model === qiniuSeedance25FlashModel)
    if (url instanceof Response)
      return url
    urls.push(url)
  }
  const bytes = references.reduce((total, reference) => total + reference.data.length + 64, Buffer.byteLength(JSON.stringify(prompt)))
  if ((model === 'kling-video-o1' || model === qiniuSeedance25FlashModel) && bytes + urls.reduce((total, url) => total + url.length, 0) > 9_990_000)
    return Response.json({ error: '所选模型请求上限为 10 MB，请缩小素材或使用公网视频链接。' }, { status: 400 })
  return {
    model,
    mode: option.mode,
    sources,
    urls,
  }
}

async function sourceVideoUrl(threadId: string, source: string, requiresUrl: boolean): Promise<string | Response> {
  const format = localVideoSource.exec(source)?.[1]
  if (!format)
    return source
  const metadata = hasVideoArtifact(threadId, source) && await statMediaObject('video', source).catch(() => undefined)
  if (!metadata)
    return Response.json({ error: '找不到此会话中的源视频。' }, { status: 400 })
  if (requiresUrl)
    return signModelMediaObject('video', source).catch(() => Response.json({ error: '无法生成私有源视频的临时链接。' }, { status: 400 }))
  if (metadata.size > maxSourceVideoBytes)
    return Response.json({ error: '本地源视频不能超过 7 MB。请压缩视频或使用公网视频链接。' }, { status: 400 })
  const file = await readMediaObject('video', source).catch(() => undefined)
  if (!file)
    return Response.json({ error: '无法读取源视频。' }, { status: 400 })
  return `data:video/${format === 'mov'
    ? 'quicktime'
    : 'mp4'};base64,${file.toString('base64')}`
}

function mediaTarget(kind: MediaKind, input: { model?: unknown, provider?: unknown }): { model: ModelSummary & { provider: string }, connection: MediaConnection } | Response {
  const catalog = kind === 'video'
    ? enabledCatalog(kind, mediaModels.video)
    : enabledCatalog(kind, mediaModels.image)
  const { provider, model: id } = input
  const model = provider !== undefined
    ? catalog.models.find(item => item.id === id && item.provider === provider)
    : findCatalogModel<ModelSummary & { provider: string }>(
        catalog.models.filter(item => item.provider !== arkProvider),
        typeof id === 'string'
          ? id
          : id === undefined
            ? catalog.defaultId
            : undefined,
      )
  if (!model) {
    const label = kind === 'image'
      ? '图片'
      : '视频'
    return Response.json({ error: `所选${label}模型不可用。` }, { status: 400 })
  }

  let connection: MediaConnection | undefined
  try {
    connection = mediaConnection(model.provider)
  }
  catch {
    return Response.json({ error: '无法读取所选渠道的连接配置。' }, { status: 503 })
  }
  if (!connection) {
    const error = model.provider === arkProvider
      ? '请先配置火山方舟。'
      : '请先为创作台配置七牛云或 QINIU_API_KEY。'
    return Response.json({ error }, { status: 503 })
  }
  return { model, connection }
}

interface ValidatedMedia {
  threadId: string
  label: string
  model: ModelSummary & { provider: string }
  prompt: string
  connection: MediaConnection
  settings: ImageSettings | VideoSettings
  references: ResolvedReference[]
  positions?: ReferencePosition[]
  video?: VideoSource
  provider?: string
}

async function validateMedia(request: Request, kind: MediaKind): Promise<ValidatedMedia | Response> {
  const label = kind === 'image'
    ? '图片'
    : '视频'
  const threadId = new URL(request.url).searchParams.get('sessionId')
  const input = await request.json().catch(() => null)
  const prompt = typeof input?.prompt === 'string'
    ? input.prompt.trim()
    : ''
  if (!threadId || !/^[a-z0-9-]{1,64}$/i.test(threadId) || !prompt || prompt.length > 100_000)
    return Response.json({ error: `请输入有效的${label}提示词。` }, { status: 400 })

  const target = mediaTarget(kind, input)
  if (target instanceof Response)
    return target
  const { model, connection } = target

  const videoModel = kind === 'video'
    ? videoModels.find(item => item.id === model.id)
    : undefined
  const settings = videoModel
    ? readSettings(input?.settings, (supplied: Partial<Record<keyof VideoSettings, unknown>>) => normalizeVideoSettings(videoModel.id, supplied))
    : readSettings(input?.settings, (supplied: Partial<Record<keyof ImageSettings, unknown>>) => normalizeImageSettings(mediaImageCapabilities(model.id, true), supplied))
  if (!settings)
    return Response.json({ error: `所选模型不支持这些${label}参数。` }, { status: 400 })

  const references = await resolveGenerationReferences(threadId, input?.references, videoModel?.id)
  if (references instanceof Response)
    return references
  const positions: unknown = input?.referencePositions
  if (positions !== undefined && !validReferencePositions(prompt, references.map(reference => reference.filename), positions))
    return Response.json({ error: '参考图在提示词中的位置无效。' }, { status: 400 })
  const video = await resolveVideoSource(threadId, videoModel?.id, input, references, prompt)
  if (video instanceof Response)
    return video
  return {
    threadId,
    label,
    model,
    prompt,
    connection,
    settings,
    references,
    positions,
    video,
    provider: typeof input.provider === 'string'
      ? input.provider
      : undefined,
  }
}

export async function generateMedia(request: Request, kind: MediaKind = 'image'): Promise<Response> {
  const validated = await validateMedia(request, kind)
  if (validated instanceof Response)
    return validated
  const { threadId, label, model, prompt, connection, settings, references, positions, video, provider } = validated
  if (!claimSessionMode(threadId, kind))
    return Response.json({ error: '此对话当前无法使用该生成模式。' }, { status: 409 })
  const finish = trackThreadRun(threadId)
  try {
    return await generateExchange(request, threadId, kind, label, model, prompt, connection, settings, references, positions, video, provider)
  }
  finally {
    finish()
  }
}

async function generateVideos(model: VideoModelId, prompt: string, settings: VideoSettings, references: ResolvedReference[], connection: MediaConnection, signal: AbortSignal, video: VideoSource, referencePositions: ReferencePosition[] = []): Promise<string[]> {
  const videoPrompt = model === 'kling-video-o1'
    ? klingO1ReferencePrompt(prompt, referencePositions)
    : prompt
  const results = await Promise.allSettled(Array.from({ length: settings.count }, async () => {
    const filename = `${crypto.randomUUID()}.mp4`
    const url = await videoResultUrl(model, videoPrompt, settings, references, connection, signal, video)
    await saveVideo(filename, url, signal)
    return filename
  }))
  return results.flatMap(result => result.status === 'fulfilled'
    ? [result.value]
    : [])
}

function klingO1ReferencePrompt(prompt: string, positions: ReferencePosition[]): string {
  let result = prompt
  for (const { offset, referenceIndex } of [...positions].sort((first, second) => second.offset - first.offset)) {
    const label = `图片${referenceIndex + 1}`
    result = `${result.slice(0, offset)}@Image${referenceIndex + 1}${result.slice(offset + label.length)}`
  }
  return result
}

function savedVideoSources(sources: string[] = []): { sourceVideo?: string, sourceVideos?: string[] } {
  if (sources.length === 1)
    return { sourceVideo: sources[0] }
  return sources.length > 1
    ? { sourceVideos: sources }
    : {}
}

function generationDetails(
  kind: MediaKind,
  model: ModelSummary,
  prompt: string,
  settings: ImageSettings | VideoSettings,
  references: ResolvedReference[],
  referencePositions?: ReferencePosition[],
  video?: VideoSource,
  provider?: string,
): GenerationDetails {
  const common = { model: model.id, provider, prompt }
  const input: GenerationInput = kind === 'video'
    ? {
        mode: kind,
        ...common,
        settings: settings as VideoSettings,
        videoMode: video?.mode,
        ...savedVideoSources(video?.sources),
      }
    : { mode: kind, ...common, settings: settings as ImageSettings }
  if (references.length)
    input.references = references.map(reference => reference.filename)
  if (referencePositions?.length)
    input.referencePositions = referencePositions
  return { input, modelName: model.name }
}

async function generateExchange(
  request: Request,
  threadId: string,
  kind: MediaKind,
  label: string,
  model: ModelSummary,
  prompt: string,
  connection: MediaConnection,
  settings: ImageSettings | VideoSettings,
  references: ResolvedReference[],
  referencePositions?: ReferencePosition[],
  video?: VideoSource,
  provider?: string,
): Promise<Response> {
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(kind === 'video'
      ? 660_000
      : 180_000),
  ])
  const files: string[] = []
  try {
    if (video) {
      files.push(...await generateVideos(video.model, prompt, settings as VideoSettings, references, connection, signal, video, referencePositions))
    }
    else {
      for (const image of await generateImages(model, prompt, settings as ImageSettings, references, connection, signal)) {
        const filename = `${crypto.randomUUID()}.${image.format}`
        files.push(filename)
        await writeMediaObject(kind, filename, Buffer.from(image.data, 'base64'))
      }
    }
    if (!files.length)
      throw new Error('No output')
    const user = {
      id: crypto.randomUUID(),
      role: 'user',
      content: prompt,
    } as const
    const [assistant, ...additional] = files.map(filename => ({
      id: filename.slice(0, 36),
      role: 'assistant' as const,
      content: '',
      [kind]: filename,
    }))
    const generation = generationDetails(kind, model, prompt, settings, references, referencePositions, video, provider)
    saveMediaExchange(threadId, { ...user, generation }, assistant, ...additional)
    const unit = { image: '张图片', video: '段视频' }[kind]
    const additionalKey = { image: 'additionalImages', video: 'additionalVideos' }[kind]
    const warning = files.length < settings.count
      ? `已生成 ${files.length}/${settings.count} ${unit}，其余生成失败。`
      : undefined
    return Response.json({
      user,
      assistant,
      generation,
      ...(additional.length && { [additionalKey]: additional }),
      ...(warning && { warning }),
    })
  }
  catch {
    await Promise.allSettled(files.map(filename => deleteMediaObject(kind, filename)))
    if (isDeletedThread(threadId))
      return Response.json({ error: '此对话已删除。' }, { status: 410 })
    return Response.json({ error: `${label}生成失败，请重试。` }, { status: 502 })
  }
}

type ProviderTicket = QueuedVideoTicket | { protocol: 'image', ticket: ImageQueueTicket }

export interface QueuedMediaPayload {
  generation: GenerationDetails
  submittedCount?: number
  pending?: ProviderTicket[]
  completed?: ProviderTicket[]
  deliveryAttempts?: number
  pollDeadline?: number
}

type MediaStage = 'sync' | 'submit' | 'poll' | 'deliver'

type MediaTransition
  = { stage: MediaStage, payload: QueuedMediaPayload, delayMs?: number }
    | { status: 'succeeded', result?: { warning?: string } }
    | { status: 'unknown' | 'failed', error: string }

type WithMediaLease = <T>(action: () => T) => Promise<T>

interface QueuedMediaTask {
  id: string
  threadId: string
  stage: MediaStage
  payload: unknown
}

export async function prepareQueuedMedia(request: Request, kind: MediaKind = 'image'): Promise<Response | { threadId: string, stage: 'sync' | 'submit', payload: QueuedMediaPayload }> {
  const validated = await validateMedia(request, kind)
  if (validated instanceof Response)
    return validated
  try {
    getMediaFiles()
  }
  catch {
    return Response.json({ error: '请先配置可用的素材存储。' }, { status: 503 })
  }
  const { threadId, model, prompt, settings, references, positions, video } = validated
  const generation = generationDetails(kind, model, prompt, settings, references, positions, video, model.provider)
  return {
    threadId,
    stage: kind === 'video' || model.provider === qiniuQueueProvider
      ? 'submit'
      : 'sync',
    payload: { generation },
  }
}

function mediaRequestCount(input: GenerationInput): number {
  return input.model === klingImageModel
    ? 1
    : input.settings.count
}

async function submitMediaTicket(input: GenerationInput, threadId: string, connection: MediaConnection, signal: AbortSignal): Promise<ProviderTicket | Response> {
  if (input.mode === 'image') {
    const references = await resolveReferences(threadId, input.references)
    const request = await imageRequest({ id: input.model, name: input.model, provider: input.provider }, input.prompt, input.settings, references)
    return submitImageTicket(connection, input.model, request, signal)
  }
  const model = videoModels.find(item => item.id === input.model)?.id
  if (!model)
    throw new Error('所选视频模型不可用。')
  const references = await resolveReferences(threadId, input.references, true, videoCapabilities(model).maxImageReferences)
  const video = await resolveVideoSource(threadId, model, input, references, input.prompt)
  if (video instanceof Response)
    return video
  if (!video)
    throw new Error('所选视频模式不可用。')
  const prompt = model === 'kling-video-o1'
    ? klingO1ReferencePrompt(input.prompt, input.referencePositions ?? [])
    : input.prompt
  return submitVideo(model, prompt, input.settings, references, connection, signal, video)
}

async function submitImageTicket(connection: MediaConnection, model: string, request: Awaited<ReturnType<typeof imageRequest>>, signal: AbortSignal): Promise<ProviderTicket> {
  return {
    protocol: 'image',
    ticket: await createQiniuImageQueueClient(connection, model).submit(request, signal),
  }
}

function readProviderStatus(input: GenerationInput, connection: MediaConnection, item: ProviderTicket, signal: AbortSignal): Promise<VideoQueueStatus> {
  if (item.protocol === 'image')
    return createQiniuImageQueueClient(connection, input.model).getStatus(item.ticket, signal)
  if (item.protocol === 'seedance-edit')
    return seedanceEditClient(connection).getStatus(item.ticket, signal)
  return queuedVideoClient(input.model as VideoModelId, connection).getStatus(item.ticket, signal)
}

const pollIntervalMs = 2000

async function pollMediaTickets(payload: QueuedMediaPayload, connection: MediaConnection, signal: AbortSignal): Promise<MediaTransition> {
  const completed = [
    ...(payload.completed ?? []),
  ]
  const [item, ...pending] = payload.pending ?? []
  const timedOut = Date.now() >= (payload.pollDeadline ?? 0)
  if (!item || timedOut) {
    return completed.length
      ? {
          stage: 'deliver',
          payload: { ...payload, pending: [], completed },
        }
      : {
          status: 'failed',
          error: timedOut ? '生成超时。' : '供应商未生成可交付的结果。',
        }
  }
  try {
    const status = await readProviderStatus(payload.generation.input, connection, item, signal)
    if (status === 'completed')
      completed.push(item)
    if (status === 'queued' || status === 'running')
      pending.push(item)
  }
  catch {
    signal.throwIfAborted()
    pending.push(item)
  }
  if (pending.length) {
    return {
      stage: 'poll',
      payload: { ...payload, pending, completed },
      delayMs: pollIntervalMs,
    }
  }
  return completed.length
    ? {
        stage: 'deliver',
        payload: { ...payload, pending, completed },
      }
    : { status: 'failed', error: '供应商未生成可交付的结果。' }
}

async function storeProviderResult(input: GenerationInput, connection: MediaConnection, item: ProviderTicket, signal: AbortSignal, files: string[]): Promise<void> {
  if (item.protocol === 'image') {
    const client = createQiniuImageQueueClient(connection, input.model)
    const urls = await client.getResult(item.ticket, signal)
    for (const url of input.model === klingImageModel
      ? urls
      : urls.slice(0, 1)) {
      const { mimeType, data } = await client.downloadImage(url, signal)
      await storeGeneratedImage(mimeType.split('/')[1], data, files)
    }
    return
  }
  const result = item.protocol === 'seedance-edit'
    ? await seedanceEditClient(connection).getResult(item.ticket, signal)
    : await queuedVideoClient(input.model as VideoModelId, connection).getResult(item.ticket, signal)
  const filename = `${crypto.randomUUID()}.mp4`
  await saveVideo(filename, result.url, signal)
  files.push(filename)
}

async function storeGeneratedImage(format: string, data: string, files: string[]): Promise<void> {
  const filename = `${crypto.randomUUID()}.${format}`
  await writeMediaObject('image', filename, Buffer.from(data, 'base64'))
  files.push(filename)
}

async function publishMediaTask(
  task: QueuedMediaTask,
  generation: GenerationDetails,
  signal: AbortSignal,
  withLease: WithMediaLease,
  storeOutputs: (files: string[]) => Promise<void>,
): Promise<Extract<MediaTransition, { status: string }>> {
  const { input } = generation
  const files: string[] = []
  let published = false
  try {
    await storeOutputs(files)
    signal.throwIfAborted()
    if (!files.length)
      return { status: 'failed', error: '未生成可保存的素材，请重试。' }
    const artifacts = files.map(filename => ({
      id: filename.slice(0, 36),
      role: 'assistant' as const,
      content: '',
      [input.mode]: filename,
    }))
    await withLease(() => {
      published = publishQueuedMediaExchange(
        task.threadId,
        {
          id: task.id,
          role: 'user',
          content: input.prompt,
          generation,
        },
        artifacts,
        () => signal.throwIfAborted(),
      )
    })
    const unit = input.mode === 'image'
      ? '张图片'
      : '段视频'
    return published && files.length < input.settings.count
      ? {
          status: 'succeeded',
          result: { warning: `已生成 ${files.length}/${input.settings.count} ${unit}，其余生成失败。` },
        }
      : { status: 'succeeded' }
  }
  finally {
    if (!published)
      await Promise.allSettled(files.map(filename => deleteMediaObject(input.mode, filename)))
  }
}

export function hasPublishedQueuedMedia(task: Pick<QueuedMediaTask, 'threadId' | 'id'>): boolean {
  return hasPublishedMediaExchange(task.threadId, task.id)
}

async function advanceMediaSubmit(payload: QueuedMediaPayload, threadId: string, connection: MediaConnection, signal: AbortSignal): Promise<MediaTransition> {
  const { input } = payload.generation
  const submittedCount = (payload.submittedCount ?? 0) + 1
  const ticket = await submitMediaTicket(input, threadId, connection, signal).catch(() => undefined)
  if (!ticket)
    return { status: 'unknown', error: '无法确认供应商是否收到请求，请核实后再重试。' }
  if (ticket instanceof Response)
    return { status: 'failed', error: '无法读取待生成的素材，请检查后重试。' }
  const next = {
    ...payload,
    submittedCount,
    pending: [
      ...(payload.pending ?? []),
      ticket,
    ],
    pollDeadline: payload.pollDeadline ?? Date.now() + (input.mode === 'video'
      ? 600_000
      : 180_000),
  }
  return submittedCount < mediaRequestCount(input)
    ? { stage: 'submit', payload: next }
    : { stage: 'poll', payload: next }
}

export async function executeQueuedMedia(task: QueuedMediaTask, workerSignal: AbortSignal, withLease: WithMediaLease): Promise<MediaTransition> {
  const payload = task.payload as QueuedMediaPayload
  const { generation } = payload
  const { input } = generation
  if (hasPublishedQueuedMedia(task))
    return { status: 'succeeded' }
  if (isDeletedThread(task.threadId))
    return { status: 'failed', error: '此对话已删除。' }
  const connection = mediaConnection(input.provider ?? qiniuQueueProvider)
  if (!connection)
    return { status: 'failed', error: '所选渠道的连接配置不可用。' }
  const timeout = task.stage === 'deliver' || task.stage === 'sync'
    ? 180_000
    : 65_000
  const signal = AbortSignal.any([
    workerSignal,
    AbortSignal.timeout(timeout),
  ])

  switch (task.stage) {
    case 'submit':
      return advanceMediaSubmit(payload, task.threadId, connection, signal)
    case 'poll':
      return pollMediaTickets(payload, connection, signal)
    case 'deliver': {
      const transition = await publishMediaTask(task, generation, signal, withLease, async (files) => {
        for (const item of payload.completed ?? []) {
          try {
            await storeProviderResult(input, connection, item, signal, files)
          }
          catch {
            signal.throwIfAborted()
          }
        }
      })
      const attempts = (payload.deliveryAttempts ?? 0) + 1
      return transition.status === 'failed' && attempts < 3
        ? {
            stage: 'deliver',
            payload: { ...payload, deliveryAttempts: attempts },
            delayMs: attempts * 2000,
          }
        : transition
    }
    case 'sync':
      if (input.mode !== 'image')
        return { status: 'failed', error: '所选模型不支持同步生成。' }
      return publishMediaTask(task, generation, signal, withLease, async (files) => {
        const model = { id: input.model, name: generation.modelName, provider: input.provider }
        const references = await resolveReferences(task.threadId, input.references)
        const output = await generateImages(model, input.prompt, input.settings, references, connection, signal, true)
        for (const { format, data } of output)
          await storeGeneratedImage(format, data, files)
      })
  }
}
