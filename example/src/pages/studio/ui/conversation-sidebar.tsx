import type { CSSProperties, HTMLAttributes, JSX } from 'react'
import type { SidebarState } from '../model/studio-state'
import type { ChatThread } from '@/shared/api'
import { ActionIcon, Button, Drawer, Menu, Modal, ScrollArea, Text, Tooltip } from '@mantine/core'
import { useDisclosure, useWindowEvent } from '@mantine/hooks'
import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { useCallback, useEffect, useRef, useState } from 'react'

interface SidebarProps extends SidebarState {
  resizeHandle: HTMLAttributes<HTMLDivElement> & { 'data-dragging'?: boolean }
}

const runningLabels = {
  agent: '回复中',
  image: '生图中',
  video: '生视频中',
}

const titleSegmenter = new Intl.Segmenter()

export function ConversationTitle({ title }: { title: string }): JSX.Element {
  const characters = Array.from(titleSegmenter.segment(title), part => part.segment)
  const label = characters.length > 20
    ? `${characters.slice(0, 19).join('')}…`
    : title
  return <h1 className="m-0 min-w-0 max-w-[20em] truncate text-sm/5 font-medium" title={title} aria-label={title}>{label}</h1>
}

function HistoryTitle({ title }: { title: string }): JSX.Element {
  const viewportRef = useRef<HTMLSpanElement>(null)
  const trackRef = useRef<HTMLSpanElement>(null)
  const [animation, setAnimation] = useState<CSSProperties>()

  useEffect(() => {
    const viewport = viewportRef.current
    const track = trackRef.current
    if (!viewport || !track)
      return

    const observer = new ResizeObserver(() => {
      const width = viewport.getBoundingClientRect().width
      const distance = track.getBoundingClientRect().width - width
      if (width <= 0 || distance < 1) {
        setAnimation(undefined)
        return
      }

      const fontSize = Number.parseFloat(getComputedStyle(track).fontSize)
      setAnimation({
        '--thread-title-distance': `${distance}px`,
        '--thread-title-duration': `${distance / (2 * fontSize)}s`,
      } as CSSProperties)
    })
    observer.observe(viewport)
    observer.observe(track)
    return () => observer.disconnect()
  }, [])

  return (
    <span ref={viewportRef} className="thread-title relative block overflow-hidden" data-overflow={animation ? true : undefined} style={animation}>
      <span className="thread-title-label block whitespace-nowrap">{title}</span>
      <span ref={trackRef} className="thread-title-track pointer-events-none absolute inset-bs-0 start-0 w-max whitespace-nowrap" aria-hidden="true">{title}</span>
    </span>
  )
}

export function ConversationSidebar({ resizeHandle, threads, pageStatus, nextCursor, onLoadMore, current, title, busy, running, onSelect, onRename, onDelete, onNew }: SidebarProps): JSX.Element {
  const [opened, { open, close }] = useDisclosure(false)
  const [menuId, setMenuId] = useState<string | null>(null)
  const [editing, setEditing] = useState<ChatThread | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ChatThread | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const listViewport = useRef<HTMLDivElement>(null)
  const editActive = useRef(false)
  const trigger = useRef<HTMLButtonElement | null>(null)

  const watchListEnd = useCallback((element: HTMLDivElement | null) => {
    if (!element)
      return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting)
        onLoadMore()
    }, { root: listViewport.current })
    observer.observe(element)
    return () => observer.disconnect()
  }, [onLoadMore])

  useWindowEvent('resize', () => {
    if (opened && window.innerWidth > 540) {
      setMenuId(null)
      close()
    }
  })

  function select(id: string): void {
    onSelect(id)
    close()
  }

  function finishRename(value: string, returnFocus: boolean): void {
    if (!editing || !editActive.current)
      return
    editActive.current = false
    setEditing(null)
    if (returnFocus)
      trigger.current?.focus()
    const title = value.trim()
    if (!title || title === editing.title)
      return
    setSaving(true)
    void onRename(editing.id, title)
      .catch((cause: unknown) => setError(cause instanceof Error
        ? cause.message
        : '重命名失败，请重试。'))
      .finally(() => setSaving(false))
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget || deleting || busy || running.get(deleteTarget.id)?.pending)
      return
    setDeleting(true)
    setError('')
    try {
      await onDelete(deleteTarget.id)
      setDeleteTarget(null)
    }
    catch (cause) {
      setError(cause instanceof Error
        ? cause.message
        : '删除失败，请重试。')
    }
    finally {
      setDeleting(false)
    }
  }

  function cancelDelete(): void {
    if (!deleting) {
      setDeleteTarget(null)
      setError('')
      trigger.current?.focus()
    }
  }

  const brand = (
    <span className="flex items-center gap-2 text-base/5 font-bold text-[#f1f1f2]">
      <img src="/pi-logo.svg" alt="" width={16} height={16} />
      Pi Agent
    </span>
  )
  const menu = (
    <>
      <Button
        fullWidth
        variant="default"
        justify="flex-start"
        className="h-8! rounded-lg! border-0! bg-[#ffffff0d]! px-2! text-start text-[13px]! font-normal! text-white! hover:bg-[#ffffff12]!"
        classNames={{ section: 'data-[position=left]:me-2!' }}
        disabled={busy}
        leftSection={(
          <svg aria-hidden="true" width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round">
            <path d="M8 2.5v11m-5.5-5.5h11" />
          </svg>
        )}
        onClick={() => {
          onNew()
          close()
        }}
      >
        新对话
      </Button>
      <Text size="xs" className="mt-3! flex min-h-8 items-center px-2 text-xs/[18px]! font-medium text-[#fff9]!">最近对话</Text>
      <ScrollArea
        className="conversation-history-scroll -mx-3 min-h-0 flex-1"
        type="scroll"
        scrollHideDelay={0}
        scrollbarSize={10}
        scrollbars="y"
        classNames={{
          viewport: 'px-3',
          content: 'block!',
          scrollbar: 'conversation-history-scrollbar',
          thumb: 'conversation-history-thumb',
        }}
        viewportRef={listViewport}
        onScrollPositionChange={({ y }) => {
          const viewport = listViewport.current
          if (pageStatus === 'idle' && viewport && y + viewport.clientHeight >= viewport.scrollHeight - 1)
            onLoadMore()
        }}
      >
        <nav className="grid gap-0.5" aria-label="最近对话">
          {threads.map((thread) => {
            const run = running.get(thread.id)
            return (
              <div
                key={thread.id}
                className="thread-row relative flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 data-[active]:bg-[#ffffff0d] [&:is(:hover,:focus-within,[data-menu-open])]:bg-[#ffffff12]!"
                data-active={thread.id === current || undefined}
                data-menu-open={menuId === thread.id || undefined}
              >
                <span className="grid size-[18px] flex-none place-items-center text-[#fff9]" aria-hidden="true">
                  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 7.6a6 6 0 0 1-8.8 5.3L2.4 14l.8-2.8A6 6 0 1 1 14 7.6Z" />
                    <path d="M5.3 7.8h.1m2.5 0h.1m2.5 0h.1" strokeWidth={1.5} />
                  </svg>
                </span>
                {editing?.id === thread.id
                  ? (
                      <input
                        autoFocus
                        aria-label="对话名称"
                        className="h-7 min-w-0 flex-1 border-0 text-start text-[13px]/5 text-[#f1f1f2] [font-family:inherit] [font-weight:inherit] rounded-sm bg-[#19191a] px-1 outline outline-[#858589]"
                        defaultValue={editing.title}
                        onFocus={event => event.currentTarget.select()}
                        onChange={(event) => {
                          if (!(event.nativeEvent as InputEvent).isComposing)
                            event.currentTarget.value = Array.from(event.currentTarget.value).slice(0, 20).join('')
                        }}
                        onCompositionEnd={(event) => {
                          event.currentTarget.value = Array.from(event.currentTarget.value).slice(0, 20).join('')
                        }}
                        onBlur={event => finishRename(event.currentTarget.value, false)}
                        onKeyDown={(event) => {
                          event.stopPropagation()
                          if (event.nativeEvent.isComposing || event.keyCode === 229)
                            return
                          if (event.key === 'Enter' || event.key === 'Escape') {
                            event.preventDefault()
                            finishRename(event.key === 'Escape'
                              ? ''
                              : event.currentTarget.value, true)
                          }
                        }}
                      />
                    )
                  : (
                      <button
                        type="button"
                        className="h-7 min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-start text-[13px]/5 text-[#f1f1f2] [font-family:inherit] [font-weight:inherit] before:absolute before:inset-0 before:content-[''] disabled:cursor-default"
                        aria-current={thread.id === current
                          ? 'page'
                          : undefined}
                        disabled={busy}
                        onClick={() => select(thread.id)}
                        title={thread.title}
                      >
                        <HistoryTitle key={thread.title} title={thread.title} />
                      </button>
                    )}
                {run?.pending && <span className="flex-none rounded-[5px] bg-[#ffffff12] px-1.5 text-[11px]/[18px] text-[#d7d9dc]" role="status">{runningLabels[run.mode]}</span>}
                <span className="thread-more-slot relative -ms-2 h-5 w-0 flex-none overflow-hidden">
                  <Menu
                    opened={menuId === thread.id}
                    onChange={open => setMenuId(previous => open
                      ? thread.id
                      : previous === thread.id
                        ? null
                        : previous)}
                    position="bottom-start"
                    offset={4}
                    width={160}
                    radius={12}
                    zIndex={310}
                    withinPortal
                    returnFocus={!editing && !deleteTarget}
                    classNames={{
                      dropdown: 'flex flex-col gap-0.5 border border-solid border-[#38393b]! bg-[#222324]! p-1! shadow-[0_6px_20px_#0004]!',
                      item: 'min-h-8 rounded-lg! px-2! py-1.5! text-[13px]/5! text-[#eeede8]! [&:is(:hover,[data-hovered],:focus-visible):not(:disabled)]:bg-[#ffffff12]! disabled:opacity-45!',
                    }}
                  >
                    <Menu.Target>
                      <ActionIcon
                        className="absolute! inset-0 h-full! text-[#dddde0]!"
                        size={16}
                        variant="subtle"
                        color="gray"
                        aria-label={`更多操作：${thread.title}`}
                        disabled={busy}
                        onFocus={event => trigger.current = event.currentTarget}
                        onClick={event => trigger.current = event.currentTarget}
                      >
                        <svg aria-hidden="true" width={16} height={16} viewBox="0 0 16 16" fill="currentColor">
                          <circle cx="3" cy="8" r="1.2" />
                          <circle cx="8" cy="8" r="1.2" />
                          <circle cx="13" cy="8" r="1.2" />
                        </svg>
                      </ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item onClick={() => select(thread.id)}>打开</Menu.Item>
                      <Menu.Item
                        disabled={saving}
                        onClick={() => {
                          setError('')
                          editActive.current = true
                          setEditing(thread)
                        }}
                      >
                        重命名
                      </Menu.Item>
                      <Menu.Item
                        disabled={run?.pending || saving}
                        title={run?.pending ? '任务完成后可删除此对话' : undefined}
                        onClick={() => {
                          setError('')
                          setDeleteTarget(thread)
                        }}
                      >
                        删除
                      </Menu.Item>
                    </Menu.Dropdown>
                  </Menu>
                </span>
              </div>
            )
          })}
        </nav>
        {pageStatus === 'idle' && <div key={nextCursor} ref={watchListEnd} className="h-px" aria-hidden="true" />}
        {pageStatus === 'loading' && <Text size="xs" className="p-2" role="status">正在加载对话…</Text>}
        {pageStatus === 'error' && <Button size="compact-xs" variant="subtle" onClick={onLoadMore}>加载失败，重试</Button>}
      </ScrollArea>
      {error && !deleteTarget && <p className="my-2 text-[13px] text-[#ffa8a8]" role="alert">{error}</p>}
    </>
  )
  const consoleEntry = (
    <div className="mt-auto flex shrink-0 justify-end pt-2">
      <Tooltip label="控制台">
        <ActionIcon component={Link} to="/console" aria-label="控制台" variant="subtle" color="gray" size={32}>
          <svg aria-hidden="true" width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M10 3h4l.7 2.5 1.8 1 2.5-.7 2 3.4-1.8 1.9V13l1.8 1.8-2 3.4-2.5-.7-1.8 1L14 21h-4l-.7-2.5-1.8-1-2.5.7-2-3.4L4.8 13v-1.9L3 9.2l2-3.4 2.5.7 1.8-1Z" />
          </svg>
        </ActionIcon>
      </Tooltip>
    </div>
  )
  return (
    <>
      <aside id="conversation-sidebar" className="relative flex min-h-0 flex-col bg-[#121212] px-3 pb-3.5 [border-inline-end:1px_solid_#ffffff14] [@media(max-width:540px)]:hidden" aria-label="会话栏">
        <div
          {...resizeHandle}
          aria-label="调整侧栏宽度"
          aria-controls="conversation-sidebar"
          className="conversation-sidebar-resize absolute inset-y-0 -right-1 z-2 w-2 cursor-col-resize touch-none outline-none select-none"
        />
        {resizeHandle['data-dragging'] && <div aria-hidden="true" className="fixed inset-0 z-1000 cursor-col-resize touch-none select-none" />}
        <div className="flex min-h-16! shrink-0 items-center ps-[22px]! -mx-3">{brand}</div>
        {!opened && menu}
        {consoleEntry}
      </aside>
      <div className="absolute inset-x-0 top-0 z-2 hidden h-16 items-center gap-3 px-5 [@media(max-width:540px)]:flex">
        <ActionIcon size={32} aria-label="打开会话栏" variant="default" onClick={open}>
          <svg aria-hidden="true" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M9 3v18" />
          </svg>
        </ActionIcon>
        <ConversationTitle title={title} />
      </div>
      {opened && (
        <Drawer
          opened={opened}
          onClose={() => {
            setMenuId(null)
            close()
          }}
          closeOnEscape={!menuId && !editing && !deleteTarget}
          title={brand}
          size="min(240px, calc(100vw - 48px))"
          classNames={{
            header: cn('flex min-h-16! shrink-0 items-center ps-[22px]!', 'bg-[#121212]!'),
            content: 'bg-[#121212]! [border-inline-end:1px_solid_#ffffff14]',
            body: 'flex h-[calc(100dvh-64px)] flex-col px-3!',
          }}
        >
          {menu}
          {consoleEntry}
        </Drawer>
      )}
      <Modal
        opened={!!deleteTarget}
        onClose={cancelDelete}
        title="删除对话"
        size={380}
        centered
        withCloseButton={false}
        closeOnEscape={!deleting}
        closeOnClickOutside={!deleting}
        zIndex={320}
        radius="md"
        classNames={{ content: 'bg-[#242526]!', header: 'bg-[#242526]!' }}
      >
        <p className="m-0 wrap-anywhere text-sm text-[#dddde0]">
          确定删除“
          {deleteTarget?.title}
          ”？删除后无法恢复。
        </p>
        {error && deleteTarget && <p className="my-2 text-[13px] text-[#ffa8a8]" role="alert">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="subtle" color="gray" disabled={deleting} onClick={cancelDelete}>取消</Button>
          <Button
            color="red"
            disabled={deleting || busy || (deleteTarget
              ? running.get(deleteTarget.id)?.pending
              : false)}
            onClick={() => void confirmDelete()}
          >
            删除
          </Button>
        </div>
      </Modal>
    </>
  )
}
