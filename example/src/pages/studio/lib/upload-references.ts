import type { Editor, JSONContent } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { maxGenerationReferences, maxReferenceFileBytes, maxSourceVideoBytes } from '@/shared/api'
import { cacheUploadedThumbnail, documentReferenceNode, inlineDocuments, inlineReferences, inlineSourceVideos, pendingAttachmentName, referenceNode, replacingPendingAttachment, sourceVideoNode, videoPosterUrl } from './inline-reference'

import { mediaUrl } from './media-url'
import { captureVideoPoster } from './video-poster'

export const documentFileAccept = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.markdown,.rtf'
const documentExtensions = new Set(documentFileAccept.split(','))

interface AttachmentUpload {
  file: File
  kind: 'image' | 'video' | 'document'
}

async function uploadAttachment({ file, kind }: AttachmentUpload, threadId: string, mode: string, signal: AbortSignal): Promise<JSONContent> {
  const form = new FormData()
  form.append('file', file)
  if (kind === 'video') {
    const poster = await captureVideoPoster(file, signal)
    signal.throwIfAborted()
    if (poster)
      form.append('poster', poster, 'poster.webp')
  }
  const response = await fetch(`/api/uploads?sessionId=${encodeURIComponent(threadId)}&mode=${mode}${kind === 'image'
    ? ''
    : `&kind=${kind}`}`, {
    method: 'POST',
    body: form,
    signal,
  })
  const result = await response.json()
  if (!response.ok)
    throw new Error(result.error || '附件上传失败。')
  if (kind === 'document')
    return documentReferenceNode({ id: result.id, name: result.name })
  if (!signal.aborted) {
    const thumbnailUrl = kind === 'video'
      ? videoPosterUrl(threadId, result.file)
      : mediaUrl(threadId, 'image', result.file, 128)
    await cacheUploadedThumbnail(thumbnailUrl, result.thumbnail)
  }
  return kind === 'video'
    ? sourceVideoNode(result.file, Boolean(result.thumbnail))
    : referenceNode(result.file, undefined, mode === 'agent'
        ? file.name
        : undefined)
}

function validateAttachmentCounts(editor: Editor, images: number, documents: number, videos: number, videoLimit: number, imageLimit: number): void {
  if (images > 0 && inlineReferences(editor).length + images > imageLimit)
    throw new Error(`最多引用 ${imageLimit} 张图片。`)
  if (documents > 0 && inlineDocuments(editor.getJSON()).length + documents > 8)
    throw new Error('每条消息最多附 8 份文档。')
  if (videos && inlineSourceVideos(editor.getJSON()).length + videos > videoLimit) {
    throw new Error(videoLimit === 1
      ? '只能添加一段源视频。'
      : `最多添加 ${videoLimit} 段参考视频。`)
  }
}

export async function uploadReferences(editor: Editor, files: File[], threadId: string, mode: 'agent' | 'image' | 'video', controller: AbortController, videoLimit = 0, imageLimit = maxGenerationReferences): Promise<void> {
  const uploads = files.map((file): AttachmentUpload => {
    const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
    if (mode === 'agent' && documentExtensions.has(extension))
      return { file, kind: 'document' }
    if (videoLimit > 0 && (extension === '.mp4' || extension === '.mov' || /^video\/(?:mp4|quicktime)$/.test(file.type)))
      return { file, kind: 'video' }
    return { file, kind: 'image' }
  })
  const images = uploads.filter(upload => upload.kind === 'image')
  const videos = uploads.filter(upload => upload.kind === 'video')
  validateAttachmentCounts(editor, images.length, uploads.length - images.length - videos.length, videos.length, videoLimit, imageLimit)
  if (images.some(({ file }) => file.size > maxReferenceFileBytes))
    throw new Error('单张参考图片不能超过 20 MB。')
  if (videos.some(({ file }) => file.size > maxSourceVideoBytes))
    throw new Error('源视频不能超过 7 MB。请压缩视频或使用公网视频链接。')

  const pending = uploads.map(upload => ({
    upload,
    node: editor.schema.nodes[pendingAttachmentName]!.create({
      id: crypto.randomUUID(),
      kind: upload.kind,
      filename: mode === 'agent' && upload.kind === 'image'
        ? upload.file.name
        : null,
    }),
  }))
  function positionOf(id: string): number | undefined {
    let position: number | undefined
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === pendingAttachmentName && node.attrs.id === id)
        position = pos
    })
    return position
  }
  function removePending(): void {
    if (editor.isDestroyed)
      return
    const ids = new Set(pending.map(({ node }) => node.attrs.id))
    const tr = editor.state.tr
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === pendingAttachmentName && ids.has(node.attrs.id)) {
        const from = tr.mapping.map(pos)
        tr.delete(from, from + node.nodeSize)
      }
    })
    if (tr.docChanged)
      editor.view.dispatch(tr.setMeta('addToHistory', false))
  }

  const start = editor.state.selection.to
  const tr = editor.state.tr
  let end = start
  for (const { node } of pending) {
    tr.insert(end, node)
    end += node.nodeSize
  }
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end)).setMeta('addToHistory', false))
  editor.view.focus()
  controller.signal.addEventListener('abort', removePending, { once: true })
  try {
    for (const { upload, node } of pending) {
      if (controller.signal.aborted || editor.isDestroyed)
        return
      if (positionOf(node.attrs.id) === undefined)
        continue
      const content = await uploadAttachment(upload, threadId, mode, controller.signal)
      if (controller.signal.aborted || editor.isDestroyed)
        return
      const position = positionOf(node.attrs.id)
      if (position === undefined)
        continue
      validateAttachmentCounts(editor, Number(upload.kind === 'image'), Number(upload.kind === 'document'), Number(upload.kind === 'video'), videoLimit, imageLimit)
      const ready = editor.schema.nodeFromJSON(content)
      // Keep the temporary node out of undo history. Undoing the ready attachment removes it.
      editor.view.dispatch(editor.state.tr.delete(position, position + node.nodeSize)
        .setMeta(replacingPendingAttachment, true)
        .setMeta('addToHistory', false))
      editor.view.dispatch(editor.state.tr.insert(position, ready))
    }
  }
  finally {
    controller.signal.removeEventListener('abort', removePending)
    removePending()
  }
}
