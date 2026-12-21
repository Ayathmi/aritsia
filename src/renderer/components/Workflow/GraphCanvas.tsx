import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Boxes, Maximize, Minus, Plus, Workflow } from 'lucide-react'
import type { GraphCard, Outlet, Position } from '@shared/workflow-graph'
import { cardHeight, cardWidth, nodeStyles, nodeSummary, outletLabel, portY, Tool } from './graph-ui'

type Camera = Position & { zoom: number }
type Wire = { source: Outlet; start: Position; end: Position }
type Gesture =
  | { kind: 'pan'; start: Position; camera: Camera; distance: number }
  | { kind: 'move'; start: Position; selection: string[] }
  | { kind: 'box'; start: Position; original: string[] }

export interface CanvasHandle {
  fit: (selected?: string[]) => void
  center: () => Position
  width: () => number
  zoom: (factor: number) => void
  cancel: () => boolean
}

interface CanvasProps {
  ref: React.Ref<CanvasHandle>
  cards: GraphCard[]
  selection: string[]
  zh: boolean
  multi: boolean
  onSelect: (ids: string[]) => void
  onMove: (ids: string[], delta: Position) => void
  onConnect: (output: Outlet, target: string) => void
  onOpen: (id: string) => void
  onAdd: (at: Position) => void
  onInspect: () => void
  children: React.ReactNode
}

const limitZoom = (scale: number) => Math.min(2, Math.max(0.15, scale))
const minus = (a: Position, b: Position) => ({ x: a.x - b.x, y: a.y - b.y })
const middle = (a: Position, b: Position) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y)
const world = (pos: Position, cam: Camera) => ({ x: (pos.x - cam.x) / cam.zoom, y: (pos.y - cam.y) / cam.zoom })

function zoomAt(cam: Camera, center: Position, factor: number, newCenter = center): Camera {
  const zoom = limitZoom(cam.zoom * factor)
  const anchor = world(center, cam)
  return { x: newCenter.x - anchor.x * zoom, y: newCenter.y - anchor.y * zoom, zoom }
}

function bounds(points: Position[]) {
  const x = Math.min(...points.map((p) => p.x))
  const y = Math.min(...points.map((p) => p.y))
  return {
    x, y, width: Math.max(...points.map((p) => p.x)) - x,
    height: Math.max(...points.map((p) => p.y)) - y
  }
}

function curve(a: Position, b: Position) {
  const offset = Math.max(62, Math.abs(b.x - a.x) * 0.45)
  if (b.x < a.x && Math.abs(b.y - a.y) > 180) {
    const y = (a.y + b.y) / 2
    return `M ${a.x} ${a.y} C ${a.x + 40} ${a.y}, ${a.x + 40} ${y}, ${a.x} ${y}
            H ${b.x} C ${b.x - 40} ${y}, ${b.x - 40} ${b.y}, ${b.x} ${b.y}`
  }
  if (b.x < a.x && Math.abs(b.y - a.y) < 75) {
    const bottom = Math.max(a.y, b.y) + 96
    return `M ${a.x} ${a.y} C ${a.x + 40} ${a.y}, ${a.x + 40} ${bottom}, ${a.x} ${bottom}
            H ${b.x} C ${b.x - 40} ${bottom}, ${b.x - 40} ${b.y}, ${b.x} ${b.y}`
  }
  return `M ${a.x} ${a.y} C ${a.x + offset} ${a.y}, ${b.x - offset} ${b.y}, ${b.x} ${b.y}`
}

export function GraphCanvas({
  ref, cards, selection, zh, multi, onSelect, onMove, onConnect, onOpen, onAdd, onInspect, children
}: CanvasProps) {
  const surface = useRef<HTMLDivElement>(null)
  const pointers = useRef(new Map<number, Position>())
  const gesture = useRef<Gesture | null>(null)
  const space = useRef(false)
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [drag, setDrag] = useState<Position | null>(null)
  const [box, setBox] = useState<ReturnType<typeof bounds> | null>(null)
  const [wire, setWire] = useState<Wire | null>(null)

  const center = () => ({ x: surface.current!.clientWidth / 2, y: surface.current!.clientHeight / 2 })
  const local = (e: { clientX: number; clientY: number }) => {
    const rect = surface.current!.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  function fit(ids?: string[]) {
    const focus = ids?.length ? cards.filter((card) => ids.includes(card.item.id)) : cards
    if (!focus.length) return
    const b = bounds(focus.flatMap((c) => [c.item, { x: c.item.x + cardWidth, y: c.item.y + cardHeight(c) }]))
    const screen = center()
    const zoom = limitZoom(Math.min(1, (screen.x * 2 - 80) / b.width, (screen.y * 2 - 136) / b.height))
    setCam({ zoom, x: screen.x - (b.x + b.width / 2) * zoom, y: screen.y - (b.y + b.height / 2) * zoom })
  }

  const zoom = (factor: number) => setCam((c) => zoomAt(c, center(), factor))
  const stop = () => {
    gesture.current = null
    setDrag(null)
    setWire(null)
    setBox(null)
  }
  useImperativeHandle(ref, () => ({
    fit, zoom, center: () => world(center(), cam), width: () => surface.current!.clientWidth,
    cancel() {
      const active = Boolean(wire || gesture.current)
      stop()
      return active
    }
  }))

  // Keep the same graph point centered when the inspector opens or the tablet rotates.
  useLayoutEffect(() => {
    fit()
    let previous = center()
    const observer = new ResizeObserver(() => {
      const next = center()
      const delta = minus(next, previous)
      previous = next
      if (delta.x || delta.y) setCam((c) => ({ ...c, x: c.x + delta.x, y: c.y + delta.y }))
    })
    observer.observe(surface.current!)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const target = surface.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const point = local(e)
      setCam((c) => zoomAt(c, point, Math.exp(-e.deltaY * 0.0015)))
    }
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target as Element).closest('input,textarea,button,[role="listbox"]')) {
        e.preventDefault()
        space.current = true
      }
    }
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') space.current = false }
    const blur = () => { space.current = false; pointers.current.clear(); stop() }
    target.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      target.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])

  function startGesture(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as Element
    if (target.closest('[data-control]')) return
    const here = local(e)
    const touch = e.pointerType === 'touch'
    const touches = pointers.current
    if (touch) {
      touches.set(e.pointerId, here)
      if (touches.size >= 2) {
        stop()
        const [a, b] = touches.values()
        gesture.current = { kind: 'pan', camera: cam, start: middle(a, b), distance: distance(a, b) }
        return
      }
    }
    const card = target.closest<HTMLElement>('[data-card]')
    const id = card?.dataset.card
    const point = world(here, cam)
    const output = target.closest<HTMLElement>('[data-output]')
    const input = target.closest<HTMLElement>('[data-input]')?.dataset.input
    surface.current!.focus({ preventScroll: true })
    if (space.current || e.button === 1) {
      gesture.current = { kind: 'pan', camera: cam, start: here, distance: 0 }
    } else if (e.button !== 0) {
      return
    } else if (output) {
      const sourceCard = cards.find((c) => c.item.id === id)!
      const index = Number(output.dataset.output)
      const start = { x: sourceCard.item.x + cardWidth, y: sourceCard.item.y + portY(index) }
      setWire({ source: sourceCard.outputs[index], start, end: point })
    } else if (wire) {
      if (input) onConnect(wire.source, input)
      setWire(null)
      return
    } else if (id) {
      const toggling = multi || e.ctrlKey || e.metaKey || e.shiftKey
      let next = selection
      if (!selection.includes(id)) next = toggling ? [...selection, id] : [id]
      else if (toggling) next = selection.filter((value) => value !== id)
      onSelect(next)
      if (next.includes(id)) gesture.current = { kind: 'move', start: point, selection: next }
    } else {
      const original = multi || e.shiftKey ? selection : []
      onSelect(original)
      if (!touch || multi) gesture.current = { kind: 'box', start: point, original }
    }
    const owner = card ?? e.currentTarget
    owner.setPointerCapture(e.pointerId)
  }

  function moveGesture(e: React.PointerEvent<HTMLDivElement>) {
    const cursor = local(e)
    const touches = pointers.current
    if (touches.has(e.pointerId)) touches.set(e.pointerId, cursor)
    const point = world(cursor, cam)
    if (wire) setWire({ ...wire, end: point })
    const active = gesture.current
    if (!active) return
    if (active.kind === 'pan') {
      if (active.distance > 0) {
        const [a, b] = touches.values()
        setCam(zoomAt(active.camera, active.start, distance(a, b) / active.distance, middle(a, b)))
      } else {
        setCam(zoomAt(active.camera, active.start, 1, cursor))
      }
    } else if (active.kind === 'move') {
      setDrag(minus(point, active.start))
    } else {
      const area = bounds([point, active.start])
      setBox(area)
      const hits = cards.filter((c) =>
        c.item.x < area.x + area.width && c.item.y < area.y + area.height &&
        c.item.x + cardWidth > area.x && c.item.y + cardHeight(c) > area.y
      )
      onSelect([...new Set([...active.original, ...hits.map((c) => c.item.id)])])
    }
  }

  function endGesture(e: React.PointerEvent<HTMLDivElement>) {
    pointers.current.delete(e.pointerId)
    const active = gesture.current
    if (active?.kind === 'move' && drag && (drag.x || drag.y)) onMove(active.selection, drag)
    if (wire) {
      const element = document.elementFromPoint(e.clientX, e.clientY)
      const target = element?.closest<HTMLElement>('[data-input]')?.dataset.input
      if (target) onConnect(wire.source, target)
      else if (element?.closest('[data-output]')) return
    }
    stop()
  }

  const positions = useMemo(() => {
    const map = new Map<string, Position>()
    for (const { item } of cards) {
      const pos = drag && selection.includes(item.id) ? { x: item.x + drag.x, y: item.y + drag.y } : item
      map.set(item.id, pos)
    }
    return map
  }, [cards, drag, selection])
  const inputs = new Map<string, Position>()
  for (const card of cards) {
    const pos = positions.get(card.item.id)!
    card.inputs.forEach((input, i) => inputs.set(input.id, { x: pos.x, y: pos.y + portY(i) }))
  }

  return (
    <div className="wf-viewport">
      <div
        className="wf-canvas"
        ref={surface}
        tabIndex={0}
        aria-label={zh ? '节点画布' : 'Node canvas'}
        data-no-sidebar-swipe="true"
        style={{ backgroundPosition: `${cam.x}px ${cam.y}px`, backgroundSize: `${Math.max(8, 22 * cam.zoom)}px ${Math.max(8, 22 * cam.zoom)}px` }}
        onPointerDown={startGesture}
        onPointerMove={moveGesture}
        onPointerUp={endGesture}
        onPointerCancel={(e) => { pointers.current.delete(e.pointerId); stop() }}
        onDoubleClick={(e) => {
          const id = (e.target as Element).closest<HTMLElement>('[data-card]')?.dataset.card
          if (!id) onAdd(world(local(e), cam))
          else if (cards.find((c) => c.item.id === id)?.item.type === 'subgraph') onOpen(id)
          else onInspect()
        }}
      >
        <div className="wf-scene" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})` }}>
          <svg className="wf-links" aria-hidden>
            {cards.map(({ item, outputs }) => {
              const source = positions.get(item.id)!
              return outputs.map(({ node, field }, index) => {
                const to = node[field] && inputs.get(node[field])
                if (!to) return null
                const from = { x: source.x + cardWidth, y: source.y + portY(index) }
                return (
                  <path
                    key={node.id + field}
                    d={curve(from, to)}
                    data-out={field}
                    data-highlight={selection.includes(item.id) || undefined}
                  />
                )
              })
            })}
            {wire && <path d={curve(wire.start, wire.end)} data-highlight />}
          </svg>
          {cards.map((card) => {
            const { item, inputs, outputs, count } = card
            const selected = selection.includes(item.id)
            const { x, y } = positions.get(item.id)!
            const style = nodeStyles[item.type]
            const grouped = item.type === 'subgraph'
            return (
              <div
                key={item.id}
                data-card={item.id}
                data-kind={item.type}
                data-selected={selected}
                style={{ left: x, top: y, width: cardWidth, height: cardHeight(card) }}
                className="wf-card"
                role="group"
                aria-label={item.title}
              >
                <div className="wf-card-title">
                  <style.icon size={16} />
                  <span className="truncate">{item.title}</span>
                  {grouped ? (
                    <button type="button" data-control className="md-icon-button md-compact" aria-label={zh ? '进入子图' : 'Enter subgraph'} onClick={() => onOpen(item.id)}>
                      <ArrowUpRight size={17} />
                    </button>
                  ) : item.title !== style[zh ? 'zh' : 'en'] && (
                    <small>{style[zh ? 'zh' : 'en']}</small>
                  )}
                </div>
                <div className="wf-card-info truncate">
                  {grouped ? <><Boxes size={14} />{count} {zh ? '个节点' : 'nodes'}</> : nodeSummary(item, zh)}
                </div>
                <div className="wf-card-ports">
                  <div>
                    {inputs.map((input) => (
                      <button
                        type="button" data-input={input.id} key={input.id}
                        title={input.title} className="wf-port"
                        onClick={(event) => {
                          if (!event.detail && wire) { onConnect(wire.source, input.id); setWire(null) }
                        }}
                      >
                        <i /><span className="truncate">{grouped ? input.title : zh ? '输入' : 'Input'}</span>
                      </button>
                    ))}
                  </div>
                  <div>
                    {outputs.map(({ node, field }, i) => {
                      const label = outletLabel(field, zh)
                      return (
                        <button
                          type="button" data-output={i} data-out={field} key={node.id + field}
                          className="wf-port" title={node.title + ' · ' + label}
                          onClick={(event) => {
                            if (event.detail) return
                            const start = { x: x + cardWidth, y: y + portY(i) }
                            setWire({ source: { node, field }, start, end: start })
                          }}
                        >
                          <span className="truncate">{grouped ? node.title + ' · ' + label : label}</span><i />
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            )
          })}
          {box && <div className="wf-marquee" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />}
        </div>
      </div>
      {!cards.length && (
        <button type="button" className="wf-empty" onClick={() => onAdd(world(center(), cam))}>
          <Workflow size={32} />
          <strong>{zh ? '添加第一个节点' : 'Add your first node'}</strong>
          <span>{zh ? '从节点库开始构建' : 'Choose a node from the library'}</span>
        </button>
      )}
      <div className="wf-float wf-zoom">
        <Tool label={zh ? '缩小' : 'Zoom out'} icon={Minus} onClick={() => zoom(0.8)} />
        <button type="button" className="md-button md-compact tabular-nums" title="100%" onClick={() => zoom(1 / cam.zoom)}>{Math.round(cam.zoom * 100)}%</button>
        <Tool label={zh ? '放大' : 'Zoom in'} icon={Plus} onClick={() => zoom(1.25)} />
        <Tool label={zh ? '适应画布' : 'Fit graph'} icon={Maximize} shortcut="." onClick={() => fit()} />
      </div>
      {children}
    </div>
  )
}
