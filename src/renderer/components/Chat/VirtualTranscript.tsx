import React, { createContext, useCallback, useContext, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { TimelineItem } from '@shared/types'
import { TranscriptNavigator } from './TranscriptNavigator'
import {
  readingPosition, readingTop, transcriptRows, transcriptWindow, type MessagePart, type ReadingPosition
} from './transcript'

interface RowValues {
  expanded: boolean | undefined
  selected: number | 'custom'
  customText: string
}

interface ViewState {
  position: ReadingPosition
  height: number
  activity: string
  sizes: Map<string, number>
  overrides: Map<string, Partial<RowValues>>
}

// No message objects or DOM nodes survive a view change. Keep measurements and
// explicit choices for recently opened conversations, isolated by agent.
const views = new Map<string, ViewState>()
const RowContext = createContext<{ key: string; overrides: ViewState['overrides'] } | null>(null)

export function useRowValue<K extends keyof RowValues>(key: K, initial: RowValues[K]) {
  const row = useContext(RowContext)
  const [value, setValue] = useState<RowValues[K]>(() => row?.overrides.get(row.key)?.[key] ?? initial)
  return [value, (next: RowValues[K]) => {
    if (row) row.overrides.set(row.key, { ...row.overrides.get(row.key), [key]: next })
    setValue(next)
  }] as const
}

export interface TranscriptHandle {
  latest: () => void
}

interface Props {
  ref?: React.Ref<TranscriptHandle>
  scope: string
  messages: TimelineItem[]
  imageActivity: string
  renderMessage: (item: TimelineItem, part?: MessagePart) => React.ReactNode
  children: React.ReactNode
}

/** The message window and the album share a single vertical scrollbar. */
export function VirtualTranscript({ ref, scope, messages, imageActivity, renderMessage, children }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const tail = messages.at(-1)
  const activity = [messages.length, tail?.id, tail?.content.length, tail?.reasoning?.length,
    tail?.blocks?.length, tail?.toolCalls?.length, tail?.isStreaming, imageActivity].join(':')
  const [view] = useState<ViewState>(() => {
    const saved = views.get(scope)
    if (!saved) return {
      position: { atEnd: true, offset: 0 }, height: 800, activity,
      sizes: new Map(), overrides: new Map()
    }
    // When new output arrived while away, paint the saved anchor first.
    return { ...saved, position: { ...saved.position, atEnd: saved.position.atEnd && saved.activity === activity } }
  })
  const [revision, measure] = useReducer(n => n + 1, 0)
  const [scrollRevision, redraw] = useReducer(n => n + 1, 0)
  const rows = useMemo(() => transcriptRows(messages, view.sizes), [messages, view, revision])
  const top = readingTop(rows, view.position, view.height)
  const { from, to, before, after } = transcriptWindow(rows, top, view.height)
  const frame = useRef(0)
  const applied = useRef<number>(undefined)
  const resize = useRef<ResizeObserver>(null)
  const observeRow = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    resize.current?.observe(node)
    return () => resize.current?.unobserve(node)
  }, [])

  function capture() {
    const el = viewport.current!
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop < 3
    view.position = readingPosition(rows, el.scrollTop, bottom)
  }

  function onScroll() {
    // Programmatic scroll events arrive after layout. A composer or image
    // resize in between must not be mistaken for the user scrolling up.
    const alreadyApplied = viewport.current!.scrollTop === applied.current
    applied.current = undefined
    if (alreadyApplied) return
    capture()
    const next = transcriptWindow(rows, viewport.current!.scrollTop, view.height)
    if (next.from !== from || next.to !== to) flushSync(redraw)
  }

  useLayoutEffect(() => {
    const el = viewport.current!
    el.scrollTop = view.position.atEnd ? el.scrollHeight : top
    applied.current = el.scrollTop
    capture()
    view.activity = activity
  }, [rows, from, to, top, activity, scrollRevision])

  useLayoutEffect(() => {
    const el = viewport.current!
    const observer = resize.current = new ResizeObserver(entries => {
      let changed = false
      for (const entry of entries) {
        const node = entry.target as HTMLElement
        const key = node.dataset.transcriptRow
        if (key) {
          const height = node.getBoundingClientRect().height
          if (view.sizes.get(key) !== height) {
            view.sizes.set(key, height)
            changed = true
          }
        }
      }
      if (changed) measure()
      if (el.clientHeight !== view.height) {
        view.height = el.clientHeight
        redraw()
      }
      if (view.position.atEnd) {
        el.scrollTop = el.scrollHeight
        applied.current = el.scrollTop
      }
    })
    observer.observe(el)
    observer.observe(content.current!)
    for (const node of list.current!.children) observer.observe(node)
    return () => {
      observer.disconnect()
      resize.current = null
    }
  }, [view])

  const [catchUp] = useState(() => view.activity !== activity)
  const stop = () => cancelAnimationFrame(frame.current)
  const latest = useCallback(() => {
    cancelAnimationFrame(frame.current)
    view.position = { offset: 0, atEnd: true }
    redraw()
  }, [view])
  useImperativeHandle(ref, () => ({ latest }), [latest])
  function jump(index: number) {
    stop()
    view.position = { key: rows[index].key, index, offset: 0, atEnd: false }
    redraw()
  }
  useLayoutEffect(() => {
    const el = viewport.current!
    views.delete(scope)
    views.set(scope, view)
    if (views.size > 40) views.delete(views.keys().next().value!)
    if (!catchUp) return
    // Measure the old viewport first. Keep targeting the real bottom as new
    // rows are measured during the animation, and yield immediately to input.
    frame.current = requestAnimationFrame(start => {
      const initial = el.scrollTop
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      function advance(now: number) {
        const fraction = reducedMotion ? 1 : Math.min(1, (now - start) / 320)
        const end = el.scrollHeight - el.clientHeight
        // Paint each destination window together with its scroll offset. A
        // native smooth scroll would animate through unmounted rows.
        view.position = { offset: end - (end - initial) * (1 - fraction) ** 3, atEnd: fraction === 1 }
        flushSync(redraw)
        if (fraction < 1) frame.current = requestAnimationFrame(advance)
      }
      frame.current = requestAnimationFrame(advance)
    })
    return stop
  }, [scope, view, catchUp])

  return (
    <div className="ag-transcript-frame">
      <div ref={viewport} onScroll={onScroll} onWheel={stop} onPointerDown={stop} onKeyDown={stop}
        className="ag-transcript-scroll">
        <div ref={content} className="ag-transcript w-full max-w-[896px] mx-auto">
          <div ref={list} style={{ paddingTop: before, paddingBottom: after }}>
            {rows.slice(from, to).map(({ key, item, part }, i) => (
              <div key={key} ref={observeRow} data-transcript-row={key} data-row-index={from + i}
                className={part && !part.last ? 'pb-2' : 'pb-6 sm:pb-8'}>
                <RowContext.Provider value={{ key, overrides: view.overrides }}>
                  {renderMessage(item, part)}
                </RowContext.Provider>
              </div>
            ))}
          </div>
          <div className="space-y-6 sm:space-y-8">{children}</div>
        </div>
      </div>
      {rows.length > 0 && <TranscriptNavigator rows={rows} viewport={viewport} list={list} jump={jump} latest={latest} />}
    </div>
  )
}
