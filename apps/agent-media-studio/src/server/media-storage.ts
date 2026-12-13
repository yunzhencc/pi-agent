import type { FileInfo } from 'files-sdk'
import { Buffer } from 'node:buffer'
import { dirname, extname } from 'node:path'
import { Files } from 'files-sdk'
import { fs } from 'files-sdk/fs'
import { chatDatabasePath, forgetMediaObject, mediaObjectProvider, saveMediaObjectProvider } from './history'
import { getMediaFiles } from './storage-config'

type Kind = 'image' | 'video' | 'document'

function objectKey(kind: Kind, filename: string): string {
  if (!/^[a-z0-9-]+(?:\.[a-z0-9]+)*$/i.test(filename))
    throw new Error('无效的文件名。')
  return `${kind}s/${filename}`
}

function storedObject(key: string): { files: Files, key: string } {
  const provider = mediaObjectProvider(key)
  if (provider)
    return { files: getMediaFiles(provider).files, key: `pi-agent/media/${key}` }
  return {
    files: new Files({
      adapter: fs({
        root: dirname(chatDatabasePath()),
      }),
    }),
    key,
  }
}

const contentTypes: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
}

export async function writeMediaObject(kind: Kind, filename: string, body: Buffer, mimeType?: string): Promise<void> {
  const key = objectKey(kind, filename)
  const { files, provider } = getMediaFiles(mediaObjectProvider(key))
  const remoteKey = `pi-agent/media/${key}`
  const extension = extname(filename)
  const contentType = mimeType ?? contentTypes[extension] ?? (kind === 'image'
    ? `image/${extension.slice(1)}`
    : 'application/octet-stream')
  await files.upload(remoteKey, body, { contentType })
  try {
    saveMediaObjectProvider(key, provider)
  }
  catch (error) {
    await files.delete(remoteKey)
    throw error
  }
}

export async function readMediaObject(kind: Kind, filename: string, range?: { start: number, end: number }): Promise<Buffer> {
  const object = storedObject(objectKey(kind, filename))
  const file = await object.files.download(object.key, { range })
  return Buffer.from(await file.arrayBuffer())
}

/** Called by the model request builder after verifying the session owns the object. */
export async function signModelMediaObject(kind: 'image' | 'video', filename: string): Promise<string> {
  const key = objectKey(kind, filename)
  const provider = mediaObjectProvider(key)
  if (!provider)
    throw new Error('此模型需要对象存储中的素材，请重新上传。')
  return getMediaFiles(provider).files.url(`pi-agent/media/${key}`, { expiresIn: 900 })
}

export async function statMediaObject(kind: Kind, filename: string): Promise<FileInfo> {
  const object = storedObject(objectKey(kind, filename))
  return object.files.head(object.key)
}

export async function deleteMediaObject(kind: Kind, filename: string): Promise<void> {
  const key = objectKey(kind, filename)
  const object = storedObject(key)
  await object.files.delete(object.key)
  forgetMediaObject(key)
}
