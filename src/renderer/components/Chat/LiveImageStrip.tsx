import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ZoomIn } from 'lucide-react'
import type { GeneratedImageItem, Locale } from '@shared/types'

interface Props {
  images: GeneratedImageItem[]
  locale: Locale
  onOpen: (path: string) => void
}

/** Keep the viewed file anchored as later frames append or a concurrent request finishes. */
export function LiveImageStrip({ images, locale, onOpen }: Props) {
  const zh = locale === 'zh_CN'
  const track = useRef<HTMLDivElement>(null)
  const [path, setPath] = useState(images[0]?.path)
  const index = Math.max(0, images.findIndex(image => image.path === path))
  const image = images[index]
  const previous = useRef({ path, index })

  useLayoutEffect(() => {
    const el = track.current
    if (!el || !image) return
    if (path !== image.path || (previous.current.path === path && index !== previous.current.index)) {
      el.scrollLeft = index * el.clientWidth
      setPath(image.path)
    }
    previous.current = { path: image.path, index }
  }, [image?.path, index, path])

  useLayoutEffect(() => {
    const el = track.current
    if (!el) return
    const resize = new ResizeObserver(() => { el.scrollLeft = previous.current.index * el.clientWidth })
    resize.observe(el)
    return () => resize.disconnect()
  }, [])

  if (!image) return null
  const move = (offset: number) => {
    const el = track.current!
    const target = Math.min(images.length - 1, Math.max(0, index + offset))
    el.scrollTo({ left: target * el.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  const stage = (item: GeneratedImageItem) => item.receipt?.stage === 'preview'
    ? (zh ? '中间预览' : 'Preview') : (zh ? '成图' : 'Final image')
  const zoom = zh ? '放大查看' : 'Enlarge'
  return (
    <div className="min-w-0 space-y-1" data-no-sidebar-swipe="true" role="group" aria-label={zh ? '已收到的图像' : 'Received images'}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        e.stopPropagation()
        move(e.key === 'ArrowLeft' ? -1 : 1)
      }}>
      <div ref={track}
        className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-xl bg-checkerboard [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={e => {
          const el = e.currentTarget
          const current = images[Math.round(el.scrollLeft / el.clientWidth)]
          if (current) setPath(current.path)
        }}>
        {images.map((frame, i) => (
          <button type="button" key={frame.path} tabIndex={i === index ? 0 : -1}
            className="app-no-drag relative h-[clamp(160px,36dvh,340px)] w-full shrink-0 snap-start cursor-zoom-in"
            aria-label={zoom + ' · ' + stage(frame) + ' ' + (i + 1)} onClick={() => onOpen(frame.path)}>
            <img loading="lazy" decoding="async" draggable={false} src={window.aritsia.toFileUrl(frame.path)}
              alt={stage(frame) + ' ' + (i + 1)} className="h-full w-full object-contain" />
            <ZoomIn aria-hidden className="absolute right-2 bottom-2 size-7 rounded-full bg-black/60 p-1.5 text-white" />
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-ag-secondary">
        <span className="min-w-0 truncate">{stage(image)}{image.receipt?.model ? ' · ' + image.receipt.model : ''}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className="md-icon-button" aria-label={zh ? '上一张' : 'Previous image'}
            disabled={!index} onClick={() => move(-1)}><ChevronLeft className="size-4" /></button>
          <span className="tabular-nums" aria-live="polite">{index + 1} / {images.length}</span>
          <button type="button" className="md-icon-button" aria-label={zh ? '下一张' : 'Next image'}
            disabled={index + 1 === images.length} onClick={() => move(1)}><ChevronRight className="size-4" /></button>
        </div>
      </div>
    </div>
  )
}
