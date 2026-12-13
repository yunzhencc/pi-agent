import type { DocumentAttachment } from '@/shared/api'
import { Buffer } from 'node:buffer'
import { isDeletedThread, readDocumentAttachment, readSessionMode, saveUploadedDocument } from './history'
import { deleteMediaObject, writeMediaObject } from './media-storage'

export { readDocument } from './history'

const maxDocumentBytes = 20 * 1024 * 1024
const maxDocumentCharacters = 2_000_000
const maxMessageDocuments = 8
const formats = new Set([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'rtf',
])
const plainTextExtension = /\.(?:txt|md|markdown)$/i

function decodePlainText(bytes: Uint8Array): string {
  let encoding = 'utf-8'
  if (bytes[0] === 0xFF && bytes[1] === 0xFE)
    encoding = 'utf-16le'
  else if (bytes[0] === 0xFE && bytes[1] === 0xFF)
    encoding = 'utf-16be'
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  if (text.includes('\0'))
    throw new Error('Invalid text document')
  return text
}

export function resolveDocumentAttachments(threadId: string, input: unknown): DocumentAttachment[] | undefined {
  if (!Array.isArray(input) || input.length === 0 || input.length > maxMessageDocuments
    || new Set(input).size !== input.length || input.some(id => typeof id !== 'string' || id.length !== 36)) {
    return undefined
  }

  const attachments = []
  for (const id of input) {
    const attachment = readDocumentAttachment(threadId, id)
    if (!attachment)
      return undefined
    attachments.push(attachment)
  }
  return attachments
}

async function readDocumentUpload(request: Request): Promise<File | Response> {
  if (!request.body || !/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? ''))
    return Response.json({ error: '请选择一个文档。' }, { status: 400 })

  const maxBody = maxDocumentBytes + 64 * 1024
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
  if (received > maxBody || (file instanceof File && file.size > maxDocumentBytes))
    return Response.json({ error: '单个文档不能超过 20 MB。' }, { status: 413 })
  if (!(file instanceof File) || form?.getAll('file').length !== 1)
    return Response.json({ error: '请选择一个文档。' }, { status: 400 })
  return file
}

async function parseDocument(file: File, bytes: Buffer): Promise<{ text: string, format: string | null } | Response> {
  const { formatFromBytes, toMarkdownBytes } = await import('@firecrawl/anydoc')
  const format = formatFromBytes(bytes)
  if (format
    ? !formats.has(format)
    : !plainTextExtension.test(file.name)) {
    return Response.json({ error: '请选择 PDF、Word、Excel、PowerPoint、TXT、Markdown 或 RTF 文档。' }, { status: 415 })
  }

  let text: string
  try {
    text = format
      ? (await toMarkdownBytes(bytes, format)).trim()
      : decodePlainText(bytes)
  }
  catch (cause) {
    const scanned = cause instanceof Error && 'code' in cause && cause.code === 'needsOcr'
    return Response.json({
      error: scanned
        ? '此 PDF 包含扫描页，请上传可选中文字的 PDF。'
        : '无法解析文档，请检查文件编码，或确认文件未损坏或加密。',
    }, { status: 422 })
  }
  if (!text.trim())
    return Response.json({ error: '文档中没有可读内容。' }, { status: 422 })
  if (text.length > maxDocumentCharacters)
    return Response.json({ error: '解析后的文档内容过长，请拆分后上传。' }, { status: 413 })
  return { text, format }
}

export async function uploadDocument(request: Request): Promise<Response> {
  const threadId = new URL(request.url).searchParams.get('sessionId')
  if (!threadId || !/^[a-z0-9-]{1,64}$/i.test(threadId))
    return Response.json({ error: '无效的会话。' }, { status: 400 })
  if (isDeletedThread(threadId))
    return Response.json({ error: '此对话已删除。' }, { status: 410 })
  const mode = readSessionMode(threadId)
  if (mode && mode !== 'agent')
    return Response.json({ error: '请在 Agent 对话中上传文档。' }, { status: 409 })

  const file = await readDocumentUpload(request)
  if (file instanceof Response)
    return file
  const bytes = Buffer.from(await file.arrayBuffer())
  const parsed = await parseDocument(file, bytes)
  if (parsed instanceof Response)
    return parsed
  if (request.signal.aborted)
    return new Response(null, { status: 408 })

  const id = crypto.randomUUID()
  const name = file.name.split(/[\\/]/).at(-1)?.slice(0, 240).toWellFormed() || `文档.${parsed.format ?? 'txt'}`
  try {
    await writeMediaObject('document', id, bytes)
  }
  catch {
    return Response.json({ error: '文档保存失败，请检查文件存储配置后重试。' }, { status: 502 })
  }
  let saved = false
  try {
    if (request.signal.aborted)
      return new Response(null, { status: 408 })
    saved = saveUploadedDocument(threadId, { id, name, text: parsed.text }, true)
    if (!saved)
      return Response.json({ error: '此对话已删除。' }, { status: 410 })
    return Response.json({ id, name })
  }
  finally {
    if (!saved)
      await deleteMediaObject('document', id)
  }
}
