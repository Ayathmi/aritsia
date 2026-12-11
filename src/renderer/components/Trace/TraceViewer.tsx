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

const SPAN_COLORS: Record<TraceSpanPhase, { fill: string; stroke: string }> = {
  thinking: { fill: 'var(--ag-plot-purple)', stroke: 'var(--ag-plot-purple)' },
  tool: { fill: 'var(--ag-plot-amber)', stroke: 'var(--ag-plot-amber)' },
  output: { fill: 'var(--ag-plot-blue)', stroke: 'var(--ag-plot-blue)' },
  compacting: { fill: 'var(--ag-plot-green)', stroke: 'var(--ag-plot-green)' }
}

const POINT_COLORS: Record<TracePointKind, { fill: string; ring: string }> = {
  user_input: { fill: 'var(--ag-plot-teal)', ring: 'var(--ag-plot-teal)' },
  context_inject: { fill: 'var(--ag-plot-pink)', ring: 'var(--ag-plot-pink)' },
  ask_prompt: { fill: 'var(--ag-plot-amber)', ring: 'var(--ag-plot-amber)' },
  ask_reply: { fill: 'var(--ag-plot-pink)', ring: 'var(--ag-plot-pink)' },
  agent_start: { fill: 'var(--ag-plot-green)', ring: 'var(--ag-plot-green)' },
  agent_stop: { fill: 'var(--ag-plot-red)', ring: 'var(--ag-plot-red)' },
  error: { fill: 'var(--ag-plot-red)', ring: 'var(--ag-plot-red)' }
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
      const list = await window.aritsia.checkpoint.list(session.id)
      setCheckpoints(list || [])
    }
  }
  const [isCompactScreen, setIsCompactScreen] = useState(
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  )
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

  // Active-only time projection: directly omits periods with no output, no thinking, and no tool/command calls (Item #11)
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

  // Selected event + fallback lookup against lane TimelineItems for legacy traces without embedded detail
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

      // Fallback enrichment from persisted session items if older trace event lacked structured fields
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

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 w-full bg-ag-sidebar p-2 pt-0.5 select-none overflow-hidden">
      {/* Outer Concentric Rounded Frame strictly bounded inside window */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 w-full rounded-[16px] bg-ag-bg border border-white/[0.08] overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
        {/* Strict 3-Zone Non-Crowding Top Bar */}
        <header className="px-3 sm:px-5 py-2 sm:py-3 border-b border-white/[0.07] bg-[#111216]/90 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:gap-3 shrink-0">
          {/* Left Zone */}
          <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
            <button
              type="button"
              onClick={closeTraceView}
              className="h-8 px-2.5 sm:px-3 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[12px] sm:text-[12.5px] text-white flex items-center gap-1.5 transition shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span>{t(locale, 'settingsBack')}</span>
            </button>
            <Activity className="w-4 h-4 shrink-0 text-ag-secondary hidden sm:block" />
            <h1 className="text-[13.5px] sm:text-[14.5px] font-semibold text-white shrink-0 whitespace-nowrap">
              {t(locale, 'traceTitle')}
            </h1>
          </div>

          {/* Center Zone */}
          <div className="min-w-0 px-1">
            <div className="text-[11.5px] sm:text-[12px] text-ag-muted truncate" title={session.title}>
              {session.title}
            </div>
          </div>

          {/* Right Zone: Zoom Controls & Reset Camera */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 whitespace-nowrap">
            <div className="flex items-center gap-0.5 sm:gap-1 p-0.5 sm:p-1 rounded-xl bg-[#16171d] border border-white/[0.08] shrink-0">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}
                className="p-1 rounded-lg text-ag-secondary hover:text-white hover:bg-white/[0.08] transition"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="w-9 sm:w-11 text-center text-[11px] sm:text-[11.5px] tabular-nums text-white">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
                className="p-1 rounded-lg text-ag-secondary hover:text-white hover:bg-white/[0.08] transition"
                title="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleToggleCheckpoints()}
              className={`h-8 px-2 sm:px-2.5 rounded-xl border text-[11.5px] flex items-center gap-1 transition shrink-0 whitespace-nowrap ${
                showCheckpoints
                  ? 'bg-ag-accent/20 border-ag-accent/40 text-ag-accent'
                  : 'bg-[#16171d] hover:bg-white/[0.1] border-white/[0.08] text-ag-secondary hover:text-white'
              }`}
              title={locale === 'zh_CN' ? '查看执行检查点' : 'Execution Checkpoints'}
            >
              <BookmarkCheck className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden md:inline">{locale === 'zh_CN' ? '检查点' : 'Checkpoints'}</span>
            </button>

            {window.aritsia.checkpoint && (
              <>
                <button
                  type="button"
                  onClick={() => void handleExportTrace('json')}
                  className="h-8 px-2 rounded-xl bg-[#16171d] hover:bg-white/[0.1] border border-white/[0.08] text-[11px] text-ag-secondary hover:text-white flex items-center gap-1 transition shrink-0"
                  title={locale === 'zh_CN' ? '导出脱敏 JSON 轨迹' : 'Export Redacted Trace JSON'}
                >
                  <Download className="w-3 h-3" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportTrace('html')}
                  className="h-8 px-2 rounded-xl bg-[#16171d] hover:bg-white/[0.1] border border-white/[0.08] text-[11px] text-ag-secondary hover:text-white flex items-center gap-1 transition shrink-0"
                  title={locale === 'zh_CN' ? '导出独立 HTML 轨迹报告' : 'Export Standalone HTML Report'}
                >
                  <Download className="w-3 h-3" />
                  <span>HTML</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => resetCamera(true)}
              className="h-8 px-2 sm:px-2.5 rounded-xl bg-[#16171d] hover:bg-white/[0.1] border border-white/[0.08] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1.5 transition shrink-0 whitespace-nowrap"
              title={t(locale, 'traceResetCamera')}
            >
              <LocateFixed className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{t(locale, 'traceResetCamera')}</span>
            </button>
          </div>
        </header>

        {/* Legend Strip */}
        <div className="px-3 sm:px-5 py-1.5 sm:py-2 border-b border-white/[0.06] bg-[#0e0f13] flex items-center gap-2.5 sm:gap-4 flex-wrap text-[10.5px] sm:text-[11.5px] text-ag-secondary shrink-0">
          <span className="inline-flex items-center gap-1.5">
            <svg width="12" height="16" viewBox="0 0 12 16" className="shrink-0">
              <line x1="6" y1="8" x2="6" y2="14" stroke="var(--ag-plot-teal)" strokeWidth="1.6" />
              <circle cx="6" cy="5" r="3.4" fill="var(--ag-plot-teal)" />
              <circle cx="6" cy="14" r="1.4" fill="var(--ag-plot-teal)" />
            </svg>
            <span>{t(locale, 'traceLegendUser')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--ag-plot-pink)]" />
            <span>{t(locale, 'traceLegendComm')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-purple)]" />
            <span>{t(locale, 'traceLegendThinking')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-amber)]" />
            <span>{t(locale, 'traceLegendTool')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-blue)]" />
            <span>{t(locale, 'traceLegendOutput')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-[2px] bg-[var(--ag-plot-green)]" />
            <span>{t(locale, 'traceLegendCompact')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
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

        {/* F16: Collapsible Execution Checkpoints Panel */}
        {showCheckpoints && (
          <div className="px-4 py-2.5 border-b border-white/[0.07] bg-[#12131a] max-h-[160px] overflow-y-auto shrink-0 space-y-1.5">
            <div className="text-[11.5px] font-medium text-white flex items-center justify-between">
              <span>
                {locale === 'zh_CN'
                  ? `会话执行检查点 (${checkpoints.length})`
                  : `Session Execution Checkpoints (${checkpoints.length})`}
              </span>
              <button
                type="button"
                onClick={() => setShowCheckpoints(false)}
                className="text-ag-muted hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {checkpoints.length === 0 ? (
              <div className="text-[11.5px] text-ag-muted">
                {locale === 'zh_CN' ? '暂无已记录的执行检查点' : 'No checkpoints recorded for this session yet'}
              </div>
            ) : (
              checkpoints.map((cp) => (
                <div
                  key={cp.id}
                  className="px-2.5 py-1.5 rounded-lg bg-ag-bg border border-white/[0.06] flex items-center justify-between gap-2 text-[11px]"
                >
                  <div className="min-w-0 truncate text-ag-secondary">
                    <span className="text-white font-medium mr-1.5">#{cp.stepIndex} {cp.toolName}</span>
                    <span>{cp.resultSummary}</span>
                  </div>
                  <span className="text-ag-muted shrink-0 font-mono">
                    {new Date(cp.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {/* Main Unbounded Scrollable/Pannable Canvas + Bottom Inspector */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col p-3 gap-3 overflow-hidden">
          {events.length === 0 ? (
            <div className="flex-1 min-h-0 rounded-2xl bg-[#111216] border border-white/[0.07] flex flex-col items-center justify-center gap-3 text-ag-muted p-8">
              <Activity className="w-9 h-9 text-white/20" />
              <div className="text-[13px]">{t(locale, 'traceEmpty')}</div>
            </div>
          ) : (
            <div className="flex-1 min-w-0 min-h-0 relative rounded-2xl bg-[#0c0d12] border border-white/[0.08] overflow-hidden">
              {/* Native 2D Scrollable Unbounded Canvas (strictly inside window, scrolls & drags in all 4 directions) */}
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
                  {/* Diagram Board placed inside unbounded world space */}
                  <div
                    className="absolute rounded-2xl bg-[#101117]/95 border border-white/[0.08] shadow-panel overflow-hidden"
                    style={{
                      left: `${WORLD_PAD_LEFT}px`,
                      top: `${WORLD_PAD_TOP}px`,
                      width: `${diagramWidth}px`,
                      height: `${diagramHeight}px`
                    }}
                  >
                    {/* Left Agent Lane Label Column */}
                    <div
                      className="absolute left-0 top-0 bottom-0 bg-[#13141b] border-r border-white/[0.08] z-10"
                      style={{ width: `${labelColW}px` }}
                    >
                      <div
                        style={{ height: `${RULER_HEIGHT}px` }}
                        className="px-3.5 flex items-center justify-between text-[11px] font-medium text-ag-muted border-b border-white/[0.06]"
                      >
                        <span>Agent ({lanes.length})</span>
                        <span className="tabular-nums text-[10px] opacity-75">
                          {events.length} ev
                        </span>
                      </div>

                      {lanes.map((lane) => (
                        <div
                          key={lane.id}
                          style={{
                            height: `${LANE_HEIGHT}px`,
                            paddingLeft: `${12 + Math.min(4, lane.depth) * 12}px`
                          }}
                          className="pr-2.5 border-b border-white/[0.04] flex items-center justify-between gap-2 group"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  lane.isRoot
                                    ? 'bg-white'
                                    : lane.status === 'running'
                                      ? 'bg-sky-400 animate-pulse'
                                      : lane.status === 'stopped'
                                        ? 'bg-amber-400'
                                        : lane.status === 'error'
                                          ? 'bg-red-400'
                                          : 'bg-emerald-400'
                                }`}
                              />
                              <span className="text-[12px] font-medium text-white truncate">
                                {lane.isRoot ? t(locale, 'subAgentRootLabel') : lane.title}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 mt-1 pl-3.5">
                              {!lane.isRoot && lane.mode && (
                                <span
                                  className={`px-1.5 py-0.2 rounded text-[9.5px] shrink-0 ${
                                    lane.mode === 'continuable'
                                      ? 'bg-sky-500/15 text-sky-300'
                                      : 'bg-purple-500/15 text-purple-300'
                                  }`}
                                >
                                  {lane.mode === 'continuable'
                                    ? t(locale, 'subAgentModeContinuable')
                                    : t(locale, 'subAgentModeInstant')}
                                </span>
                              )}
                              <span className="text-[10.5px] text-ag-muted truncate">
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
                            className="opacity-80 sm:opacity-0 sm:group-hover:opacity-100 p-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-ag-secondary hover:text-white transition shrink-0"
                          >
                            <ExternalLink className="w-3 h-3" />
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

                        const cfg = EDGE_COLORS[ev.edgeType] || EDGE_COLORS.message
                        const active = selectedEventId === ev.id || hoveredEventId === ev.id

                        return (
                          <g
                            key={ev.id}
                            data-trace-interactive="true"
                            className="cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedEventId(ev.id)
                            }}
                            onMouseEnter={() => setHoveredEventId(ev.id)}
                            onMouseLeave={() => setHoveredEventId(null)}
                          >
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

                      {/* Clickable Colored Horizontal Phase Spans (Item #12: 1/3 floored corner radius + ultra-short spans rendered as dots) */}
                      {spanEvents.map((ev) => {
                        const idx = laneIndexMap.get(ev.agentId)
                        if (idx === undefined) return null
                        const y = laneY(idx)
                        const x1 = timeToX(ev.startAt)
                        const x2 = timeToX(ev.endAt)
                        const rawWidth = Math.max(0, x2 - x1)
                        const cfg = SPAN_COLORS[ev.phase] || SPAN_COLORS.output
                        const active = selectedEventId === ev.id || hoveredEventId === ev.id
                        const isUltraShort = rawWidth < 8
                        const barHeight = active ? 20 : 15
                        const cornerRadius = Math.floor(barHeight / 2 / 3)

                        return (
                          <g
                            key={ev.id}
                            data-trace-interactive="true"
                            className="cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedEventId(ev.id)
                            }}
                            onMouseEnter={() => setHoveredEventId(ev.id)}
                            onMouseLeave={() => setHoveredEventId(null)}
                          >
                            {isUltraShort ? (
                              <>
                                {active && (
                                  <circle cx={x1} cy={y} r={11} fill={cfg.fill} fillOpacity={0.22} />
                                )}
                                <circle
                                  cx={x1}
                                  cy={y}
                                  r={active ? 6.2 : 4.8}
                                  fill={cfg.fill}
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
                                  fill={cfg.fill}
                                  fillOpacity={active ? 0.96 : 0.82}
                                  stroke={active ? 'rgb(var(--ag-text-rgb))' : cfg.stroke}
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

                      {/* Clickable Colored Time-Point Markers (Item #13: Input points styled as map pins: top circle + downward stem + anchor dot) */}
                      {pointEvents.map((ev) => {
                        const idx = laneIndexMap.get(ev.agentId)
                        if (idx === undefined) return null
                        const y = laneY(idx)
                        const x = timeToX(ev.timestamp)
                        const cfg = POINT_COLORS[ev.pointType] || POINT_COLORS.context_inject
                        const active = selectedEventId === ev.id || hoveredEventId === ev.id
                        const isInputPin = ev.pointType === 'user_input'

                        if (isInputPin) {
                          const headR = active ? 6.5 : 5.4
                          const headY = y - 18
                          return (
                            <g
                              key={ev.id}
                              data-trace-interactive="true"
                              className="cursor-pointer"
                              onClick={(e) => {
                                e.stopPropagation()
                                setSelectedEventId(ev.id)
                              }}
                              onMouseEnter={() => setHoveredEventId(ev.id)}
                              onMouseLeave={() => setHoveredEventId(null)}
                            >
                              {/* Generous invisible hit area covering head + stem */}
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
                                  fill={cfg.fill}
                                  fillOpacity={0.22}
                                />
                              )}
                              {/* Downward straight line pointing from top circle to the agent baseline */}
                              <line
                                x1={x}
                                y1={headY + headR - 1}
                                x2={x}
                                y2={y}
                                stroke={active ? 'rgb(var(--ag-text-rgb))' : cfg.fill}
                                strokeWidth={active ? 2.2 : 1.8}
                                strokeLinecap="round"
                              />
                              {/* Anchor dot right on the agent horizontal line */}
                              <circle cx={x} cy={y} r={2.3} fill={cfg.fill} />
                              {/* Top circle retaining exact input-point style */}
                              <circle
                                cx={x}
                                cy={headY}
                                r={headR}
                                fill={cfg.fill}
                                stroke={active ? 'rgb(var(--ag-text-rgb))' : 'var(--ag-plot-dot)'}
                                strokeWidth={2}
                              />
                            </g>
                          )
                        }

                        return (
                          <g
                            key={ev.id}
                            data-trace-interactive="true"
                            className="cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedEventId(ev.id)
                            }}
                            onMouseEnter={() => setHoveredEventId(ev.id)}
                            onMouseLeave={() => setHoveredEventId(null)}
                          >
                            {active && (
                              <circle cx={x} cy={y} r={11.5} fill={cfg.fill} fillOpacity={0.22} />
                            )}
                            <circle
                              cx={x}
                              cy={y}
                              r={active ? 6.5 : 5.4}
                              fill={cfg.fill}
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

              {/* Floating Quick Reset Camera Button inside Canvas Corner */}
              <button
                type="button"
                onClick={() => resetCamera(true)}
                className="absolute bottom-3.5 right-3.5 z-20 h-8 px-3 rounded-xl bg-[#16171f]/90 hover:bg-[#1e202b] backdrop-blur-md border border-white/[0.12] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1.5 shadow-panel transition"
                title={t(locale, 'traceResetCamera')}
              >
                <LocateFixed className="w-3.5 h-3.5" />
                <span>{t(locale, 'traceResetCamera')}</span>
              </button>
            </div>
          )}

          {/* Concentric Bottom Detail Inspector Panel (Full Output, Commands, Logs & Images) */}
          <div className="h-[224px] shrink-0 rounded-2xl bg-[#111217] border border-white/[0.08] p-3.5 flex flex-col min-h-0">
            {selectedEvent && resolvedInspector ? (
              <>
                <div className="flex items-center justify-between gap-3 pb-2 border-b border-white/[0.06] shrink-0 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span className="px-2 py-0.5 rounded-md bg-white/[0.08] text-[11px] font-medium text-white uppercase tracking-wide shrink-0">
                      {selectedEvent.kind === 'span'
                        ? selectedEvent.phase
                        : selectedEvent.kind === 'point'
                          ? selectedEvent.pointType
                          : selectedEvent.edgeType}
                    </span>
                    <span className="text-[13px] font-medium text-white truncate">
                      {selectedEvent.label}
                    </span>
                    {resolvedInspector.finalResult && (
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-medium shrink-0 ${
                          resolvedInspector.exitCode && resolvedInspector.exitCode !== 0
                            ? 'bg-red-500/15 text-red-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        {resolvedInspector.finalResult}
                      </span>
                    )}
                    <span className="text-[11.5px] text-ag-muted truncate">
                      {selectedEvent.kind === 'edge'
                        ? `${laneById.get(selectedEvent.fromAgentId)?.title || selectedEvent.fromAgentId} → ${laneById.get(selectedEvent.toAgentId)?.title || selectedEvent.toAgentId}`
                        : laneById.get(selectedEvent.agentId)?.title || selectedEvent.agentId}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 text-[11.5px] text-ag-secondary tabular-nums shrink-0">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 text-ag-muted" />
                      {selectedEvent.kind === 'span'
                        ? `${formatClock(selectedEvent.startAt)} – ${formatClock(selectedEvent.endAt)}`
                        : formatClock(selectedEvent.timestamp)}
                    </span>
                    {selectedEvent.kind === 'span' && (
                      <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-white">
                        {formatDuration(selectedEvent.endAt - selectedEvent.startAt)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyInspector()}
                      className="px-2 py-0.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-ag-secondary hover:text-white flex items-center gap-1 transition"
                    >
                      {copiedInspector ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{t(locale, 'copy')}</span>
                    </button>
                  </div>
                </div>

                {/* Scrollable Rich Content Area */}
                <div className="flex-1 min-h-0 overflow-auto pt-2.5 space-y-2.5 select-text">
                  {resolvedInspector.rawCommand && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-ag-muted">
                        <Terminal className="w-3 h-3" />
                        <span>{t(locale, 'toolRawCommand')}</span>
                      </div>
                      <pre className="p-2.5 rounded-lg bg-[#09090d] border border-white/[0.06] text-[11.5px] text-ag-text font-mono whitespace-pre-wrap break-all">
                        {resolvedInspector.rawCommand}
                      </pre>
                    </div>
                  )}

                  {resolvedInspector.outputLog ? (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-ag-muted">
                        {t(locale, 'toolOutputLog')}
                      </div>
                      <pre
                        className={`p-2.5 rounded-lg bg-[#09090d] border border-white/[0.06] text-[11.5px] font-mono whitespace-pre-wrap break-all ${
                          resolvedInspector.exitCode && resolvedInspector.exitCode !== 0
                            ? 'text-red-300/90'
                            : 'text-ag-secondary'
                        }`}
                      >
                        {resolvedInspector.outputLog}
                      </pre>
                    </div>
                  ) : (
                    <pre className="p-2.5 rounded-lg bg-[#09090d] border border-white/[0.06] text-[12px] text-ag-text font-mono whitespace-pre-wrap break-words">
                      {resolvedInspector.detailText}
                    </pre>
                  )}

                  {resolvedInspector.previewImages && resolvedInspector.previewImages.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {resolvedInspector.previewImages.map((imgPath, idx) => (
                        <button
                          key={`tr_img_${idx}`}
                          type="button"
                          onClick={() => setLightboxPath(imgPath)}
                          className="rounded-lg overflow-hidden bg-checkerboard border border-white/[0.1] hover:border-white/30 transition"
                        >
                          <img
                            src={window.aritsia.toFileUrl(imgPath)}
                            alt={`Trace preview ${idx + 1}`}
                            className="h-[92px] w-auto object-contain"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-[12px] text-ag-muted">
                {t(locale, 'traceDetailEmpty')}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Inline Fullscreen Lightbox for Tool Images in Trace Inspector */}
      {lightboxPath && (
        <div
          onClick={() => setLightboxPath(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-8 cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setLightboxPath(null)}
            className="absolute top-12 right-6 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={window.aritsia.toFileUrl(lightboxPath)}
            alt="Trace Image Preview"
            className="max-w-full max-h-full object-contain rounded-xl bg-checkerboard shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  )
}
