import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Editor, JSONContent } from '@tiptap/react'
import type { DocumentAttachment, DocumentPosition, GenerationInput, ReferencePosition } from '@/shared/api'
import { NodeSelection, Plugin, TextSelection } from '@tiptap/pm/state'
import { Node } from '@tiptap/react'
import { localVideoSource, validReferencePositions, validVideoSource } from '@/shared/api'

import { mediaUrl } from './media-url'

const name = 'imageReference'
const documentName = 'documentReference'
const videoName = 'videoReference'
export const pendingAttachmentName = 'pendingAttachment'
export const replacingPendingAttachment = 'replacingPendingAttachment'
export const mediaChipClass = 'attachment-chip mx-0.5 mb-1 gap-[5px] bg-[#202123] pr-[5px] pl-[3px] align-middle'
export const mediaThumbnailClass = 'relative block size-4 shrink-0 overflow-hidden rounded-sm bg-white/10'

const caretStop = '\u200B'
const documentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function isInlineAttachment(node: ProseMirrorNode | null): boolean {
  return node?.type.name === name || node?.type.name === documentName || node?.type.name === videoName || node?.type.name === pendingAttachmentName
}

function stripCaretStops(text: string): string {
  return text.replaceAll(caretStop, '')
}

export function promptText(editor: Editor): string {
  // The invisible caret stop is editor state only.
  return stripCaretStops(editor.getText({ blockSeparator: '\n' })).trim()
}
const localImage = /^[a-f0-9-]{36}\.(?:png|jpeg|webp|gif|avif)$/

const uploadedThumbnails = new Map<string, HTMLImageElement>()

export async function cacheUploadedThumbnail(url: string, thumbnail: unknown): Promise<void> {
  if (typeof thumbnail !== 'string' || !thumbnail || thumbnail.length > 100_000)
    return
  const image = new Image()
  image.src = `data:image/webp;base64,${thumbnail}`
  try {
    await image.decode()
  }
  catch {
    return
  }
  uploadedThumbnails.set(url, image)
  if (uploadedThumbnails.size > 64) {
    const oldest = uploadedThumbnails.keys().next().value!
    uploadedThumbnails.delete(oldest)
  }
}

export function referenceNode(file: string, index?: number, filename?: string): JSONContent {
  return {
    type: name,
    attrs: {
      file,
      ...(index !== undefined && { index }),
      ...(filename && { filename }),
    },
  }
}

export function sourceVideoNode(source: string, poster = false): JSONContent {
  return {
    type: videoName,
    attrs: { source, poster },
  }
}

export function inlineSourceVideos(doc: JSONContent): string[] {
  const sources: string[] = []
  for (const block of doc.content ?? []) {
    for (const node of block.content ?? []) {
      if (node.type === videoName && validVideoSource(node.attrs?.source))
        sources.push(node.attrs.source)
    }
  }
  return sources
}

export function videoPosterUrl(sessionId: string, source: string): string {
  return `${mediaUrl(sessionId, 'video', source)}&variant=poster`
}

export function referenceVideoUrl(source: string, sessionId: string): string {
  return localVideoSource.test(source)
    ? mediaUrl(sessionId, 'video', source)
    : source
}

export const InlineVideo = Node.create({
  addOptions() {
    return {
      sessionId: (): string => '',
    }
  },
  name: videoName,
  inline: true,
  group: 'inline',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      index: { default: 1, rendered: false },
      poster: {
        default: false,
        rendered: false,
        parseHTML: element => element.hasAttribute('data-video-poster'),
      },
      source: {
        default: '',
        rendered: false,
        parseHTML: element => element.getAttribute('data-source-video'),
      },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-source-video]',
        getAttrs: element => validVideoSource(element.getAttribute('data-source-video'))
          ? null
          : false,
      },
    ]
  },
  renderText() {
    return ''
  },
  renderHTML({ node }) {
    const source = String(node.attrs.source)
    const label = `视频${node.attrs.index}`
    const poster = node.attrs.poster && localVideoSource.test(source)
      ? videoPosterUrl(this.options.sessionId(), source)
      : undefined
    return [
      'span',
      {
        'class': `inline-video-reference editable-attachment ${mediaChipClass} data-[preview-open=true]:border-[#0da7d5]`,
        'contenteditable': 'false',
        'data-source-video': source,
        'data-video-poster': poster ? '' : null,
        'aria-label': label,
      },
      [
        'span',
        { class: mediaThumbnailClass },
        poster
          ? [
              'img',
              {
                class: 'pointer-events-none size-full object-cover',
                src: uploadedThumbnails.get(poster)?.src ?? poster,
                alt: '',
                draggable: 'false',
              },
            ]
          : [
              'video',
              {
                class: 'pointer-events-none size-full object-cover',
                src: validVideoSource(source)
                  ? referenceVideoUrl(source, this.options.sessionId())
                  : null,
                muted: '',
                playsinline: '',
                preload: 'metadata',
                draggable: 'false',
              },
            ],
        [
          'span',
          { 'class': 'pointer-events-none absolute inset-0 grid place-items-center bg-black/30 text-[9px] leading-none text-white', 'aria-hidden': 'true' },
          '▶',
        ],
      ],
      ['span', label],
    ]
  },
})

export const PendingAttachment = Node.create({
  name: pendingAttachmentName,
  inline: true,
  group: 'inline',
  atom: true,
  addOptions() {
    return {
      cancel: (): void => {},
    }
  },
  addAttributes() {
    return {
      id: { default: '' },
      kind: { default: 'image' },
      index: { default: 1 },
      filename: { default: null },
    }
  },
  renderHTML() {
    // Pending uploads cannot be copied into another editor as attachments.
    return ['span']
  },
  addNodeView() {
    return ({ node }) => {
      const { kind, index, filename } = node.attrs
      const dom = document.createElement('button')
      dom.type = 'button'
      dom.contentEditable = 'false'
      dom.className = mediaChipClass
      dom.title = '取消上传'
      dom.onmousedown = event => event.preventDefault()
      dom.onclick = () => this.options.cancel()
      if (kind === 'document') {
        dom.textContent = '正在解析文档… ×'
        dom.setAttribute('aria-label', '取消上传附件')
      }
      else {
        const label = filename || `${kind === 'image'
          ? '图片'
          : '视频'}${index}`
        const spinner = document.createElement('span')
        spinner.className = mediaThumbnailClass
        spinner.setAttribute('aria-hidden', 'true')
        const ring = document.createElement('span')
        ring.className = 'absolute inset-0 rounded-full border-2 border-white/20 border-t-white/85 motion-safe:animate-spin'
        spinner.append(ring)
        const caption = document.createElement('span')
        caption.className = 'min-w-0 truncate'
        caption.textContent = label
        if (filename)
          dom.classList.add('max-w-[min(calc(100%_-_4px),240px)]')
        dom.append(spinner, caption)
        dom.setAttribute('aria-label', `${label}上传中，点击取消`)
      }
      return {
        dom,
        stopEvent: () => true,
      }
    }
  },
})

export function documentReferenceNode(attachment: DocumentAttachment): JSONContent {
  return {
    type: documentName,
    attrs: { ...attachment },
  }
}

export function inlineDocuments(doc: JSONContent): DocumentAttachment[] {
  const attachments = new Map<string, DocumentAttachment>()
  for (const block of doc.content ?? []) {
    for (const node of block.content ?? []) {
      const { id, name } = node.attrs ?? {}
      if (node.type === documentName && typeof id === 'string' && documentIdPattern.test(id) && typeof name === 'string' && !attachments.has(id))
        attachments.set(id, { id, name })
    }
  }
  return [
    ...attachments.values(),
  ]
}

export const InlineDocument = Node.create({
  name: documentName,
  inline: true,
  group: 'inline',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      id: {
        default: '',
        rendered: false,
        parseHTML: element => element.getAttribute('data-document-id'),
      },
      name: {
        default: '',
        rendered: false,
        parseHTML: element => element.getAttribute('data-document-name'),
      },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-document-id][data-document-name]',
        getAttrs: element => typeof element !== 'string'
          && documentIdPattern.test(element.getAttribute('data-document-id') ?? '') && !!element.getAttribute('data-document-name')
          ? null
          : false,
      },
    ]
  },
  renderText() {
    return ''
  },
  renderHTML({ node }) {
    const label = String(node.attrs.name)
    return [
      'span',
      {
        'class': 'inline-document-reference attachment-chip editable-attachment mx-0.5 mb-1 max-w-[min(calc(100%_-_4px),280px)] gap-[5px] bg-transparent px-1.5 align-middle',
        'contenteditable': 'false',
        'data-document-id': node.attrs.id,
        'data-document-name': label,
        'aria-label': label,
        'title': label,
      },
      [
        'span',
        { 'class': 'document-reference-icon box-border h-3 flex-[0_0_11px] rounded-[2px] border border-solid border-current', 'aria-hidden': 'true' },
      ],
      [
        'span',
        { class: 'document-reference-name min-w-0 truncate' },
        label,
      ],
    ]
  },
})

function attachmentIndexes(files: string[]): (node: ProseMirrorNode) => number {
  let videos = 0
  let pendingVideos = 0
  let pendingImages = 0
  const images = new Set<string>()
  return (node) => {
    if (node.type.name === videoName)
      return ++videos
    if (node.type.name === name) {
      images.add(node.attrs.file)
      return files.indexOf(node.attrs.file) + 1
    }
    if (node.type.name === pendingAttachmentName) {
      if (node.attrs.kind === 'image')
        return images.size + ++pendingImages
      if (node.attrs.kind === 'video')
        return videos + ++pendingVideos
    }
    return 0
  }
}

function orderedReferences(doc: JSONContent): string[] {
  const files = new Set<string>()
  for (const block of doc.content ?? []) {
    for (const node of block.content ?? []) {
      const file = node.attrs?.file
      if (node.type === name && typeof file === 'string' && localImage.test(file))
        files.add(file)
    }
  }
  return [...files]
}

type GenerationPrompt = Pick<GenerationInput, 'prompt' | 'references' | 'referencePositions'>

export function generationPrompt(doc: JSONContent): GenerationPrompt {
  return serializePrompt(doc, []).generation
}

export function agentPrompt(doc: JSONContent): GenerationPrompt & {
  documentAttachments: DocumentAttachment[]
  documentPositions: DocumentPosition[]
} {
  const documentAttachments = inlineDocuments(doc)
  const { generation, documentPositions } = serializePrompt(doc, documentAttachments)
  return { ...generation, documentAttachments, documentPositions }
}

function serializePrompt(doc: JSONContent, documents: DocumentAttachment[]): {
  generation: GenerationPrompt
  documentPositions: DocumentPosition[]
} {
  let text = ''
  const references = orderedReferences(doc)
  const positions: ReferencePosition[] = []
  const documentPositions: DocumentPosition[] = []
  const documentIndexes = new Map(documents.map(({ id }, index) => [id, index]))
  for (const block of doc.content ?? []) {
    for (const node of block.content ?? []) {
      if (node.type === 'text') {
        text += stripCaretStops(node.text ?? '')
      }
      else if (node.type === 'hardBreak') {
        text += '\n'
      }
      else if (node.type === name && typeof node.attrs?.file === 'string' && localImage.test(node.attrs.file)) {
        const file = node.attrs.file
        const referenceIndex = references.indexOf(file)
        positions.push({ offset: text.length, referenceIndex })
        text += `图片${referenceIndex + 1}`
      }
      else if (node.type === documentName) {
        const documentIndex = documentIndexes.get(node.attrs?.id)
        if (documentIndex !== undefined)
          documentPositions.push({ offset: text.length, documentIndex })
      }
    }
    text += '\n'
  }
  const prompt = text.trim()
  const leadingSpace = text.length - text.trimStart().length
  return {
    generation: {
      prompt,
      ...(positions.length > 0 && {
        references,
        referencePositions: positions.map(({ offset, referenceIndex }) => ({ offset: offset - leadingSpace, referenceIndex })),
      }),
    },
    documentPositions: documentPositions.map(({ offset, documentIndex }) => ({
      offset: Math.max(0, Math.min(prompt.length, offset - leadingSpace)),
      documentIndex,
    })),
  }
}

export function generationDocument({ prompt, references = [], referencePositions, sourceVideo, sourceVideos = sourceVideo
  ? [sourceVideo]
  : [] }: GenerationPrompt & { sourceVideo?: string, sourceVideos?: string[] }): JSONContent {
  const paragraphs: JSONContent[] = []
  let content: JSONContent[] = []
  function appendText(value: string): void {
    for (const [index, line] of value.split('\n').entries()) {
      if (index) {
        paragraphs.push({ type: 'paragraph', content })
        content = []
      }
      if (line)
        content.push({ type: 'text', text: line })
    }
  }
  let cursor = 0
  const valid = validReferencePositions(prompt, references, referencePositions)
  if (valid) {
    for (const { offset, referenceIndex } of referencePositions) {
      appendText(prompt.slice(cursor, offset))
      content.push(referenceNode(references[referenceIndex]!, referenceIndex + 1))
      cursor = offset + `图片${referenceIndex + 1}`.length
    }
  }
  appendText(prompt.slice(cursor))
  if (!valid)
    content.push(...references.map((file, index) => referenceNode(file, index + 1)))
  content.push(...sourceVideos.filter(validVideoSource).map(source => sourceVideoNode(source)))
  paragraphs.push({ type: 'paragraph', content })
  return { type: 'doc', content: paragraphs }
}

export function inlineReferences(editor: Editor): string[] {
  return orderedReferences(editor.getJSON())
}

export function clearInlineReferences(editor: Editor): void {
  const tr = editor.state.tr
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === name)
      tr.delete(tr.mapping.map(position), tr.mapping.map(position + node.nodeSize))
  })
  if (tr.docChanged)
    editor.view.dispatch(tr)
}

export const InlineReference = Node.create({
  addOptions() {
    return {
      sessionId: (): string => '',
    }
  },
  name,
  inline: true,
  group: 'inline',
  atom: true,
  draggable: true,
  priority: 110,
  addAttributes() {
    return {
      file: {
        default: '',
        parseHTML: element => element.getAttribute('data-reference-file'),
        rendered: false,
      },
      index: { default: null, rendered: false },
      filename: {
        default: null,
        parseHTML: element => element.getAttribute('data-reference-filename'),
        rendered: false,
      },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-reference-file]',
        getAttrs: element => typeof element !== 'string' && localImage.test(element.getAttribute('data-reference-file') ?? '')
          ? null
          : false,
      },
    ]
  },
  renderText() {
    return ''
  },
  renderHTML({ node }) {
    const { filename } = node.attrs
    const label = filename || `图片${node.attrs.index ?? 1}`
    const file = String(node.attrs.file)
    const thumbnailUrl = mediaUrl(this.options.sessionId(), 'image', file, 128)
    return [
      'span',
      {
        'class': `inline-image-reference editable-attachment ${mediaChipClass} data-[preview-open=true]:border-[#0da7d5]${filename ? ' max-w-[min(calc(100%_-_4px),240px)]' : ''}`,
        'data-reference-file': file,
        ...(filename && { 'data-reference-filename': filename, 'title': filename }),
        'contenteditable': 'false',
        'aria-label': label,
      },
      [
        'img',
        {
          class: 'block size-4 shrink-0 rounded-sm object-cover',
          src: uploadedThumbnails.get(thumbnailUrl)?.src ?? thumbnailUrl,
          alt: '',
          draggable: 'false',
        },
      ],
      [
        'span',
        { class: 'min-w-0 truncate' },
        label,
      ],
    ]
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleKeyDown(view, event) {
            const { selection, doc } = view.state
            if (!selection.empty || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
              return false
            const { $from } = selection
            const { pos, nodeBefore, nodeAfter } = $from
            const afterStop = nodeBefore?.text === caretStop
            const beforePosition = afterStop
              ? pos - 1
              : pos
            const previous = doc.resolve(beforePosition).nodeBefore
            if ((event.key === 'Backspace' || event.key === 'ArrowLeft') && previous && isInlineAttachment(previous)) {
              const start = beforePosition - previous.nodeSize
              if (event.key === 'Backspace')
                view.dispatch(view.state.tr.delete(start, pos))
              else
                view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, start)))
              return true
            }
            if (event.key === 'ArrowRight' && nodeAfter && isInlineAttachment(nodeAfter)) {
              const end = pos + nodeAfter.nodeSize
              if (doc.resolve(end).nodeAfter?.text === caretStop) {
                view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, end + 1)))
                return true
              }
            }
            return false
          },
        },
        appendTransaction(transactions, _old, state) {
          if (!transactions.some(transaction => transaction.docChanged && !transaction.getMeta(replacingPendingAttachment)))
            return null
          const indexOf = attachmentIndexes(orderedReferences(state.doc.toJSON()))
          const tr = state.tr
          const edits: { from: number, to: number, text: string }[] = []
          state.doc.descendants((block, position) => {
            if (!block.isTextblock)
              return
            block.forEach((node, offset, childIndex) => {
              const from = position + 1 + offset
              const to = from + node.nodeSize
              const previous = block.maybeChild(childIndex - 1)
              const next = block.maybeChild(childIndex + 1)
              if (isInlineAttachment(node)) {
                const index = indexOf(node)
                if (index > 0 && node.attrs.index !== index)
                  tr.setNodeAttribute(from, 'index', index)
                if (!next?.isText && next?.type.name !== 'hardBreak')
                  edits.push({ from: to, to, text: caretStop })
              }
              else if (node.text?.includes(caretStop)) {
                const keepFirst = !stripCaretStops(node.text) && isInlineAttachment(previous) && !next?.isText
                const positions = [
                  ...node.text.matchAll(/\u200B/g),
                ].slice(Number(keepFirst))
                for (const { index } of positions)
                  edits.push({ from: from + index, to: from + index + 1, text: '' })
              }
            })
            return false
          })
          for (const { from, to, text } of edits.reverse()) {
            if (text)
              tr.insertText(text, from, to)
            else
              tr.delete(from, to)
          }
          // ProseMirror selects a dropped atom. Resume typing immediately after the chip.
          const selection = state.selection
          if (transactions.some(transaction => transaction.getMeta('uiEvent') === 'drop')
            && selection instanceof NodeSelection && isInlineAttachment(selection.node)) {
            tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(selection.to)))
          }
          return tr.docChanged || tr.selectionSet
            ? tr
            : null
        },
      }),
    ]
  },
})
