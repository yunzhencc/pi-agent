import type { JSX } from 'react'
import { useContext } from 'react'
import { mediaUrl } from '../lib/media-url'
import { MediaSessionContext } from '../model/media-session-context'

type AttachmentChipProps
  = | { kind: 'document', name: string }
    | { kind: 'image', file: string, label: string }

export function AttachmentChip(props: AttachmentChipProps): JSX.Element {
  const sessionId = useContext(MediaSessionContext)
  if (props.kind === 'document') {
    return (
      <span className="inline-document-reference attachment-chip relative top-[0.5px] max-w-[min(100%,280px)] gap-1.5 bg-transparent px-1.5 align-baseline" title={props.name}>
        <span className="document-reference-icon box-border h-3 flex-[0_0_11px] rounded-[2px] border border-solid border-current" aria-hidden="true" />
        <span className="document-reference-name min-w-0 truncate text-[13px]/4">{props.name}</span>
      </span>
    )
  }

  return (
    <span className="inline-image-reference attachment-chip gap-1 bg-[#202123] pr-[5px] pl-[3px] align-baseline">
      <img className="block size-4 rounded-sm object-cover" src={mediaUrl(sessionId, 'image', props.file, 128)} alt="" decoding="async" />
      <span className="text-[13px]/4">{props.label}</span>
    </span>
  )
}
