import type { CSSProperties, JSX } from 'react'
import type { ArtifactPreview, GenerationArtifact } from '../model/generation-presentation'
import type { GenerationDetails } from '@/shared/api'
import { ActionIcon, Group, Tooltip } from '@mantine/core'
import { cn } from 'cn'
import { useContext, useEffect, useId, useRef, useState } from 'react'
import { mediaUrl } from '../lib/media-url'
import { generationSummary } from '../model/generation-presentation'
import { MediaSessionContext } from '../model/media-session-context'

const paths = {
  model: 'M4 8v9m5-13v16m6-13v9m5-11v14',
  edit: 'M4 16.4 15.9 4.5a1.8 1.8 0 0 1 2.6 0l1 1a1.8 1.8 0 0 1 0 2.6L7.6 20H4v-3.6ZM14.5 5.9l3.6 3.6M11 20h8.5',
  retry: 'M19.5 4.5v5h-5m5-.2a7.7 7.7 0 0 0-13-3.1M4.5 19.5v-5h5m-5 .2a7.7 7.7 0 0 0 13 3.1',
  quote: 'M16 12c0-2-1.6-3.5-3.5-3.5A3.5 3.5 0 1 0 16 12v1.4a2 2 0 0 0 4 0V12a8 8 0 1 0-3.4 6.6',
  download: 'M12 3v12m-4-4 4 4 4-4M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4',
}

export function RecordIcon({ name, size = 17 }: { name: keyof typeof paths, size?: number }): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

function HistoryAction({ icon, label, disabled, onClick }: {
  icon: 'edit' | 'retry'
  label: string
  disabled?: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <Tooltip label={label}>
      <ActionIcon
        type="button"
        className="rounded-lg! text-[#fff9]! transition-[background-color] duration-[120ms] ease-[ease] focus-visible:outline! focus-visible:outline-1! focus-visible:outline-offset-2! focus-visible:outline-[#c3c5c9]! disabled:bg-transparent! disabled:opacity-40! enabled:hover:bg-[#ffffff0d]! [--ai-size:24px]! [@media(max-width:760px)]:[--ai-size:32px]!"
        variant="subtle"
        color="gray"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <RecordIcon name={icon} size={14} />
      </ActionIcon>
    </Tooltip>
  )
}

function GenerationHeading({ prompt, model, summary, parameterTitle }: {
  prompt: string
  model?: string
  summary: string
  parameterTitle?: string
}): JSX.Element {
  const id = useId()
  const measureRef = useRef<HTMLSpanElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const probe = measureRef.current
    if (!probe)
      return
    const measure = (): void => setOverflow(probe.scrollHeight - probe.clientHeight > 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(probe)
    return () => observer.disconnect()
  }, [prompt])

  const metadata = (
    <span className={cn('inline-flex flex-wrap items-center gap-x-1 align-middle text-xs/[18px] text-[#a8aaaf]', overflow ? 'max-w-full' : 'ms-2 max-w-[calc(100%_-_8px)]')}>
      <span className="inline-flex min-w-0 max-w-full items-center gap-1 [&_svg]:flex-none">
        {model && <RecordIcon name="model" size={12} />}
        <span className="truncate" title={model}>{model ?? '模型未记录'}</span>
      </span>
      <span className="relative min-w-0 ps-2 before:absolute before:start-0 before:top-1/2 before:h-2.5 before:w-px before:-translate-y-1/2 before:bg-[#4a4c50]" title={parameterTitle}>{summary}</span>
    </span>
  )
  return (
    <header className="relative w-full min-w-0 leading-[22px] wrap-anywhere">
      <span ref={measureRef} className="align-middle text-[14px] whitespace-pre-wrap pointer-events-none invisible absolute inset-x-0 top-0 line-clamp-4" aria-hidden="true">{prompt}</span>
      <span
        id={id}
        className={cn('align-middle text-[14px] whitespace-pre-wrap', overflow && !expanded && 'line-clamp-4')}
      >
        {prompt}
      </span>
      {overflow
        ? (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {metadata}
              <button type="button" className="cursor-pointer border-0 bg-transparent px-0 py-0.5 text-[12px] text-[#a8aaaf] hover:text-[#f2f3f4]" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
                {expanded ? '收起' : '展开'}
              </button>
            </div>
          )
        : metadata}
    </header>
  )
}

const defaultImageRatio = 16 / 9

function imageRatioStyle(ratio: number): CSSProperties {
  return { 'aspectRatio': ratio, '--artifact-ratio': ratio } as CSSProperties
}

function requestedRatio(value?: string): number | undefined {
  const [width, height] = value?.split(':').map(Number) ?? []
  if (width > 0 && height > 0 && Number.isFinite(width / height))
    return width / height
}

export function GenerationCard({ prompt, details, artifacts, pending, queued, error, disabled, onEdit, onRetry, onPreview, onQuote, quoteUnavailable, onQuoteVideo, videoQuoteUnavailable }: {
  prompt: string
  details?: GenerationDetails
  artifacts: readonly GenerationArtifact[]
  pending?: boolean
  queued?: boolean
  error?: string
  disabled?: boolean
  onEdit?: () => void
  onRetry?: () => void
  onPreview?: (preview: ArtifactPreview, trigger: HTMLButtonElement) => void
  onQuote?: (file: string) => void
  quoteUnavailable?: string
  onQuoteVideo?: (file: string) => void
  videoQuoteUnavailable?: string
}): JSX.Element {
  const sessionId = useContext(MediaSessionContext)
  const [imageRatios, setImageRatios] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [legacyMedia, setLegacyMedia] = useState<{ width: number, height: number, duration?: number }>()
  const mode = details?.input.mode ?? artifacts[0]?.mode
  const kind = mode === 'video'
    ? '视频'
    : '图片'
  const expected = details?.input.settings.count ?? artifacts.length
  const missing = Math.max(0, expected - artifacts.length)
  const ratio = details?.input.settings.aspectRatio?.replace(':', ' / ')
  const imageLayout = mode === 'image'
  const explicitImageRatio = imageLayout
    ? requestedRatio(details?.input.settings.aspectRatio)
    : undefined
  const placeholders = pending
    ? expected
    : imageLayout && !error
      ? 0
      : missing
  const resultCount = artifacts.length + placeholders
  const summary = details
    ? generationSummary(details.input)
    : [
        legacyMedia && `${legacyMedia.width}×${legacyMedia.height}`,
        legacyMedia?.duration && `${Number(legacyMedia.duration.toFixed(1))}s`,
        `${artifacts.length}×`,
      ].filter(Boolean).join(' · ')

  return (
    <article className="mb-7 grid w-full gap-3 [@media(max-width:760px)]:gap-2.5" aria-label={`${kind}生成记录`}>
      <GenerationHeading
        key={prompt}
        prompt={prompt}
        model={details?.modelName}
        summary={summary}
        parameterTitle={!details && legacyMedia
          ? '首个产物的实际尺寸和时长'
          : undefined}
      />
      <div className="generation-artifacts" data-multiple={resultCount > 1 || undefined} data-image-layout={imageLayout || undefined} data-single={resultCount === 1 || undefined}>
        {artifacts.map((artifact, index) => {
          const url = mediaUrl(sessionId, artifact.mode, artifact.file)
          const readLegacyMedia = !details && index === 0
          const picture = artifact.mode === 'image'
          const displayRatio = explicitImageRatio ?? imageRatios.get(artifact.file) ?? defaultImageRatio
          const title = `预览生成${artifact.mode === 'image'
            ? '图片'
            : '视频'} ${index + 1}`
          return (
            <div
              className="generation-artifact group/artifact relative min-w-0"
              key={artifact.file}
              style={picture
                ? imageRatioStyle(displayRatio)
                : undefined}
              data-fixed-ratio={(picture && explicitImageRatio !== undefined) || undefined}
            >
              <button className="generation-preview block w-full cursor-zoom-in overflow-hidden rounded-lg border-0 bg-[#262729] p-0" type="button" onClick={event => onPreview?.({ prompt, details, artifacts, index }, event.currentTarget)} aria-label={title}>
                {artifact.mode === 'image'
                  ? (
                      <img
                        src={mediaUrl(sessionId, 'image', artifact.file, 512)}
                        className="block max-h-[56dvh] w-full object-contain"
                        alt="生成的图片"
                        loading="lazy"
                        onLoad={({ currentTarget }) => {
                          const { naturalWidth: width, naturalHeight: height } = currentTarget
                          if (!explicitImageRatio && width > 0 && height > 0)
                            setImageRatios(previous => new Map(previous).set(artifact.file, width / height))
                        }}
                      />
                    )
                  : (
                      <video
                        src={`${url}#t=0.001`}
                        className="block max-h-[56dvh] w-full object-contain"
                        muted
                        loop
                        playsInline
                        preload="metadata"
                        aria-label="生成的视频"
                        onLoadedMetadata={readLegacyMedia
                          ? ({ currentTarget }) => {
                              const { videoWidth, videoHeight, duration } = currentTarget
                              if (videoWidth > 0 && videoHeight > 0) {
                                setLegacyMedia({
                                  width: videoWidth,
                                  height: videoHeight,
                                  duration: Number.isFinite(duration)
                                    ? duration
                                    : undefined,
                                })
                              }
                            }
                          : undefined}
                        onMouseEnter={event => void event.currentTarget.play().catch(() => {})}
                        onMouseLeave={event => event.currentTarget.pause()}
                      />
                    )}
              </button>
              <span className="pointer-events-none absolute start-2 top-2 rounded-[5px] border border-solid border-[#ffffff70] bg-[#15161742] px-[5px] py-0.5 text-[11px] text-white">AI 生成</span>
              <div className="absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 ease-in-out group-hover/artifact:opacity-100 group-focus-within/artifact:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
                <Tooltip
                  label={artifact.mode === 'video'
                    ? videoQuoteUnavailable ?? (onQuoteVideo ? '引用为源视频' : '暂不支持引用本地视频')
                    : quoteUnavailable ?? '引用到对话'}
                >
                  <ActionIcon
                    type="button"
                    className="rounded-[7px]! bg-[#202226d9]! text-white! hover:bg-[#363941]! aria-disabled:cursor-not-allowed! aria-disabled:text-[#ffffff80]!"
                    size={32}
                    aria-label={`引用${artifact.mode === 'image'
                      ? '图片'
                      : '视频'} ${index + 1} 到对话`}
                    aria-disabled={artifact.mode === 'video'
                      ? !onQuoteVideo || !!videoQuoteUnavailable
                      : !onQuote || !!quoteUnavailable}
                    onClick={() => {
                      if (artifact.mode === 'video' && !videoQuoteUnavailable)
                        onQuoteVideo?.(artifact.file)
                      if (artifact.mode === 'image' && !quoteUnavailable)
                        onQuote?.(artifact.file)
                    }}
                  >
                    <RecordIcon name="quote" />
                  </ActionIcon>
                </Tooltip>
                <Tooltip label="下载">
                  <ActionIcon component="a" className="rounded-[7px]! bg-[#202226d9]! text-white! hover:bg-[#363941]! aria-disabled:cursor-not-allowed! aria-disabled:text-[#ffffff80]!" size={32} href={url} download={artifact.file} aria-label={`下载${kind} ${index + 1}`}>
                    <RecordIcon name="download" />
                  </ActionIcon>
                </Tooltip>
              </div>
            </div>
          )
        })}
        {Array.from({ length: placeholders }, (_item, index) => (
          <div
            className="generation-placeholder grid max-h-[56dvh] place-items-center rounded-lg border border-dashed border-[#45464a] bg-[#222325] text-[13px] text-[#babcbe] data-[image-pending]:relative data-[image-pending]:isolate data-[image-pending]:overflow-hidden data-[image-pending]:border-transparent data-[image-pending]:bg-[#292929] data-[image-pending]:text-[#f0f0f0]"
            data-image-pending={(pending && imageLayout) || undefined}
            key={index}
            style={imageLayout
              ? imageRatioStyle(explicitImageRatio ?? defaultImageRatio)
              : {
                  aspectRatio: ratio?.includes('/')
                    ? ratio
                    : '16 / 9',
                }}
          >
            {pending && imageLayout
              ? (
                  <span
                    className="generation-placeholder-label text-[15px] font-semibold text-[#f7f7f7]"
                    role={index === 0
                      ? 'status'
                      : undefined}
                    aria-hidden={index > 0 || undefined}
                  >
                    {queued ? '排队中' : '生成中'}
                  </span>
                )
              : pending
                ? queued ? '排队中…' : '生成中…'
                : '生成失败'}
          </div>
        ))}
      </div>
      {pending && !imageLayout && (
        <p className="m-0 text-[12px] text-[#aeb0b5]" role="status">
          {queued
            ? `${kind}等待生成…`
            : `正在生成${kind}…`}
        </p>
      )}
      {error && <p className="m-0 text-[12px] text-[#aeb0b5]" role="alert">{error}</p>}
      {!pending && !error && missing > 0 && (
        <p className="m-0 text-[12px] text-[#aeb0b5]" role="status">
          已生成
          {artifacts.length}
          /
          {expected}
          {' '}
          项
        </p>
      )}
      {!pending && (onEdit || onRetry) && (
        <Group gap={2} aria-label="生成记录操作">
          {onEdit && <HistoryAction icon="edit" label="编辑" disabled={disabled} onClick={onEdit} />}
          {onRetry && <HistoryAction icon="retry" label="重新生成" disabled={disabled} onClick={onRetry} />}
        </Group>
      )}

    </article>
  )
}
