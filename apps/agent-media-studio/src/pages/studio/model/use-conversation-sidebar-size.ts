import type { HTMLAttributes, KeyboardEvent, PointerEvent as ReactPointerEvent, RefCallback } from 'react'
import { useSplitter } from '@mantine/hooks'
import { useEffect, useEffectEvent, useRef, useState } from 'react'

const preferenceKey = 'pi:conversation-sidebar:width'

export function clampSidebarWidth(width: number, viewport = window.innerWidth): number {
  const maximum = Math.max(200, Math.min(400, viewport - 560))
  return Math.round(Math.max(200, Math.min(maximum, width)))
}

function readWidth(): number {
  try {
    const value = localStorage.getItem(preferenceKey)?.trim() ?? ''
    if (/^[+-]?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)))
      return clampSidebarWidth(Number(value))
  }
  catch { /* Storage can be unavailable in private browsing. */ }
  return clampSidebarWidth(240)
}

export function useConversationSidebarSize(): {
  ref: RefCallback<HTMLElement>
  width: number
  handle: HTMLAttributes<HTMLDivElement> & { 'ref': RefCallback<HTMLElement>, 'data-dragging': boolean }
} {
  const [width, setWidth] = useState(240)
  const [max, setMax] = useState(400)
  const drag = useRef<{ pointerId: number, handle: HTMLElement, startWidth: number, released: boolean } | null>(null)

  function commit(next: number, previous: number): void {
    setWidth(next)
    if (next !== previous) {
      try {
        localStorage.setItem(preferenceKey, String(next))
      }
      catch { /* Keep the chosen width for this session. */ }
    }
  }

  const splitter = useSplitter<HTMLElement>({
    panels: [
      { defaultSize: '240px', min: '200px', max: `${max}px` },
      { defaultSize: 100 },
    ],
    sizes: [`${width}px`, 100],
    step: '16px',
    shiftStep: '16px',
    resetOnDoubleClick: false,
    onSizeChange: ([size]) => {
      const next = clampSidebarWidth(Number.parseFloat(String(size)))
      if (drag.current)
        setWidth(next)
      else
        commit(next, width)
    },
    onResizeEnd: (_, [size]) => {
      const state = drag.current
      drag.current = null
      if (!state)
        return
      if (state.handle.hasPointerCapture(state.pointerId))
        state.handle.releasePointerCapture(state.pointerId)
      if (state.released)
        commit(clampSidebarWidth(Number.parseFloat(String(size))), state.startWidth)
      else
        setWidth(clampSidebarWidth(state.startWidth))
    },
  })
  const handle = splitter.getHandleProps({ index: 0 })
  const cancel = useEffectEvent(() => {
    const state = drag.current
    if (state) {
      // Detaching the handle stops Mantine's document listeners and pending animation frame.
      handle.ref(null)
      handle.ref(state.handle)
    }
  })

  useEffect(() => {
    setWidth(readWidth())
    setMax(clampSidebarWidth(400))
    const controller = new AbortController()
    const capture = { signal: controller.signal, capture: true }
    window.addEventListener('resize', () => {
      cancel()
      setMax(clampSidebarWidth(400))
      setWidth(clampSidebarWidth)
    }, capture)
    window.addEventListener('blur', cancel, { signal: controller.signal })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden)
        cancel()
    }, capture)
    window.addEventListener('keydown', (event) => {
      if (drag.current && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }, capture)
    const pointerEvent = (event: PointerEvent): void => {
      const state = drag.current
      if (!state)
        return
      if (event.pointerId !== state.pointerId) {
        // Mantine listens on document and would otherwise consume a second touch.
        event.stopPropagation()
        return
      }
      if (event.type === 'pointerup')
        state.released = true
      else if (event.type === 'pointercancel' || event.type === 'lostpointercapture')
        cancel()
    }
    for (const type of [
      'pointermove',
      'pointerup',
      'pointercancel',
      'lostpointercapture',
    ] as const)
      window.addEventListener(type, pointerEvent, capture)
    return () => controller.abort()
  }, [])

  return {
    ref: splitter.ref,
    width,
    handle: {
      ...handle,
      'aria-orientation': 'vertical' as const,
      'aria-valuenow': width,
      'aria-valuemax': max,
      'data-dragging': splitter.activeHandle === 0,
      'onKeyDown': (event: KeyboardEvent) => {
        if (!drag.current)
          handle.onKeyDown(event)
      },
      'onPointerDownCapture': (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || drag.current) {
          event.stopPropagation()
          return
        }
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {
          pointerId: event.pointerId,
          handle: event.currentTarget,
          startWidth: width,
          released: false,
        }
      },
    },
  }
}
