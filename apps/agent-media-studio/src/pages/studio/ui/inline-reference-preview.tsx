import type { Editor } from '@tiptap/react'
import type { JSX } from 'react'
import { Tooltip } from '@mantine/core'
import { useTimeout } from '@mantine/hooks'
import { EditorContent } from '@tiptap/react'
import { useContext, useEffect, useState } from 'react'
import { validVideoSource } from '@/shared/api'
import { referenceVideoUrl } from '../lib/inline-reference'
import { mediaUrl } from '../lib/media-url'
import { MediaSessionContext } from '../model/media-session-context'

function referenceTarget(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>('.inline-image-reference, .inline-video-reference')
    : null
}

export function InlineReferencePreview({ editor }: { editor: Editor | null }): JSX.Element {
  const sessionId = useContext(MediaSessionContext)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const { start, clear } = useTimeout((element: HTMLElement) => {
    if (element.isConnected)
      setTarget(element)
  }, 180)
  const file = target?.dataset.referenceFile
  const source = target?.dataset.sourceVideo
  const videoUrl = validVideoSource(source)
    ? referenceVideoUrl(source, sessionId)
    : undefined
  const { start: scheduleClose, clear: cancelClose } = useTimeout(() => setTarget(null), 120)

  useEffect(() => {
    if (target)
      target.dataset.previewOpen = 'true'
    function closePreview(): void {
      clear()
      cancelClose()
      setTarget(null)
    }
    function closeOnOutsidePointer(event: PointerEvent): void {
      if (referenceTarget(event.target) !== target)
        closePreview()
    }
    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key === 'Escape')
        closePreview()
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer)
    document.addEventListener('keydown', closeOnEscape)
    editor?.on('update', closePreview)
    return () => {
      if (target)
        delete target.dataset.previewOpen
      document.removeEventListener('pointerdown', closeOnOutsidePointer)
      document.removeEventListener('keydown', closeOnEscape)
      editor?.off('update', closePreview)
    }
  }, [cancelClose, clear, editor, target])

  return (
    <div
      onPointerOver={(event) => {
        const next = referenceTarget(event.target)
        if (event.pointerType === 'mouse' && next && next !== referenceTarget(event.relatedTarget)) {
          cancelClose()
          start(next)
        }
      }}
      onPointerOut={(event) => {
        if (event.pointerType === 'mouse' && referenceTarget(event.target) !== referenceTarget(event.relatedTarget)) {
          clear()
          if (videoUrl)
            scheduleClose()
          else
            setTarget(null)
        }
      }}
      onPointerUp={(event) => {
        if (event.pointerType === 'touch') {
          clear()
          cancelClose()
          setTarget(referenceTarget(event.target))
        }
      }}
    >
      <EditorContent editor={editor} />
      {target && (file || videoUrl) && (
        <Tooltip
          target={target}
          opened
          withinPortal
          offset={videoUrl ? 8 : 6}
          classNames={{ tooltip: 'inline-reference-preview pointer-events-none box-border w-max rounded-xl! border border-solid border-[#414347] bg-[#222326]! p-1.5! shadow-[0_8px_24px_#0007]' }}
          label={videoUrl
            ? <video className="block max-h-[min(280px,50dvh)] max-w-[min(280px,85vw)] rounded-lg object-contain" src={videoUrl} aria-label="视频预览" muted autoPlay loop playsInline preload="metadata" />
            : <img className="block max-h-[min(280px,50dvh)] max-w-[min(280px,85vw)] rounded-lg object-contain" src={mediaUrl(sessionId, 'image', file ?? '', 512)} alt={target.getAttribute('aria-label') ?? '参考图预览'} decoding="async" />}
        />
      )}
    </div>
  )
}
