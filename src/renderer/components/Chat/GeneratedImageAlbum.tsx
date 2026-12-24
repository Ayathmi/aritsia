import { memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Images, Layers, TriangleAlert } from 'lucide-react'
import type { Locale } from '@shared/types'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { AnchoredPopover } from '../ui/AnchoredPopover'
import { ChatDialog } from './ChatDialog'
import { GeneratedImageCard, ImageProblem, type AlbumTools } from './GeneratedImageCard'
import { AlbumImageActions } from './AlbumImageActions'
import { albumKeyStep, albumSwipeStep, layerLabel, type AlbumEntry } from './image-album'

interface Props {
  ref?: Ref<AlbumHandle>
  workspaceId: string
  locale: Locale
  entries: AlbumEntry[]
  tools?: AlbumTools
}

export interface AlbumHandle {
  reveal: () => void
}

interface ImageMenu {
  x: number
  y: number
  path: string
}

function useImageGestures() {
  const [menu, setMenu] = useState<ImageMenu>()
  const press = useRef<{ timer: number; x: number; y: number }>(undefined)
  const swipe = useRef<{ id: number; x: number; y: number }>(undefined)
  const held = useRef(false)
  const cancelPress = useCallback(() => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = undefined
  }, [])
  const cancel = useCallback(() => {
    cancelPress()
    swipe.current = undefined
  }, [cancelPress])
  useEffect(() => cancel, [cancel])
  const events = useCallback((path: string, step?: (delta: number) => void): React.HTMLAttributes<HTMLButtonElement> => ({
    // Only the detail image claims horizontal movement. The strip scrolls natively.
    style: step && { touchAction: 'pan-y pinch-zoom' },
    onContextMenu: event => {
      event.preventDefault()
      event.stopPropagation()
      if (press.current) held.current = true
      cancel()
      const bounds = event.currentTarget.getBoundingClientRect()
      setMenu({ x: event.clientX || bounds.left, y: event.clientY || bounds.bottom, path })
    },
    onPointerDown: event => {
      cancel()
      held.current = !event.isPrimary
      if (!event.isPrimary || event.pointerType !== 'touch') return
      const { clientX: x, clientY: y } = event
      if (step) swipe.current = { id: event.pointerId, x, y }
      press.current = { x, y, timer: window.setTimeout(() => {
        swipe.current = undefined
        held.current = true
        setMenu({ x, y, path })
      }, 500) }
    },
    onPointerMove: event => {
      const start = press.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
        cancelPress()
        if (swipe.current) held.current = true
      }
    },
    onPointerUp: event => {
      const start = swipe.current
      cancel()
      if (!start || start.id !== event.pointerId) return
      const delta = albumSwipeStep(event.clientX - start.x, event.clientY - start.y)
      if (delta) {
        held.current = true
        step?.(delta)
      }
    },
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture: event => {
      if (!held.current || !event.detail) return
      event.preventDefault()
      event.stopPropagation()
      held.current = false
    }
  }), [cancel, cancelPress])
  return { menu, dismiss: () => setMenu(undefined), events }
}

// Reuse visible thumbnails while the assistant streams text, including the
// file-URL conversion across the native bridge.
const Thumbnail = memo(function Thumbnail({ path, label, index, zh, preview, warning, layered, events, select }: {
  path: string
  label: string
  index: number
  zh: boolean
  preview: boolean
  warning: boolean
  layered: boolean
  events: ReturnType<typeof useImageGestures>['events']
  select: (path: string) => void
}) {
  return (
    <button data-path={path} type="button" aria-haspopup="dialog" title={label}
      className="app-no-drag relative size-24 shrink-0 snap-start overflow-hidden rounded-xl bg-checkerboard outline-offset-[-2px] transition-opacity hover:opacity-85 sm:size-28"
      onClick={() => select(path)} {...events(path)}>
      <img src={window.aritsia.toFileUrl(path)} alt={label}
        decoding="async" loading="lazy" draggable={false} className="size-full select-none object-cover" />
      <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/75 px-2 pb-1 pt-4 text-xs tabular-nums text-white">
        {index + 1}
        {preview && <span>{zh ? '预览' : 'Preview'}</span>}
        {warning ? <TriangleAlert size={14} aria-label={zh ? '部分结果' : 'Partial results'} className="ml-auto" />
          : layered && <Layers size={14} className="ml-auto" />}
      </span>
    </button>
  )
})

export function GeneratedImageAlbum({ ref, entries, workspaceId, locale, tools }: Props) {
  const zh = locale === 'zh_CN'
  const title = zh ? '生成相册' : 'Generated images'
  const trackId = useId()
  const root = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const point = useRef<HTMLSpanElement>(null)
  const [expanded, setExpanded] = useState(true)
  const [zoomed, setZoomed] = useState(false)
  const [selectedPath, select] = useState<string>()
  const selectedIndex = entries.findIndex(e => e.image.path === selectedPath)
  const selected = entries[selectedIndex]
  const { menu, dismiss, events } = useImageGestures()
  const menuEntry = menu && entries.find(e => e.image.path === menu.path)
  const latest = entries.at(-1)?.item
  const close = () => { setZoomed(false); select(undefined) }
  const back = () => zoomed ? setZoomed(false) : close()
  useAndroidBackHandler(!!selected, back)
  const counter = useRef<HTMLSpanElement>(null)
  // The last focused control may be replaced on a slide change or menu dismissal.
  useLayoutEffect(() => {
    if (document.activeElement === document.body && !menu) {
      counter.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true })
    }
  }, [selectedPath, menu])

  // Follow new results only while already at the end. A user browsing earlier
  // images keeps the same file in view even when concurrent requests reorder.
  const anchor = useRef<{ path: string; offset: number }>(undefined)
  const reveal = useRef(false)
  useImperativeHandle(ref, () => ({
    reveal() {
      if (expanded) root.current?.scrollIntoView({ block: 'nearest' })
      else {
        reveal.current = true
        setExpanded(true)
      }
    }
  }), [expanded])

  const [edges, setEdges] = useState({ start: true, end: true })
  const measure = () => {
    const el = track.current
    if (!el?.clientWidth) return
    const start = el.scrollLeft < 1
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2
    setEdges(old => old.start === start && old.end === end ? old : { start, end })
    const first = el.firstElementChild as HTMLElement
    if (!first || end) anchor.current = undefined
    else {
      const stride = (first.nextElementSibling as HTMLElement | null)?.offsetLeft ?? first.offsetWidth
      const index = Math.floor(el.scrollLeft / stride)
      const child = el.children[index] as HTMLElement
      if (child) anchor.current = { path: child.dataset.path!, offset: el.scrollLeft - child.offsetLeft }
    }
  }

  const order = entries.map(entry => entry.image.path).join('\0')
  useLayoutEffect(() => {
    const el = track.current
    if (!el) return
    const restore = () => {
      if (!el.clientWidth) return
      const saved = anchor.current
      if (selectedIndex >= 0) {
        const thumb = el.children[selectedIndex] as HTMLElement
        if (thumb.offsetLeft < el.scrollLeft) el.scrollLeft = thumb.offsetLeft
        else if (thumb.offsetLeft + thumb.offsetWidth > el.scrollLeft + el.clientWidth) {
          el.scrollLeft = thumb.offsetLeft + thumb.offsetWidth - el.clientWidth
        }
      } else if (!saved) el.scrollLeft = el.scrollWidth
      else {
        const child = Array.from(el.children).find(el => el.getAttribute('data-path') === saved.path) as HTMLElement | undefined
        if (child) el.scrollLeft = child.offsetLeft + saved.offset
      }
      measure()
    }
    restore()
    if (reveal.current) {
      root.current?.scrollIntoView({ block: 'nearest' })
      reveal.current = false
    }
    const resize = new ResizeObserver(restore)
    resize.observe(el)
    return () => resize.disconnect()
  }, [expanded, order, selectedIndex])

  const move = (direction: number) => {
    const el = track.current!
    el.scrollBy({ left: direction * el.clientWidth * 0.84, behavior: 'smooth' })
  }
  const previous = zh ? '上一张' : 'Previous image'
  const next = zh ? '下一张' : 'Next image'
  const step = (delta: number) => {
    const entry = entries[selectedIndex + delta]
    if (entry) select(entry.image.path)
  }
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (menu || entries.length < 2 || (event.target as HTMLElement).closest(
      'input, textarea, select, [contenteditable=true], [role=slider], [role=menu]'
    )) return
    const delta = albumKeyStep(event)
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    step(delta)
  }
  const imageEvents = selected && events(selected.image.path,
    entries.length > 1 && window.aritsia.platform === 'android' ? step : undefined)
  return (
    <section ref={root} className="min-w-0" data-no-sidebar-swipe="true" aria-label={title}>
      <div className="flex items-center gap-2">
        <button type="button" aria-expanded={expanded} aria-controls={trackId}
          className="ag-toolbar-action mr-auto" onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <Images size={16} />{title}
          <span className="text-ag-secondary tabular-nums">{entries.length}</span>
        </button>
        {expanded && !(edges.start && edges.end) && <>
          <button type="button" className="md-icon-button" disabled={edges.start}
            aria-label={zh ? '向左滚动' : 'Scroll left'} onClick={() => move(-1)}><ChevronLeft size={18} /></button>
          <button type="button" className="md-icon-button" disabled={edges.end}
            aria-label={zh ? '向右滚动' : 'Scroll right'} onClick={() => move(1)}><ChevronRight size={18} /></button>
        </>}
      </div>
      {latest?.role === 'image_result' && <ImageProblem item={latest} locale={locale} />}
      {expanded && (
        <div id={trackId} ref={track} onScroll={measure}
          className="relative flex snap-x snap-proximity gap-2 overflow-x-auto overscroll-x-contain pb-2 pt-1"
          onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            const thumb = event.target as HTMLElement
            const neighbor = event.key === 'ArrowLeft' ? thumb.previousElementSibling : thumb.nextElementSibling
            if (neighbor instanceof HTMLElement) neighbor.focus()
          }}
        >
          {entries.map((entry, index) => {
            const { image, item } = entry
            return <Thumbnail key={image.path} path={image.path} index={index} zh={zh} select={select} events={events}
              label={layerLabel(entry, locale) || (zh ? `第 ${index + 1} 张` : `Image ${index + 1}`)}
              preview={image.receipt?.stage === 'preview'}
              warning={!!(item.interrupted || item.error || image.receipt?.outcome)}
              layered={!!(image.geminiLayer || image.layeredSvgPath)} />
          })}
        </div>
      )}

      {selected && (
        <ChatDialog key={zoomed ? 'view' : 'detail'} icon={Images} title={zh ? '图像详情' : 'Image details'}
          className={zoomed ? 'overflow-hidden' : 'max-w-[920px]'} immersive={zoomed} onClose={back} onKeyDown={onKeyDown}
          toolbar={entries.length > 1 && <>
            <button type="button" className="md-icon-button" aria-label={previous} aria-keyshortcuts="ArrowLeft" disabled={!selectedIndex}
              onClick={() => step(-1)}><ChevronLeft size={18} /></button>
            <span ref={counter} aria-live="polite" className="self-center text-xs text-ag-secondary tabular-nums">{selectedIndex + 1} / {entries.length}</span>
            <button type="button" className="md-icon-button" aria-label={next} aria-keyshortcuts="ArrowRight" disabled={selectedIndex === entries.length - 1}
              onClick={() => step(1)}><ChevronRight size={18} /></button>
          </>}>
          {zoomed ? (
            <button type="button" className="app-no-drag flex size-full min-h-0 cursor-zoom-out select-none items-center justify-center"
              aria-label={zh ? '缩小图像' : 'Zoom out'} onClick={back} {...imageEvents}>
              <img src={window.aritsia.toFileUrl(selected.image.path)} alt={zh ? '生成图' : 'Generated image'}
                draggable={false} className="max-h-full max-w-full rounded-xl bg-checkerboard object-contain shadow-2xl" />
            </button>
          ) : (
            <GeneratedImageCard key={selected.image.path} workspaceId={workspaceId} entry={selected}
              onOpenLightbox={() => setZoomed(true)} tools={tools} close={close} imageEvents={imageEvents} />
          )}
        </ChatDialog>
      )}

      {menu && menuEntry && <>
        <span ref={point} aria-hidden className="pointer-events-none fixed size-px" style={{ left: menu.x, top: menu.y }} />
        <AnchoredPopover anchorRef={point} role="menu" label={zh ? '图像操作' : 'Image actions'}
          width={216} onClose={dismiss} className="ag-menu-frame overflow-y-auto">
          <AlbumImageActions workspaceId={workspaceId} entry={menuEntry} locale={locale}
            attachToMain={tools?.destination?.attachToMain} dismissMenu={dismiss} onAttached={close} />
        </AnchoredPopover>
      </>}
    </section>
  )
}
