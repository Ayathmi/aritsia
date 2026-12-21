import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Activity,
  ZoomIn,
  ZoomOut,
  LocateFixed,
  ExternalLink,
  Clock,
  Terminal,
  Copy,
  Check,
  X,
  Download,
  BookmarkCheck
} from 'lucide-react'
import type {
  ExecutionCheckpoint,
  Session,
  SubAgentSession,
  TimelineItem,
  ToolCallRecord,
  TraceEdgeKind,
  TraceEvent,
  TracePointKind,
  TraceSpanPhase
} from '@shared/types'
import { buildTraceTimeProjection, mapTimestampToVirtual } from '@shared/trace-layout'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface TraceViewerProps {
  session: Session
}

interface AgentLane {
  id: string
  title: string
  role?: string
  depth: number
  isRoot: boolean
  mode?: SubAgentSession['mode']
  status?: SubAgentSession['status']
  createdAt: number
  updatedAt: number
  items: TimelineItem[]
}

const LANE_HEIGHT = 86
const RULER_HEIGHT = 40
const LABEL_COL_W = 248
const TIMELINE_PAD_X = 48
const WORLD_PAD_LEFT = 140
const WORLD_PAD_RIGHT = 300
const WORLD_PAD_TOP = 96
const WORLD_PAD_BOTTOM = 180

const SPAN_COLORS: Record<TraceSpanPhase, string> = {
  thinking: 'var(--ag-plot-purple)',
  tool: 'var(--ag-plot-amber)',
  output: 'var(--ag-plot-blue)',
  compacting: 'var(--ag-plot-green)'
}

const POINT_COLORS: Record<TracePointKind, string> = {
  user_input: 'var(--ag-plot-teal)',
  context_inject: 'var(--ag-plot-pink)',
  ask_prompt: 'var(--ag-plot-amber)',
  ask_reply: 'var(--ag-plot-pink)',
  agent_start: 'var(--ag-plot-green)',
  agent_stop: 'var(--ag-plot-red)',
  error: 'var(--ag-plot-red)'
}

const EDGE_COLORS: Record<TraceEdgeKind, { stroke: string; dash?: string }> = {
  spawn: { stroke: 'var(--ag-plot-blue)' },
  message: { stroke: 'var(--ag-plot-purple)' },
  result_return: { stroke: 'var(--ag-plot-green)', dash: '5 3' },
  stop_notify: { stroke: 'var(--ag-plot-red)' }
}

function formatDuration(ms: number): string {
  const safe = Math.max(0, ms)
  if (safe < 1000) return `${Math.round(safe)}ms`
  if (safe < 60000) return `${(safe / 1000).toFixed(2)}s`
  const m = Math.floor(safe / 60000)
  const s = ((safe % 60000) / 1000).toFixed(1)
  return `${m}m ${s}s`
}

function formatClock(ts: number): string {
  const d = new Date(ts)
  return d.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

export const TraceViewer: React.FC<TraceViewerProps> = ({ session }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const closeTraceView = useAppStore((s) => s.closeTraceView)
  const setActiveSubAgent = useAppStore((s) => s.setActiveSubAgent)

  const [zoom, setZoom] = useState(1)
  const [showCheckpoints, setShowCheckpoints] = useState(false)
  const [checkpoints, setCheckpoints] = useState<ExecutionCheckpoint[]>([])
  const showToast = useAppStore((s) => s.showToast)

  const handleExportTrace = async (format: 'json' | 'html') => {
    const res = await window.aritsia.checkpoint?.exportTrace({
      sessionId: session.id,
      format
    })
    if (res && !res.canceled && res.outputPath) {
      showToast(
        locale === 'zh_CN'
          ? `已导出脱敏轨迹报告 (${format.toUpperCase()})：${res.outputPath}`
          : `Exported redacted trace (${format.toUpperCase()}): ${res.outputPath}`
      )
    }
  }

  const handleToggleCheckpoints = async () => {
    const next = !showCheckpoints
    setShowCheckpoints(next)
    if (next && window.aritsia.checkpoint) {
      setCheckpoints(await window.aritsia.checkpoint.list(session.id))
    }
  }
  const [isCompactScreen, setIsCompactScreen] = useState(() => window.innerWidth < 640)
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null)
  const [isPanning, setIsPanning] = useState(false)
  const [copiedInspector, setCopiedInspector] = useState(false)
  const [lightboxPath, setLightboxPath] = useState<string | null>(null)

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const panStartRef = useRef<{
    clientX: number
    clientY: number
    scrollLeft: number
    scrollTop: number
    moved: boolean
  } | null>(null)
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null)
  const didAutoCenterRef = useRef(false)

  const events = session.traceEvents || []

  // Build ordered Agent lanes via DFS tree traversal (Root + all SubAgents)
  const lanes = useMemo<AgentLane[]>(() => {
    const subs = session.subAgents || []
    const byParent = new Map<string, SubAgentSession[]>()
    const knownIds = new Set<string>([session.id])

    for (const s of subs) {
      knownIds.add(s.id)
      const p = s.parentId || session.id
      const arr = byParent.get(p) || []
      arr.push(s)
      byParent.set(p, arr)
    }
    for (const arr of byParent.values()) {
      arr.sort((a, b) => a.createdAt - b.createdAt)
    }

    const ordered: AgentLane[] = [
      {
        id: session.id,
        title: session.title,
        depth: 0,
        isRoot: true,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        items: session.items || []
      }
    ]

    const visit = (parentId: string, depth: number) => {
      const children = byParent.get(parentId) || []
      for (const child of children) {
        ordered.push({
          id: child.id,
          title: child.title,
          role: child.role,
          depth,
          isRoot: false,
          mode: child.mode,
          status: child.status,
          createdAt: child.createdAt,
          updatedAt: child.updatedAt,
          items: child.items || []
        })
        visit(child.id, depth + 1)
      }
    }
    visit(session.id, 1)

    for (const ev of events) {
      const ids = ev.kind === 'edge' ? [ev.fromAgentId, ev.toAgentId] : [ev.agentId]
      for (const aid of ids) {
        if (aid && !knownIds.has(aid)) {
          knownIds.add(aid)
          ordered.push({
            id: aid,
            title: aid,
            depth: 1,
            isRoot: false,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
            items: []
          })
        }
      }
    }

    return ordered
  }, [session, events])

  const laneIndexMap = useMemo(() => {
    const m = new Map<string, number>()
    lanes.forEach((l, i) => m.set(l.id, i))
    return m
  }, [lanes])

  const laneById = useMemo(() => {
    const m = new Map<string, AgentLane>()
    lanes.forEach((l) => m.set(l.id, l))
    return m
  }, [lanes])

  // Split events by type
  const { spanEvents, pointEvents, edgeEvents } = useMemo(() => {
    const spans: Array<Extract<TraceEvent, { kind: 'span' }>> = []
    const points: Array<Extract<TraceEvent, { kind: 'point' }>> = []
    const edges: Array<Extract<TraceEvent, { kind: 'edge' }>> = []
    for (const ev of events) {
      if (ev.kind === 'span') spans.push(ev)
      else if (ev.kind === 'point') points.push(ev)
      else if (ev.kind === 'edge') edges.push(ev)
    }
    return { spanEvents: spans, pointEvents: points, edgeEvents: edges }
  }, [events])

  // Omit idle periods from the timeline.
  const projection = useMemo(
    () =>
      buildTraceTimeProjection(events, {
        idleThresholdMs: 800,
        fallbackStart: session.createdAt,
        fallbackEnd: session.updatedAt
      }),
    [events, session.createdAt, session.updatedAt]
  )

  useEffect(() => {
    const onResize = () => setIsCompactScreen(window.innerWidth < 640)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const labelColW = isCompactScreen ? 156 : LABEL_COL_W
  const totalVirtualMs = Math.max(1500, projection.totalVirtualMs)
  const baseTimelineWidth = Math.max(780, Math.min(3400, (totalVirtualMs / 1000) * 52))
  const timelineWidth = Math.round(baseTimelineWidth * zoom)
  const usableWidth = Math.max(260, timelineWidth - TIMELINE_PAD_X * 2)

  const diagramWidth = labelColW + timelineWidth
  const diagramHeight = RULER_HEIGHT + Math.max(1, lanes.length) * LANE_HEIGHT + 28

  const worldWidth = WORLD_PAD_LEFT + diagramWidth + WORLD_PAD_RIGHT
  const worldHeight = WORLD_PAD_TOP + diagramHeight + WORLD_PAD_BOTTOM

  const virtualToX = useCallback(
    (vMs: number): number => {
      const ratio = vMs / totalVirtualMs
      return TIMELINE_PAD_X + Math.max(0, Math.min(1, ratio)) * usableWidth
    },
    [totalVirtualMs, usableWidth]
  )

  const timeToX = useCallback(
    (ts: number): number => virtualToX(mapTimestampToVirtual(ts, projection)),
    [virtualToX, projection]
  )

  const laneY = (index: number): number => RULER_HEIGHT + index * LANE_HEIGHT + LANE_HEIGHT / 2

  // Compute each lane's active line bounds
  const laneBounds = useMemo(() => {
    const bounds = new Map<string, { startTs: number; endTs: number }>()
    for (const lane of lanes) {
      if (lane.isRoot) {
        bounds.set(lane.id, { startTs: projection.minTime, endTs: projection.maxTime })
      } else {
        bounds.set(lane.id, {
          startTs: Math.max(projection.minTime, lane.createdAt),
          endTs: Math.max(lane.createdAt + 400, lane.updatedAt)
        })
      }
    }
    for (const ev of events) {
      if (ev.kind === 'span') {
        const b = bounds.get(ev.agentId)
        if (b) {
          b.startTs = Math.min(b.startTs, ev.startAt)
          b.endTs = Math.max(b.endTs, ev.endAt)
        }
      } else if (ev.kind === 'point') {
        const b = bounds.get(ev.agentId)
        if (b) {
          b.startTs = Math.min(b.startTs, ev.timestamp)
          b.endTs = Math.max(b.endTs, ev.timestamp)
        }
      } else if (ev.kind === 'edge') {
        const bf = bounds.get(ev.fromAgentId)
        if (bf) {
          bf.startTs = Math.min(bf.startTs, ev.timestamp)
          bf.endTs = Math.max(bf.endTs, ev.timestamp)
        }
        const bt = bounds.get(ev.toAgentId)
        if (bt) {
          bt.startTs = Math.min(bt.startTs, ev.timestamp)
          bt.endTs = Math.max(bt.endTs, ev.timestamp)
        }
      }
    }
    return bounds
  }, [lanes, events, projection.minTime, projection.maxTime])

  // Time ruler ticks strictly across active periods
  const rulerTicks = useMemo(() => {
    const ticks: Array<{ x: number; label: string }> = []
    const targetTicks = Math.max(5, Math.min(20, Math.floor(usableWidth / 120)))
    const rawStep = totalVirtualMs / targetTicks
    const niceSteps = [250, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000]
    const step = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep / 60000) * 60000

    for (const seg of projection.segments) {
      const segDur = seg.realEnd - seg.realStart
      const startX = virtualToX(seg.virtualStart)
      const prevTick = ticks[ticks.length - 1]
      if (!prevTick || startX - prevTick.x >= 72) {
        ticks.push({
          x: startX,
          label: formatClock(seg.realStart)
        })
      }
      for (let d = step; d < segDur - step * 0.35; d += step) {
        const x = virtualToX(seg.virtualStart + d)
        const last = ticks[ticks.length - 1]
        if (!last || x - last.x >= 72) {
          ticks.push({
            x,
            label: formatClock(seg.realStart + d)
          })
        }
      }
    }
    return ticks
  }, [projection, usableWidth, totalVirtualMs, virtualToX])

  // Reset camera: centers the diagram neatly inside the viewport and resets zoom to 100%
  const resetCamera = useCallback(
    (smooth = true) => {
      setZoom(1)
      requestAnimationFrame(() => {
        const vp = viewportRef.current
        if (!vp) return
        const targetLeft = Math.max(0, WORLD_PAD_LEFT - 24)
        const targetTop = Math.max(0, WORLD_PAD_TOP - 24)
        vp.scrollTo({
          left: targetLeft,
          top: targetTop,
          behavior: smooth ? 'smooth' : 'auto'
        })
      })
    },
    []
  )

  useEffect(() => {
    if (!didAutoCenterRef.current && events.length > 0) {
      didAutoCenterRef.current = true
      resetCamera(false)
    }
  }, [events.length, resetCamera])

  // Unbounded canvas drag-to-pan handlers
  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('button') || target.closest('[data-trace-interactive="true"]')) return
    const vp = viewportRef.current
    if (!vp) return
    panStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
      moved: false
    }
    setIsPanning(true)
  }

  useEffect(() => {
    if (!isPanning) return
    const onMove = (e: MouseEvent) => {
      const vp = viewportRef.current
      const start = panStartRef.current
      if (!vp || !start) return
      const dx = e.clientX - start.clientX
      const dy = e.clientY - start.clientY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        start.moved = true
      }
      vp.scrollLeft = start.scrollLeft - dx
      vp.scrollTop = start.scrollTop - dy
    }
    const onUp = () => {
      setIsPanning(false)
      panStartRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [isPanning])

  // Wheel zoom with Ctrl/Meta, and Shift+Wheel horizontal scrolling
  const handleCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const vp = viewportRef.current
    if (!vp) return
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
      setZoom((prev) => Math.max(0.25, Math.min(4, Number((prev * factor).toFixed(2)))))
      return
    }
    if (e.shiftKey && Math.abs(e.deltaY) > 0 && Math.abs(e.deltaX) === 0) {
      e.preventDefault()
      vp.scrollLeft += e.deltaY
    }
  }

  // Touch single-finger pan + two-finger pinch-to-zoom for Android tablets & phones
  const handleCanvasTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const vp = viewportRef.current
    if (!vp) return
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX
      const dy = e.touches[0].clientY - e.touches[1].clientY
      pinchStartRef.current = { dist: Math.hypot(dx, dy) || 1, zoom }
      panStartRef.current = null
    } else if (e.touches.length === 1) {
      const target = e.target as HTMLElement
      if (target.closest('button') || target.closest('[data-trace-interactive="true"]')) return
      pinchStartRef.current = null
      panStartRef.current = {
        clientX: e.touches[0].clientX,
        clientY: e.touches[0].clientY,
        scrollLeft: vp.scrollLeft,
        scrollTop: vp.scrollTop,
        moved: false
      }
    }
  }

  const handleCanvasTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const vp = viewportRef.current
    if (!vp) return
    if (e.touches.length === 2 && pinchStartRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX
      const dy = e.touches[0].clientY - e.touches[1].clientY
      const dist = Math.hypot(dx, dy)
      const factor = dist / Math.max(1, pinchStartRef.current.dist)
      const nextZoom = Math.max(
        0.25,
        Math.min(4, Number((pinchStartRef.current.zoom * factor).toFixed(2)))
      )
      setZoom(nextZoom)
    } else if (e.touches.length === 1 && panStartRef.current) {
      const dx = e.touches[0].clientX - panStartRef.current.clientX
      const dy = e.touches[0].clientY - panStartRef.current.clientY
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) panStartRef.current.moved = true
      vp.scrollLeft = panStartRef.current.scrollLeft - dx
      vp.scrollTop = panStartRef.current.scrollTop - dy
    }
  }

  const handleCanvasTouchEnd = () => {
    pinchStartRef.current = null
    panStartRef.current = null
  }

  // Older trace events store command output and thinking in timeline items.
  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) || null,
    [events, selectedEventId]
  )

  const resolvedInspector = useMemo(() => {
    if (!selectedEvent) return null

    if (selectedEvent.kind === 'span') {
      let rawCommand = selectedEvent.rawCommand
      let outputLog = selectedEvent.outputLog
      let exitCode = selectedEvent.exitCode
      let finalResult = selectedEvent.finalResult
      let previewImages = selectedEvent.previewImages
      let detailText = selectedEvent.detail || ''

      const lane = laneById.get(selectedEvent.agentId)
      if (lane && selectedEvent.phase === 'tool' && (!rawCommand || !outputLog)) {
        let bestTc: ToolCallRecord | null = null
        let bestDiff = Number.POSITIVE_INFINITY
        for (const it of lane.items) {
          for (const tc of it.toolCalls || []) {
            if (tc.name === selectedEvent.label || `${tc.name} (error)` === selectedEvent.label) {
              const refTs = tc.startedAt ?? it.createdAt
              const diff = Math.abs(refTs - selectedEvent.startAt)
              if (diff < bestDiff) {
                bestDiff = diff
                bestTc = tc
              }
            }
          }
        }
        if (bestTc) {
          rawCommand = rawCommand || bestTc.rawCommand || bestTc.argsSummary
          outputLog = outputLog || bestTc.outputLog || bestTc.error || bestTc.resultSummary
          exitCode = exitCode ?? bestTc.exitCode
          finalResult = finalResult || bestTc.finalResult
          previewImages = previewImages || bestTc.previewImages
        }
      } else if (
        lane &&
        (selectedEvent.phase === 'output' || selectedEvent.phase === 'thinking') &&
        !detailText
      ) {
        let bestItem: TimelineItem | null = null
        let bestDiff = Number.POSITIVE_INFINITY
        for (const it of lane.items) {
          if (it.role === 'assistant') {
            const diff = Math.abs(it.createdAt - selectedEvent.startAt)
            if (diff < bestDiff) {
              bestDiff = diff
              bestItem = it
            }
          }
        }
        if (bestItem) {
          detailText =
            selectedEvent.phase === 'thinking'
              ? bestItem.reasoning || ''
              : bestItem.content || ''
        }
      }

      return {
        rawCommand,
        outputLog,
        exitCode,
        finalResult,
        previewImages,
        detailText: detailText || outputLog || selectedEvent.label
      }
    }

    return {
      rawCommand: undefined,
      outputLog: undefined,
      exitCode: undefined,
      finalResult: undefined,
      previewImages: undefined,
      detailText: selectedEvent.detail || selectedEvent.label
    }
  }, [selectedEvent, laneById])

  const handleCopyInspector = async () => {
    if (!resolvedInspector) return
    const parts: string[] = []
    if (resolvedInspector.rawCommand) parts.push(`# Command\n${resolvedInspector.rawCommand}`)
    if (resolvedInspector.outputLog) parts.push(`# Output Log\n${resolvedInspector.outputLog}`)
    else if (resolvedInspector.detailText) parts.push(resolvedInspector.detailText)
    await navigator.clipboard.writeText(parts.join('\n\n'))
    setCopiedInspector(true)
    setTimeout(() => setCopiedInspector(false), 1600)
  }

  const isZh = locale === 'zh_CN'
  const traceEventProps = (event: TraceEvent) => ({
    'data-trace-interactive': true,
    'aria-label': event.label,
    'aria-pressed': selectedEventId === event.id,
    role: 'button',
    tabIndex: 0,
    className: 'cursor-pointer focus-visible:outline-ag-accent',
    onClick: (e: React.MouseEvent<SVGGElement>) => {
      e.stopPropagation()
      setSelectedEventId(event.id)
    },
    onKeyDown: (e: React.KeyboardEvent<SVGGElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        setSelectedEventId(event.id)
      }
    },
    onMouseEnter: () => setHoveredEventId(event.id),
    onMouseLeave: () => setHoveredEventId(null)
  })

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ag-bg text-ag-text select-none">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 sm:px-5">
        <div className="flex min-w-0 flex-1 basis-52 items-center gap-2">
          <button type="button" onClick={closeTraceView} className="md-button md-compact shrink-0" title={t(locale, 'settingsBack')}>
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden lg:inline">{t(locale, 'settingsBack')}</span>
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold">{t(locale, 'traceTitle')}</h1>
            <p className="truncate text-xs text-ag-secondary" title={session.title}>{session.title}</p>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1">
          <div className="flex items-center tabular-nums">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}
              className="md-icon-button md-compact shrink-0"
              disabled={zoom <= 0.25}
              title={isZh ? '缩小' : 'Zoom Out'}
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <span className="w-10 text-center text-xs">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
              className="md-icon-button md-compact shrink-0"
              disabled={zoom >= 4}
              title={isZh ? '放大' : 'Zoom In'}
            >
              <ZoomIn className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => resetCamera(true)}
              className="md-button md-compact"
              title={t(locale, 'traceResetCamera')}
            >
              <LocateFixed className="h-4 w-4" />
              <span className="hidden lg:inline">{t(locale, 'traceResetCamera')}</span>
            </button>
          </div>
          {window.aritsia.checkpoint && (
            <div className="flex items-center gap-x-1">
              <button
                type="button"
                onClick={() => void handleToggleCheckpoints()}
                aria-expanded={showCheckpoints}
                className="md-chip"
                title={isZh ? '检查点' : 'Checkpoints'}
              >
                <BookmarkCheck className="h-4 w-4" />
                <span className="hidden md:inline">{isZh ? '检查点' : 'Checkpoints'}</span>
              </button>
              {(['json', 'html'] as const).map((format) => (
                <button
                  key={format}
                  type="button"
                  onClick={() => void handleExportTrace(format)}
                  className="md-button md-tonal md-compact"
                  title={isZh ? `导出脱敏 ${format.toUpperCase()} 轨迹` : `Export redacted ${format.toUpperCase()} trace`}
                >
                  <Download className="hidden h-3.5 w-3.5 sm:block" />
                  {format.toUpperCase()}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <div className="flex shrink-0 items-center gap-4 overflow-x-auto whitespace-nowrap border-b border-ag-border px-4 pb-2 text-xs text-ag-secondary sm:px-5">
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <svg width="12" height="16" viewBox="0 0 12 16" className="shrink-0">
            <line x1="6" y1="8" x2="6" y2="14" stroke="var(--ag-plot-teal)" strokeWidth="1.6" />
            <circle cx="6" cy="5" r="3.4" fill="var(--ag-plot-teal)" />
            <circle cx="6" cy="14" r="1.4" fill="var(--ag-plot-teal)" />
          </svg>
          <span>{t(locale, 'traceLegendUser')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--ag-plot-pink)]" />
          <span>{t(locale, 'traceLegendComm')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-purple)]" />
          <span>{t(locale, 'traceLegendThinking')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-amber)]" />
          <span>{t(locale, 'traceLegendTool')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-blue)]" />
          <span>{t(locale, 'traceLegendOutput')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-green)]" />
          <span>{t(locale, 'traceLegendCompact')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <svg width="24" height="12" viewBox="0 0 24 12" className="shrink-0">
            <path
              d="M 2 2 C 11 2, 13 10, 22 10"
              fill="none"
              stroke="var(--ag-plot-blue)"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
          <span>{t(locale, 'traceLegendEdge')}</span>
        </span>
      </div>

      {showCheckpoints && (
        <section className="max-h-[24dvh] shrink-0 overflow-y-auto border-b border-ag-border px-4 py-2 text-xs sm:px-5">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">
              {isZh ? '会话执行检查点' : 'Session Checkpoints'} ({checkpoints.length})
            </h2>
            <button
              type="button"
              onClick={() => setShowCheckpoints(false)}
              className="md-icon-button md-compact shrink-0"
              title={t(locale, 'close')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {checkpoints.length === 0 ? (
            <p className="text-ag-secondary">{isZh ? '暂无检查点' : 'No checkpoints recorded'}</p>
          ) : (
            <ol className="divide-y divide-ag-border">
              {checkpoints.map((cp) => (
                <li key={cp.id} className="flex items-baseline justify-between gap-3 py-2">
                  <div className="min-w-0 text-ag-secondary [overflow-wrap:anywhere]">
                    <span className="mr-1.5 font-medium text-ag-text">#{cp.stepIndex} {cp.toolName}</span>
                    {cp.resultSummary}
                  </div>
                  <time className="shrink-0 tabular-nums text-ag-secondary">
                    {new Date(cp.timestamp).toLocaleTimeString()}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {events.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ag-secondary">
          <Activity className="h-8 w-8 text-ag-muted" />
          <div className="text-[13px]">{t(locale, 'traceEmpty')}</div>
        </div>
      ) : (
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-ag-bg">

          <div
            ref={viewportRef}
            onMouseDown={handleCanvasMouseDown}
            onWheel={handleCanvasWheel}
            onTouchStart={handleCanvasTouchStart}
            onTouchMove={handleCanvasTouchMove}
            onTouchEnd={handleCanvasTouchEnd}
            className={`w-full h-full overflow-auto ${
              isPanning ? 'cursor-grabbing' : 'cursor-grab'
            }`}
            style={{ touchAction: 'none' }}
          >
            <div
              className="relative"
              style={{
                width: `${worldWidth}px`,
                height: `${worldHeight}px`,
                backgroundImage:
                  'radial-gradient(var(--ag-grid) 1px, transparent 1px)',
                backgroundSize: '24px 24px'
              }}
            >

              <div
                className="absolute overflow-hidden border-y border-ag-border bg-ag-surface"
                style={{
                  left: `${WORLD_PAD_LEFT}px`,
                  top: `${WORLD_PAD_TOP}px`,
                  width: `${diagramWidth}px`,
                  height: `${diagramHeight}px`
                }}
              >
                {/* Left Agent Lane Label Column */}
                <div
                  className="absolute inset-y-0 left-0 z-10 border-r border-ag-border bg-ag-sidebar"
                  style={{ width: `${labelColW}px` }}
                >
                  <div
                    style={{ height: `${RULER_HEIGHT}px` }}
                    className="flex items-center justify-between border-b border-ag-border px-3 text-xs font-medium text-ag-secondary"
                  >
                    <span>Agent ({lanes.length})</span>
                    <span className="tabular-nums text-[11px]">
                      {events.length} {isZh ? '事件' : 'events'}
                    </span>
                  </div>

                  {lanes.map((lane) => (
                    <div
                      key={lane.id}
                      style={{
                        height: `${LANE_HEIGHT}px`,
                        paddingLeft: `${12 + Math.min(4, lane.depth) * 12}px`
                      }}
                      className="flex items-center justify-between gap-1 border-b border-ag-border pr-1"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              lane.isRoot
                                ? 'bg-ag-text'
                                : lane.status === 'running'
                                  ? 'bg-ag-accent animate-pulse'
                                  : lane.status === 'stopped'
                                    ? 'bg-ag-warn'
                                    : lane.status === 'error'
                                      ? 'bg-ag-danger'
                                      : 'bg-ag-success'
                            }`}
                          />
                          <span className="truncate text-xs font-medium text-ag-text">
                            {lane.isRoot ? t(locale, 'subAgentRootLabel') : lane.title}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-1 pl-3.5">
                          {!lane.isRoot && lane.mode && (
                            <span className="shrink-0 text-[11px] font-medium text-ag-accent">
                              {lane.mode === 'continuable'
                                ? t(locale, 'subAgentModeContinuable')
                                : t(locale, 'subAgentModeInstant')}
                            </span>
                          )}
                          <span className="truncate text-[11px] text-ag-secondary">
                            {lane.isRoot ? session.title : lane.role || ''}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setActiveSubAgent(session.id, lane.isRoot ? null : lane.id)
                          closeTraceView()
                        }}
                        title={locale === 'zh_CN' ? '跳转到该对话' : 'Inspect Conversation'}
                        className="md-icon-button md-compact shrink-0"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Right SVG Horizontal Trajectory Timeline */}
                <svg
                  width={timelineWidth}
                  height={diagramHeight}
                  className="block absolute top-0"
                  style={{ left: `${labelColW}px` }}
                  onClick={() => {
                    if (!panStartRef.current?.moved) setSelectedEventId(null)
                  }}
                >
                  <defs>
                    {Object.entries(EDGE_COLORS).map(([kind, cfg]) => (
                      <marker
                        key={kind}
                        id={`trace-arrow-${kind}`}
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={cfg.stroke} />
                      </marker>
                    ))}
                  </defs>

                  {/* Top Time Ruler Background */}
                  <rect x={0} y={0} width={timelineWidth} height={RULER_HEIGHT} fill="rgb(var(--ag-sidebar-rgb))" />
                  <line
                    x1={0}
                    y1={RULER_HEIGHT}
                    x2={timelineWidth}
                    y2={RULER_HEIGHT}
                    stroke="var(--ag-grid)"
                    strokeWidth={1}
                  />

                  {/* Vertical Grid Lines & Ruler Labels */}
                  {rulerTicks.map((tick, idx) => (
                    <g key={idx}>
                      <line
                        x1={tick.x}
                        y1={RULER_HEIGHT}
                        x2={tick.x}
                        y2={diagramHeight}
                        stroke="var(--ag-grid)"
                        strokeDasharray="3 4"
                      />
                      <line
                        x1={tick.x}
                        y1={RULER_HEIGHT - 6}
                        x2={tick.x}
                        y2={RULER_HEIGHT}
                        stroke="var(--ag-border-strong)"
                      />
                      <text
                        x={tick.x + 4}
                        y={24}
                        fill="var(--ag-plot-axis)"
                        fontSize={10}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {tick.label}
                      </text>
                    </g>
                  ))}

                  {/* Lane Separators + Straight Horizontal Process Lines */}
                  {lanes.map((lane, idx) => {
                    const y = laneY(idx)
                    const rowBottom = RULER_HEIGHT + (idx + 1) * LANE_HEIGHT
                    const b = laneBounds.get(lane.id)
                    const xStart = b ? timeToX(b.startTs) : TIMELINE_PAD_X
                    const xEnd = b
                      ? Math.max(xStart + 24, timeToX(b.endTs))
                      : timelineWidth - TIMELINE_PAD_X

                    return (
                      <g key={lane.id}>
                        <line
                          x1={0}
                          y1={rowBottom}
                          x2={timelineWidth}
                          y2={rowBottom}
                          stroke="var(--ag-grid)"
                        />
                        <line
                          x1={TIMELINE_PAD_X}
                          y1={y}
                          x2={timelineWidth - TIMELINE_PAD_X}
                          y2={y}
                          stroke="var(--ag-grid)"
                          strokeWidth={1}
                        />
                        <line
                          x1={xStart}
                          y1={y}
                          x2={xEnd}
                          y2={y}
                          stroke={
                            lane.isRoot
                              ? 'var(--ag-plot-axis)'
                              : 'var(--ag-border-strong)'
                          }
                          strokeWidth={2.5}
                          strokeLinecap="round"
                        />
                      </g>
                    )
                  })}

                  {/* Easing Cubic Bézier Curves Connecting Agents */}
                  {edgeEvents.map((ev) => {
                    const fromIdx = laneIndexMap.get(ev.fromAgentId)
                    const toIdx = laneIndexMap.get(ev.toAgentId)
                    if (fromIdx === undefined || toIdx === undefined) return null

                    const y1 = laneY(fromIdx)
                    const y2 = laneY(toIdx)
                    const x1 = timeToX(ev.timestamp)
                    const laneDelta = Math.abs(y2 - y1)
                    const lead = Math.max(28, Math.min(72, laneDelta * 0.45))
                    const x2 = Math.min(timelineWidth - 18, x1 + lead)
                    const ctrlDx = (x2 - x1) * 0.68

                    const pathD =
                      fromIdx === toIdx
                        ? `M ${x1} ${y1} C ${x1 + 12} ${y1 - 26}, ${x2 - 12} ${y2 - 26}, ${x2} ${y2}`
                        : `M ${x1} ${y1} C ${x1 + ctrlDx} ${y1}, ${x2 - ctrlDx} ${y2}, ${x2} ${y2}`

                    const cfg = EDGE_COLORS[ev.edgeType]
                    const active = selectedEventId === ev.id || hoveredEventId === ev.id

                    return (
                      <g key={ev.id} {...traceEventProps(ev)}>
                        <path d={pathD} fill="none" stroke="transparent" strokeWidth={14} />
                        <path
                          d={pathD}
                          fill="none"
                          stroke={cfg.stroke}
                          strokeWidth={active ? 3 : 2}
                          strokeDasharray={cfg.dash}
                          strokeOpacity={active ? 1 : 0.82}
                          markerEnd={`url(#trace-arrow-${ev.edgeType})`}
                        />
                        <circle
                          cx={x1}
                          cy={y1}
                          r={active ? 4.5 : 3.2}
                          fill={cfg.stroke}
                          stroke="var(--ag-plot-dot)"
                          strokeWidth={1.5}
                        />
                      </g>
                    )
                  })}

                  {/* Short spans render as points. */}
                  {spanEvents.map((ev) => {
                    const idx = laneIndexMap.get(ev.agentId)
                    if (idx === undefined) return null
                    const y = laneY(idx)
                    const x1 = timeToX(ev.startAt)
                    const x2 = timeToX(ev.endAt)
                    const rawWidth = Math.max(0, x2 - x1)
                    const color = SPAN_COLORS[ev.phase]
                    const active = selectedEventId === ev.id || hoveredEventId === ev.id
                    const isUltraShort = rawWidth < 8
                    const barHeight = active ? 20 : 15
                    const cornerRadius = Math.floor(barHeight / 2 / 3)

                    return (
                      <g key={ev.id} {...traceEventProps(ev)}>
                        {isUltraShort ? (
                          <>
                            {active && (
                              <circle cx={x1} cy={y} r={11} fill={color} fillOpacity={0.22} />
                            )}
                            <circle
                              cx={x1}
                              cy={y}
                              r={active ? 6.2 : 4.8}
                              fill={color}
                              stroke={active ? 'rgb(var(--ag-text-rgb))' : 'var(--ag-plot-dot)'}
                              strokeWidth={2}
                            />
                          </>
                        ) : (
                          <>
                            <rect
                              x={x1}
                              y={y - barHeight / 2}
                              width={rawWidth}
                              height={barHeight}
                              rx={cornerRadius}
                              ry={cornerRadius}
                              fill={color}
                              fillOpacity={active ? 0.96 : 0.82}
                              stroke={active ? 'rgb(var(--ag-text-rgb))' : color}
                              strokeWidth={active ? 1.8 : 0.8}
                            />
                            {rawWidth >= 48 && (
                              <text
                                x={x1 + 8}
                                y={y + 3.5}
                                fill="var(--ag-plot-dot)"
                                fontSize={10}
                                fontWeight={600}
                                className="pointer-events-none"
                              >
                                {ev.label.length > Math.floor((rawWidth - 14) / 7)
                                  ? `${ev.label.slice(0, Math.max(2, Math.floor((rawWidth - 18) / 7)))}…`
                                  : ev.label}
                              </text>
                            )}
                          </>
                        )}
                      </g>
                    )
                  })}

                  {/* Pin user inputs above the agent lane. */}
                  {pointEvents.map((ev) => {
                    const idx = laneIndexMap.get(ev.agentId)
                    if (idx === undefined) return null
                    const y = laneY(idx)
                    const x = timeToX(ev.timestamp)
                    const color = POINT_COLORS[ev.pointType]
                    const active = selectedEventId === ev.id || hoveredEventId === ev.id
                    const isInputPin = ev.pointType === 'user_input'

                    if (isInputPin) {
                      const headR = active ? 6.5 : 5.4
                      const headY = y - 18
                      return (
                        <g key={ev.id} {...traceEventProps(ev)}>

                          <rect
                            x={x - 10}
                            y={headY - 10}
                            width={20}
                            height={32}
                            fill="transparent"
                          />
                          {active && (
                            <circle
                              cx={x}
                              cy={headY}
                              r={11.5}
                              fill={color}
                              fillOpacity={0.22}
                            />
                          )}

                          <line
                            x1={x}
                            y1={headY + headR - 1}
                            x2={x}
                            y2={y}
                            stroke={active ? 'rgb(var(--ag-text-rgb))' : color}
                            strokeWidth={active ? 2.2 : 1.8}
                            strokeLinecap="round"
                          />

                          <circle cx={x} cy={y} r={2.3} fill={color} />

                          <circle
                            cx={x}
                            cy={headY}
                            r={headR}
                            fill={color}
                            stroke={active ? 'rgb(var(--ag-text-rgb))' : 'var(--ag-plot-dot)'}
                            strokeWidth={2}
                          />
                        </g>
                      )
                    }

                    return (
                      <g key={ev.id} {...traceEventProps(ev)}>
                        {active && (
                          <circle cx={x} cy={y} r={11.5} fill={color} fillOpacity={0.22} />
                        )}
                        <circle
                          cx={x}
                          cy={y}
                          r={active ? 6.5 : 5.4}
                          fill={color}
                          stroke={active ? 'rgb(var(--ag-text-rgb))' : 'var(--ag-plot-dot)'}
                          strokeWidth={2}
                        />
                      </g>
                    )
                  })}
                </svg>
              </div>
            </div>
          </div>
        </div>
      )}

      {selectedEvent && resolvedInspector ? (
        <section
          key={selectedEvent.id}
          className="max-h-[42dvh] min-w-0 shrink-0 overflow-y-auto border-t border-ag-border px-4 pb-4 pt-2 text-[13px] select-text [overflow-wrap:anywhere] sm:px-5"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h2 className="font-semibold">{selectedEvent.label}</h2>
                <span className="text-xs text-ag-secondary">
                  {selectedEvent.kind === 'span'
                    ? selectedEvent.phase
                    : selectedEvent.kind === 'point'
                      ? selectedEvent.pointType
                      : selectedEvent.edgeType}
                </span>
                {resolvedInspector.finalResult && (
                  <span className={resolvedInspector.exitCode ? 'text-ag-danger' : 'text-ag-success'}>
                    {resolvedInspector.finalResult}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-ag-secondary">
                <span>
                  {selectedEvent.kind === 'edge'
                    ? `${laneById.get(selectedEvent.fromAgentId)?.title || selectedEvent.fromAgentId} → ${laneById.get(selectedEvent.toAgentId)?.title || selectedEvent.toAgentId}`
                    : laneById.get(selectedEvent.agentId)?.title || selectedEvent.agentId}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3 shrink-0" />
                  {selectedEvent.kind === 'span'
                    ? `${formatClock(selectedEvent.startAt)} – ${formatClock(selectedEvent.endAt)}`
                    : formatClock(selectedEvent.timestamp)}
                </span>
                {selectedEvent.kind === 'span' && (
                  <span>{formatDuration(selectedEvent.endAt - selectedEvent.startAt)}</span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center">
              <button
                type="button"
                onClick={() => void handleCopyInspector()}
                className="md-button md-compact"
                title={t(locale, 'copy')}
              >
                {copiedInspector ? <Check className="h-4 w-4 text-ag-success" /> : <Copy className="h-4 w-4" />}
                <span className="hidden sm:inline">{t(locale, 'copy')}</span>
              </button>
              <button
                type="button"
                className="md-icon-button md-compact shrink-0"
                title={t(locale, 'close')}
                onClick={() => setSelectedEventId(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          {resolvedInspector.rawCommand && (
            <div className="mt-3">
              <h3 className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ag-secondary">
                <Terminal className="h-3.5 w-3.5" />
                {t(locale, 'toolRawCommand')}
              </h3>
              <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">
                {resolvedInspector.rawCommand}
              </pre>
            </div>
          )}
          <div className="mt-3">
            {resolvedInspector.outputLog && (
              <h3 className="mb-1 text-xs font-medium text-ag-secondary">{t(locale, 'toolOutputLog')}</h3>
            )}
            <pre
              className={`whitespace-pre-wrap font-mono text-xs leading-relaxed [overflow-wrap:anywhere] ${resolvedInspector.exitCode ? 'text-ag-danger' : 'text-ag-text'}`}
            >
              {resolvedInspector.outputLog || resolvedInspector.detailText}
            </pre>
          </div>
          {resolvedInspector.previewImages?.length ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {resolvedInspector.previewImages.map((imgPath, idx) => (
                <button
                  key={imgPath}
                  type="button"
                  onClick={() => setLightboxPath(imgPath)}
                  className="max-w-full cursor-zoom-in overflow-hidden rounded-xl bg-checkerboard focus-visible:outline-ag-accent"
                >
                  <img
                    src={window.aritsia.toFileUrl(imgPath)}
                    alt={isZh ? `轨迹预览图 ${idx + 1}` : `Trace preview ${idx + 1}`}
                    className="h-[92px] max-w-full object-contain"
                  />
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ) : events.length > 0 && (
        <p className="shrink-0 border-t border-ag-border px-4 py-3 text-center text-xs text-ag-secondary">
          {t(locale, 'traceDetailEmpty')}
        </p>
      )}

      {lightboxPath && (
        <div
          onClick={() => setLightboxPath(null)}
          className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/85 p-6"
        >
          <button
            type="button"
            onClick={() => setLightboxPath(null)}
            title={t(locale, 'close')}
            className="md-icon-button md-tonal absolute right-5 top-10"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={window.aritsia.toFileUrl(lightboxPath)}
            alt={isZh ? '轨迹预览图' : 'Trace preview'}
            className="max-h-full max-w-full bg-checkerboard object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  )
}
