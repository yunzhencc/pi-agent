import type { JSX, ReactNode } from 'react'
import type { ScrollerProps, VirtuosoHandle } from 'react-virtuoso'
import type { TimelineState } from '../model/studio-state'
import { ActionIcon, Button, CopyButton, Loader, ScrollArea, Tooltip } from '@mantine/core'
import { cn } from 'cn'
import { useContext, useMemo, useRef } from 'react'
import { Virtuoso } from 'react-virtuoso'
import { Streamdown } from 'streamdown'
import { mediaUrl } from '../lib/media-url'
import { groupGenerationMessages } from '../model/group-generation-messages'
import { MediaSessionContext } from '../model/media-session-context'
import { ComposerIcon } from './composer-icon'
import { GenerationCard } from './generation-card'
import { UserMessageContent } from './user-message-content'
import '@copilotkit/react-core/v2/styles.css'

function TimelineScroller({ children, ref, style, className, ...viewportProps }: ScrollerProps & { className?: string }): JSX.Element {
  return (
    <ScrollArea
      className={className}
      classNames={{
        content: 'block!',
        viewport: 'overscroll-y-contain',
        scrollbar: 'timeline-scrollbar',
        thumb: 'timeline-scrollbar-thumb',
      }}
      type="scroll"
      scrollbars="y"
      scrollbarSize={10}
      viewportRef={ref}
      viewportProps={{ ...viewportProps, style }}
    >
      {children}
    </ScrollArea>
  )
}

const timelineComponents = {
  Header: ({ context }: { context: { header: ReactNode } }) => context.header,
  Footer: ({ context }: { context: { footer: ReactNode } }) => context.footer,
  Scroller: TimelineScroller,
}

export function ConversationTimeline({
  threadId,
  historyMessages,
  activeRun,
  generations,
  pagination: { older, olderStatus, firstItemIndex, loadOlder },
  showingHistory,
  showStartLayout,
  inert,
  disabled,
  error,
  quoteUnavailable,
  onPreview,
  quoteImage,
  quoteVideo,
  videoQuoteUnavailable,
  editGeneration,
  retryGeneration,
}: TimelineState): JSX.Element {
  const sessionId = useContext(MediaSessionContext)
  const timeline = useRef<VirtuosoHandle>(null)
  const streaming = activeRun?.mode === 'agent' && activeRun.pending
  const awaitingReply = streaming && !activeRun.messages?.some(message => message.role === 'assistant' && message.content?.trim())
  const visibleGeneration = showingHistory ? activeRun?.generation : undefined
  const messages = showingHistory
    ? [
        ...historyMessages,
        ...(activeRun?.messages ?? []).filter(message => message.role === 'user' || message.role === 'assistant'),
      ]
    : []
  const latest = messages.at(-1)
  const historyById = useMemo(() => new Map(historyMessages.map(message => [message.id, message])), [historyMessages])
  const grouped = useMemo(() => groupGenerationMessages(historyMessages), [historyMessages])
  const timelineMessages = messages.filter(message => !grouped.children.has(message.id))

  function renderTimelineHeader(): ReactNode {
    if (older === null)
      return null
    return (
      <div className="mx-auto w-[min(calc(100%_-_2*var(--gutter)),var(--column))] grid min-h-[52px] place-items-center">
        {olderStatus === 'loading'
          ? <span role="status">正在加载更早的对话…</span>
          : (
              <Button variant="subtle" onClick={() => void loadOlder()}>
                {olderStatus === 'error'
                  ? '加载失败，重试'
                  : '加载更早的对话'}
              </Button>
            )}
      </div>
    )
  }

  function renderTimelineFooter(): JSX.Element {
    return (
      <div className="mx-auto w-[min(calc(100%_-_2*var(--gutter)),var(--column))]">
        {visibleGeneration && (
          <GenerationCard
            prompt={visibleGeneration.input.prompt}
            details={visibleGeneration}
            artifacts={[]}
            pending={activeRun?.pending}
            queued={activeRun?.mediaJobStatus === 'queued'}
            error={activeRun?.error}
            disabled={disabled}
            onEdit={() => void editGeneration(visibleGeneration)}
            onRetry={activeRun?.mediaJobStatus === 'unknown'
              ? undefined
              : () => void retryGeneration(visibleGeneration)}
          />
        )}
        {awaitingReply && (
          <div
            data-copilotkit=""
            role="status"
            className="agent-waiting flex items-center gap-2 py-2 text-sm"
          >
            <span aria-hidden="true" className="size-3.5 shrink-0 animate-spin rounded-full border border-[#a7a8ac] border-r-transparent motion-reduce:animate-none" />
            <span className="cpk-shimmer min-w-0 break-words">
              {activeRun.readingWebPage
                ? '正在读取网页…'
                : activeRun.searchQuery
                  ? `正在搜索「${activeRun.searchQuery}」`
                  : '思考中…'}
            </span>
          </div>
        )}
      </div>
    )
  }

  return (
    <section
      className="timeline mt-16 min-h-0"
      inert={inert}
      aria-label="对话记录"
      tabIndex={0}
      data-empty={showStartLayout || undefined}
    >
      {showingHistory && (
        <Virtuoso
          key={threadId}
          ref={timeline}
          className="h-full [container-type:inline-size]"
          data={timelineMessages}
          computeItemKey={(_, message) => message.id}
          firstItemIndex={firstItemIndex}
          initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
          followOutput
          totalListHeightChanged={() => timeline.current?.autoscrollToBottom()}
          startReached={() => {
            if (olderStatus === 'idle')
              void loadOlder()
          }}
          components={timelineComponents}
          context={{
            header: renderTimelineHeader(),
            footer: renderTimelineFooter(),
          }}
          itemContent={(_, message) => {
            const artifacts = grouped.groups.get(message.id)
            if (artifacts && message.role === 'user' && typeof message.content === 'string') {
              const generation = Object.hasOwn(generations, message.id)
                ? generations[message.id]
                : undefined
              return (
                <div className="mx-auto w-[min(calc(100%_-_2*var(--gutter)),var(--column))] flow-root px-4">
                  <GenerationCard
                    key={message.id}
                    prompt={message.content}
                    details={generation}
                    artifacts={artifacts}
                    disabled={disabled}
                    onPreview={onPreview}
                    onQuote={quoteImage}
                    onQuoteVideo={quoteVideo}
                    videoQuoteUnavailable={videoQuoteUnavailable}
                    quoteUnavailable={quoteUnavailable}
                    onEdit={generation && (() => void editGeneration(generation))}
                    onRetry={generation && (() => void retryGeneration(generation))}
                  />
                </div>
              )
            }
            const { image, video } = historyById.get(message.id) ?? {}
            return (
              <div className="mx-auto w-[min(calc(100%_-_2*var(--gutter)),var(--column))] flow-root px-4">
                <article
                  key={message.id}
                  className={cn('message mt-0 mb-[34px] leading-[1.65] wrap-anywhere [@media(max-width:600px)]:mb-6 [&.user]:flex [&.user]:justify-end', message.role)}
                  aria-label={message.role === 'user'
                    ? '你'
                    : '回复'}
                >
                  {message.role === 'assistant' && (video
                    ? <video className="block max-h-[70dvh] max-w-full rounded-xl object-contain" src={mediaUrl(sessionId, 'video', video)} aria-label="生成的视频" controls playsInline preload="metadata" />
                    : image
                      ? (
                          <img
                            className="block max-h-[70dvh] max-w-full rounded-xl object-contain"
                            src={mediaUrl(sessionId, 'image', image, 1024)}
                            alt="生成的图片"
                          />
                        )
                      : <Streamdown isAnimating={streaming && latest?.id === message.id}>{message.content ?? ''}</Streamdown>)}
                  {message.role === 'user' && (
                    <div className="group/user-message flex max-w-[min(600px,100%)] flex-col items-end gap-1">
                      <UserMessageContent message={message} />
                      {typeof message.content === 'string' && message.content && (
                        <CopyButton value={message.content}>
                          {({ copied, copy }) => (
                            <Tooltip
                              label={copied ? '已复制' : '复制'}
                            >
                              <ActionIcon
                                aria-label={copied ? '已复制' : '复制消息'}
                                className="rounded-md! bg-transparent! text-white/60! hover:bg-white/6! [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:duration-150 [@media(hover:hover)]:ease-[ease] [@media(hover:hover)]:group-hover/user-message:pointer-events-auto [@media(hover:hover)]:group-hover/user-message:opacity-100 [@media(hover:hover)]:group-focus-within/user-message:pointer-events-auto [@media(hover:hover)]:group-focus-within/user-message:opacity-100"
                                size={24}
                                variant="subtle"
                                color="gray"
                                onClick={copy}
                              >
                                <ComposerIcon name={copied ? 'check' : 'copy'} size={14} />
                              </ActionIcon>
                            </Tooltip>
                          )}
                        </CopyButton>
                      )}
                    </div>
                  )}
                </article>
              </div>
            )
          }}
        />
      )}
      {!showingHistory && !error && (
        <div className="grid h-full place-items-center" role="status" aria-label="正在载入对话">
          <Loader color="gray" size="sm" aria-hidden="true" />
        </div>
      )}
    </section>
  )
}
