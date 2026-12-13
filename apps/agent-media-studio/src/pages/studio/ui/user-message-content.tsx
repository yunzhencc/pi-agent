import type { JSX, ReactNode } from 'react'
import type { ChatMessage } from '@/shared/api'
import { Fragment } from 'react'
import { validReferencePositions } from '@/shared/api'
import { AttachmentChip } from './attachment-chip'

export function UserMessageContent({ message }: {
  message: Pick<ChatMessage, 'documentAttachments' | 'documentPositions' | 'references' | 'referencePositions'> & { content?: unknown }
}): JSX.Element {
  const text = typeof message.content === 'string'
    ? message.content
    : ''
  const documents = message.documentAttachments ?? []
  // Older messages only stored the attachment list, so display it at the start of the bubble.
  const documentPositions = message.documentPositions ?? documents.map((_document, documentIndex) => ({ offset: 0, documentIndex }))
  const tags: { offset: number, length: number, content: ReactNode }[] = []
  for (const { offset, documentIndex } of documentPositions) {
    const document = documents[documentIndex]
    if (!document)
      continue
    tags.push({
      offset,
      length: 0,
      content: <AttachmentChip kind="document" name={document.name} />,
    })
  }
  const references = message.references ?? []
  if (validReferencePositions(text, references, message.referencePositions)) {
    for (const { offset, referenceIndex } of message.referencePositions) {
      const file = references[referenceIndex]
      const label = `图片${referenceIndex + 1}`
      tags.push({
        offset,
        length: label.length,
        content: <AttachmentChip kind="image" file={file!} label={label} />,
      })
    }
  }
  tags.sort((a, b) => a.offset - b.offset || a.length - b.length)
  let cursor = 0
  return (
    <div className="bubble max-w-full rounded-2xl bg-[#202020] px-3 py-2 leading-6 wrap-anywhere whitespace-pre-wrap [@media(max-width:540px)]:min-w-0">
      {tags.map(({ offset, length, content }, index) => {
        const before = offset >= cursor
          ? text.slice(cursor, offset)
          : ''
        cursor = Math.max(cursor, offset + length)
        return (
          <Fragment key={index}>
            {before}
            {content}
          </Fragment>
        )
      })}
      {text.slice(cursor)}
    </div>
  )
}
