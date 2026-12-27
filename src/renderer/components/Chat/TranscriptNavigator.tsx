import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import type { TranscriptRow } from './transcript'
import '../../styles/transcript.css'

interface Props {
  rows: TranscriptRow[]
  viewport: RefObject<HTMLDivElement | null>
  list: RefObject<HTMLDivElement | null>
  jump: (index: number) => void
  latest: () => void
}

function label(row: TranscriptRow, zh: boolean) {
  const block = row.part?.block
  if (block?.type === 'tool') return (zh ? '工具 ' : 'Tool ') + block.toolCall.name
  if (block?.type === 'reasoning') return zh ? '思考' : 'Reasoning'
  const text = block?.type === 'ask' ? block.ask.question : block?.text ?? row.item.content
  const kind = row.item.role === 'user' ? zh ? '您' : 'You' : row.item.role === 'assistant' ? 'Aritsia'
    : zh ? '记录' : 'Event'
  return kind + ' · ' + text.slice(0, 52).replace(/\s+/g, ' ').trim()
}

// The rail has its own native scroller. Only one page of controls (and one
// partly visible row) is mounted, independently of the message window.
export function TranscriptNavigator({ rows, viewport, list, jump, latest }: Props) {
  const zh = useAppStore(s => s.settings?.locale === 'zh_CN')
  const rail = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState({ size: 18, count: 20 })
  const [start, setStart] = useState(() => Math.max(0, rows.length - page.count))
  const [active, setActive] = useState({ from: rows.length, to: rows.length })
  const last = Math.max(0, rows.length - page.count)
  const first = Math.min(start, last)

  useLayoutEffect(() => {
    const nav = rail.current!
    const el = viewport.current!
    const content = list.current!
    let frame = 0
    function read() {
      frame = 0
      const bounds = el.getBoundingClientRect()
      let from = -1, to = -1
      // The list includes overscan and spaces between messages. Test the
      // painted content only, including partially visible first and last rows.
      for (const row of content.children) {
        const box = (row.firstElementChild ?? row).getBoundingClientRect()
        if (box.bottom <= bounds.top || box.top >= bounds.bottom || !box.height) continue
        const index = Number((row as HTMLElement).dataset.rowIndex)
        if (from < 0) from = index
        to = index + 1
      }
      setActive(current => current.from === from && current.to === to ? current : { from, to })
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(read) }
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(nav)
      const size = parseFloat(style.getPropertyValue('--mark-height'))
      const controls = 3 * parseFloat(style.getPropertyValue('--arrow-height'))
      const count = Math.max(1, Math.floor((nav.clientHeight - controls) / size))
      setPage(current => current.count === count && current.size === size ? current : { size, count })
      schedule()
    })
    observer.observe(nav)
    observer.observe(content)
    el.addEventListener('scroll', schedule)
    schedule()
    return () => {
      el.removeEventListener('scroll', schedule)
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [viewport, list])

  // Main transcript movement reveals its marks. Browsing the rail on its
  // own never pulls the message viewport along or snaps the rail back.
  useLayoutEffect(() => {
    const el = track.current!
    const top = el.scrollTop / page.size
    if (active.to < 0 || active.to >= rows.length) el.scrollTop = el.scrollHeight
    else if (active.from < top) el.scrollTop = active.from * page.size
    else if (active.to > top + page.count) el.scrollTop = (active.to - page.count) * page.size
    setStart(Math.floor(el.scrollTop / page.size))
  }, [active, page, rows.length])

  const move = (delta: number) => { track.current!.scrollTop += delta * page.count * page.size }
  const up = zh ? '上一页对话导航' : 'Previous navigation page'
  const down = zh ? '下一页对话导航' : 'Next navigation page'
  const end = zh ? '跳转至最新位置' : 'Jump to latest'
  return (
    <nav ref={rail} className="ag-transcript-nav app-no-drag" aria-label={zh ? '对话导航' : 'Conversation navigation'}
      onKeyDown={event => {
        if (event.key !== 'PageUp' && event.key !== 'PageDown') return
        event.preventDefault()
        track.current!.focus({ preventScroll: true })
        move(event.key === 'PageUp' ? -1 : 1)
      }}>
      <button type="button" title={up} aria-label={up} disabled={!first} onClick={() => move(-1)}>
        <ChevronUp size={16} aria-hidden />
      </button>
      <div ref={track} tabIndex={-1} className="ag-transcript-track no-scrollbar" onScroll={event =>
        setStart(Math.floor(event.currentTarget.scrollTop / page.size))}
        style={{ height: Math.min(page.count, rows.length) * page.size }}>
        <div style={{ height: rows.length * page.size, paddingTop: first * page.size }}>
          {rows.slice(first, first + page.count + 1).map((row, i) => {
            const index = first + i
            const kind = row.part?.block.type
            const short = kind === 'tool' || kind === 'reasoning'
            const title = (index + 1) + ' · ' + label(row, zh)
            return (
              <button type="button" className="ag-transcript-mark" key={row.key} data-index={index}
                data-short={short || undefined} title={title} aria-label={title}
                aria-current={index === active.from ? 'location' : undefined}
                data-visible={index >= active.from && index < active.to || undefined}
                onClick={() => jump(index)} />
            )
          })}
        </div>
      </div>
      <button type="button" title={down} aria-label={down} disabled={first >= last} onClick={() => move(1)}>
        <ChevronDown size={16} aria-hidden />
      </button>
      <button type="button" title={end} aria-label={end} className="ag-transcript-latest" onClick={() => {
        track.current!.scrollTop = track.current!.scrollHeight
        latest()
      }} />
    </nav>
  )
}
