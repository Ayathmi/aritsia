import React, { useMemo, useState } from 'react'
import {
  ArrowLeft,
  Activity,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ExternalLink,
  Clock
} from 'lucide-react'
import type {
  Session,
  SubAgentSession,
  TraceEdgeKind,
  TraceEvent,
  TracePointKind,
  TraceSpanPhase
} from '@shared/types'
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
}

const LANE_HEIGHT = 76
const RULER_HEIGHT = 36
const PAD_X = 56

const SPAN_COLORS: Record<TraceSpanPhase, { fill: string; stroke: string; labelKey: string }> = {
  thinking: { fill: '#a78bfa', stroke: '#c4b5fd', labelKey: 'traceLegendThinking' },
  tool: { fill: '#f59e0b', stroke: '#fcd34d', labelKey: 'traceLegendTool' },
  output: { fill: '#60a5fa', stroke: '#93c5fd', labelKey: 'traceLegendOutput' },
  compacting: { fill: '#34d399', stroke: '#6ee7b7', labelKey: 'traceLegendCompact' }
}

const POINT_COLORS: Record<TracePointKind, { fill: string; ring: string }> = {
  user_input: { fill: '#22d3ee', ring: '#67e8f9' },
  context_inject: { fill: '#f472b6', ring: '#f9a8d4' },
  ask_prompt: { fill: '#fbbf24', ring: '#fde68a' },
  ask_reply: { fill: '#f472b6', ring: '#fbcfe8' },
  agent_start: { fill: '#4ade80', ring: '#86efac' },
  agent_stop: { fill: '#f87171', ring: '#fca5a5' },
  error: { fill: '#ef4444', ring: '#fca5a5' }
}

const EDGE_COLORS: Record<TraceEdgeKind, { stroke: string; dash?: string }> = {
  spawn: { stroke: '#38bdf8' },
  message: { stroke: '#c084fc' },
  result_return: { stroke: '#34d399', dash: '5 3' },
  stop_notify: { stroke: '#fb7185' }
}

function formatOffset(ms: number): string {
  const sec = Math.max(0, ms) / 1000
  if (sec < 60) return `+${sec.toFixed(sec < 10 ? 1 : 0)}s`
  const m = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `+${m}m ${rem}s`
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
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export const TraceViewer: React.FC<TraceViewerProps> = ({ session }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const closeTraceView = useAppStore((s) => s.closeTraceView)
  const setActiveSubAgent = useAppStore((s) => s.setActiveSubAgent)

  const [zoom, setZoom] = useState(1)
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null)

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
        updatedAt: session.updatedAt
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
          updatedAt: child.updatedAt
        })
        visit(child.id, depth + 1)
      }
    }
    visit(session.id, 1)

    // Ensure any trace event referencing an unknown/orphan agentId still gets a lane
    for (const ev of events) {
      const ids =
        ev.kind === 'edge' ? [ev.fromAgentId, ev.toAgentId] : [ev.agentId]
      for (const aid of ids) {
        if (aid && !knownIds.has(aid)) {
          knownIds.add(aid)
          ordered.push({
            id: aid,
            title: aid,
            depth: 1,
            isRoot: false,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt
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

  // Compute global timeline bounds across all trace events
  const { minTime, maxTime, spanEvents, pointEvents, edgeEvents } = useMemo(() => {
    const spans: Array<Extract<TraceEvent, { kind: 'span' }>> = []
    const points: Array<Extract<TraceEvent, { kind: 'point' }>> = []
    const edges: Array<Extract<TraceEvent, { kind: 'edge' }>> = []

    let minT = Number.POSITIVE_INFINITY
    let maxT = Number.NEGATIVE_INFINITY

    for (const ev of events) {
      if (ev.kind === 'span') {
        spans.push(ev)
        minT = Math.min(minT, ev.startAt)
        maxT = Math.max(maxT, ev.endAt)
      } else if (ev.kind === 'point') {
        points.push(ev)
        minT = Math.min(minT, ev.timestamp)
        maxT = Math.max(maxT, ev.timestamp)
      } else if (ev.kind === 'edge') {
        edges.push(ev)
        minT = Math.min(minT, ev.timestamp)
        maxT = Math.max(maxT, ev.timestamp)
      }
    }

    if (!Number.isFinite(minT) || !Number.isFinite(maxT)) {
      minT = session.createdAt
      maxT = Math.max(session.updatedAt, session.createdAt + 4000)
    } else if (maxT - minT < 2000) {
      maxT = minT + 2000
    }

    // Add 5% tail breathing room for easing Bézier curves
    const padTail = Math.max(400, Math.round((maxT - minT) * 0.06))
    return {
      minTime: minT,
      maxTime: maxT + padTail,
      spanEvents: spans,
      pointEvents: points,
      edgeEvents: edges
    }
  }, [events, session.createdAt, session.updatedAt])

  const totalDurationMs = Math.max(1000, maxTime - minTime)
  const baseCanvasWidth = Math.max(920, Math.min(3600, (totalDurationMs / 1000) * 44))
  const svgWidth = Math.round(baseCanvasWidth * zoom)
  const usableWidth = Math.max(240, svgWidth - PAD_X * 2)
  const svgHeight = RULER_HEIGHT + Math.max(1, lanes.length) * LANE_HEIGHT + 24

  const timeToX = (ts: number): number => {
    const ratio = (ts - minTime) / totalDurationMs
    return PAD_X + Math.max(0, Math.min(1, ratio)) * usableWidth
  }

  const laneY = (index: number): number => RULER_HEIGHT + index * LANE_HEIGHT + LANE_HEIGHT / 2

  // Compute each lane's active line start/end X
  const laneBounds = useMemo(() => {
    const bounds = new Map<string, { startTs: number; endTs: number }>()
    for (const lane of lanes) {
      if (lane.isRoot) {
        bounds.set(lane.id, { startTs: minTime, endTs: maxTime })
      } else {
        bounds.set(lane.id, {
          startTs: Math.max(minTime, lane.createdAt),
          endTs: Math.max(lane.createdAt + 500, lane.updatedAt)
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
  }, [lanes, events, minTime, maxTime])

  // Time ruler ticks
  const rulerTicks = useMemo(() => {
    const targetTicks = Math.max(5, Math.min(20, Math.floor(usableWidth / 120)))
    const rawStep = totalDurationMs / targetTicks
    const niceSteps = [250, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000]
    const step = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep / 60000) * 60000
    const ticks: Array<{ offsetMs: number; x: number; label: string }> = []
    for (let tMs = 0; tMs <= totalDurationMs; tMs += step) {
      ticks.push({
        offsetMs: tMs,
        x: timeToX(minTime + tMs),
        label: formatOffset(tMs)
      })
    }
    return ticks
  }, [usableWidth, totalDurationMs, minTime])

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) || null,
    [events, selectedEventId]
  )

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-ag-sidebar p-2 pt-0.5 select-none">
      {/* Outer Concentric Rounded Frame */}
      <div className="flex-1 flex flex-col min-h-0 rounded-[16px] bg-ag-bg border border-white/[0.08] overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
        {/* Fullscreen Top Bar */}
        <header className="px-5 py-3 border-b border-white/[0.07] bg-[#111216]/90 flex items-center justify-between gap-4 shrink-0 flex-wrap">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={closeTraceView}
              className="h-8 px-3 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[12.5px] text-white flex items-center gap-1.5 transition shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t(locale, 'settingsBack')}</span>
            </button>

            <div className="flex items-center gap-2 min-w-0">
              <Activity className="w-4 h-4 text-sky-400 shrink-0" />
              <h1 className="text-[14.5px] font-semibold text-white shrink-0">
                {t(locale, 'traceTitle')}
              </h1>
              <span className="text-[12px] text-ag-muted truncate max-w-[320px]">
                · {session.title}
              </span>
            </div>
          </div>

          {/* Zoom Controls */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11.5px] text-ag-muted">{t(locale, 'traceZoomLabel')}</span>
            <div className="flex items-center gap-1 p-1 rounded-xl bg-[#16171d] border border-white/[0.08]">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                className="p-1 rounded-lg text-ag-secondary hover:text-white hover:bg-white/[0.08] transition"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="w-12 text-center text-[11.5px] tabular-nums text-white">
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
              <button
                type="button"
                onClick={() => setZoom(1)}
                className="p-1 rounded-lg text-ag-secondary hover:text-white hover:bg-white/[0.08] transition"
                title="Reset Zoom"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        {/* Legend Strip */}
        <div className="px-5 py-2 border-b border-white/[0.06] bg-[#0e0f13] flex items-center gap-4 flex-wrap text-[11.5px] text-ag-secondary shrink-0">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#22d3ee]" />
            <span>{t(locale, 'traceLegendUser')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#f472b6]" />
            <span>{t(locale, 'traceLegendComm')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-full bg-[#a78bfa]" />
            <span>{t(locale, 'traceLegendThinking')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-full bg-[#f59e0b]" />
            <span>{t(locale, 'traceLegendTool')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-full bg-[#60a5fa]" />
            <span>{t(locale, 'traceLegendOutput')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-2 rounded-full bg-[#34d399]" />
            <span>{t(locale, 'traceLegendCompact')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="24" height="12" viewBox="0 0 24 12" className="shrink-0">
              <path
                d="M 2 2 C 11 2, 13 10, 22 10"
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
            <span>{t(locale, 'traceLegendEdge')}</span>
          </span>
        </div>

        {/* Main Horizontal Trajectory Viewport */}
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-3 overflow-hidden">
          {events.length === 0 ? (
            <div className="flex-1 rounded-2xl bg-[#111216] border border-white/[0.07] flex flex-col items-center justify-center gap-3 text-ag-muted p-8">
              <Activity className="w-9 h-9 text-white/20" />
              <div className="text-[13px]">{t(locale, 'traceEmpty')}</div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 rounded-2xl bg-[#101116] border border-white/[0.08] overflow-auto flex">
              {/* Left Sticky Agent Lane Column */}
              <div
                className="w-[236px] shrink-0 sticky left-0 z-20 bg-[#121319]/95 backdrop-blur-md border-r border-white/[0.08]"
                style={{ minHeight: `${svgHeight}px` }}
              >
                {/* Ruler Corner Cell */}
                <div
                  style={{ height: `${RULER_HEIGHT}px` }}
                  className="px-3.5 flex items-center text-[11px] font-medium text-ag-muted border-b border-white/[0.06]"
                >
                  <span>Agent ({lanes.length})</span>
                </div>

                {/* Agent Lane Labels */}
                {lanes.map((lane) => (
                  <div
                    key={lane.id}
                    style={{ height: `${LANE_HEIGHT}px`, paddingLeft: `${12 + lane.depth * 12}px` }}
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
                            className={`px-1.5 py-0.2 rounded text-[9.5px] ${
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
                      className="opacity-0 group-hover:opacity-100 p-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-ag-secondary hover:text-white transition shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Right Scrollable Horizontal SVG Timeline */}
              <div className="flex-1 min-w-0">
                <svg
                  width={svgWidth}
                  height={svgHeight}
                  className="block"
                  onClick={() => setSelectedEventId(null)}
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
                  <rect
                    x={0}
                    y={0}
                    width={svgWidth}
                    height={RULER_HEIGHT}
                    fill="#121319"
                  />
                  <line
                    x1={0}
                    y1={RULER_HEIGHT}
                    x2={svgWidth}
                    y2={RULER_HEIGHT}
                    stroke="rgba(255,255,255,0.07)"
                    strokeWidth={1}
                  />

                  {/* Vertical Grid Lines & Ruler Labels */}
                  {rulerTicks.map((tick, idx) => (
                    <g key={idx}>
                      <line
                        x1={tick.x}
                        y1={RULER_HEIGHT}
                        x2={tick.x}
                        y2={svgHeight}
                        stroke="rgba(255,255,255,0.04)"
                        strokeDasharray="3 4"
                      />
                      <line
                        x1={tick.x}
                        y1={RULER_HEIGHT - 6}
                        x2={tick.x}
                        y2={RULER_HEIGHT}
                        stroke="rgba(255,255,255,0.22)"
                      />
                      <text
                        x={tick.x + 4}
                        y={22}
                        fill="#71717a"
                        fontSize={10.5}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {tick.label}
                      </text>
                    </g>
                  ))}

                  {/* Lane Row Separators + Straight Horizontal Agent Process Baselines */}
                  {lanes.map((lane, idx) => {
                    const y = laneY(idx)
                    const rowBottom = RULER_HEIGHT + (idx + 1) * LANE_HEIGHT
                    const b = laneBounds.get(lane.id)
                    const xStart = b ? timeToX(b.startTs) : PAD_X
                    const xEnd = b ? Math.max(xStart + 24, timeToX(b.endTs)) : svgWidth - PAD_X

                    return (
                      <g key={lane.id}>
                        <line
                          x1={0}
                          y1={rowBottom}
                          x2={svgWidth}
                          y2={rowBottom}
                          stroke="rgba(255,255,255,0.035)"
                        />
                        {/* Subtle full-width track guide */}
                        <line
                          x1={PAD_X}
                          y1={y}
                          x2={svgWidth - PAD_X}
                          y2={y}
                          stroke="rgba(255,255,255,0.05)"
                          strokeWidth={1}
                        />
                        {/* Active Straight Horizontal Process Line for this Agent */}
                        <line
                          x1={xStart}
                          y1={y}
                          x2={xEnd}
                          y2={y}
                          stroke={lane.isRoot ? 'rgba(255,255,255,0.34)' : 'rgba(148,163,184,0.38)'}
                          strokeWidth={2.5}
                          strokeLinecap="round"
                        />
                      </g>
                    )
                  })}

                  {/* Easing Cubic Bézier Curves Connecting Agents (spawn / message / result_return / stop_notify) */}
                  {edgeEvents.map((ev) => {
                    const fromIdx = laneIndexMap.get(ev.fromAgentId)
                    const toIdx = laneIndexMap.get(ev.toAgentId)
                    if (fromIdx === undefined || toIdx === undefined) return null

                    const y1 = laneY(fromIdx)
                    const y2 = laneY(toIdx)
                    const x1 = timeToX(ev.timestamp)
                    const laneDelta = Math.abs(y2 - y1)
                    // Smooth horizontal lead for readable easing S-curve
                    const lead = Math.max(28, Math.min(72, laneDelta * 0.45))
                    const x2 = Math.min(svgWidth - 18, x1 + lead)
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
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectedEventId(ev.id)
                        }}
                        onMouseEnter={() => setHoveredEventId(ev.id)}
                        onMouseLeave={() => setHoveredEventId(null)}
                      >
                        {/* Invisible wide hit-target for easy clicking */}
                        <path d={pathD} fill="none" stroke="transparent" strokeWidth={14} />
                        {/* Visible easing cubic Bézier curve */}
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
                          stroke="#0b0c10"
                          strokeWidth={1.5}
                        />
                      </g>
                    )
                  })}

                  {/* Colored Horizontal Phase Spans (Thinking / Tool / Output / Compacting) */}
                  {spanEvents.map((ev) => {
                    const idx = laneIndexMap.get(ev.agentId)
                    if (idx === undefined) return null
                    const y = laneY(idx)
                    const x1 = timeToX(ev.startAt)
                    const x2 = timeToX(ev.endAt)
                    const width = Math.max(8, x2 - x1)
                    const cfg = SPAN_COLORS[ev.phase] || SPAN_COLORS.output
                    const active = selectedEventId === ev.id || hoveredEventId === ev.id
                    const barHeight = active ? 18 : 14

                    return (
                      <g
                        key={ev.id}
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectedEventId(ev.id)
                        }}
                        onMouseEnter={() => setHoveredEventId(ev.id)}
                        onMouseLeave={() => setHoveredEventId(null)}
                      >
                        <rect
                          x={x1}
                          y={y - barHeight / 2}
                          width={width}
                          height={barHeight}
                          rx={barHeight / 2}
                          fill={cfg.fill}
                          fillOpacity={active ? 0.95 : 0.78}
                          stroke={active ? '#ffffff' : cfg.stroke}
                          strokeWidth={active ? 1.6 : 0.8}
                        />
                        {width >= 48 && (
                          <text
                            x={x1 + 8}
                            y={y + 3.5}
                            fill="#09090b"
                            fontSize={10}
                            fontWeight={600}
                            className="pointer-events-none"
                          >
                            {ev.label.length > Math.floor((width - 14) / 7)
                              ? `${ev.label.slice(0, Math.max(2, Math.floor((width - 18) / 7)))}…`
                              : ev.label}
                          </text>
                        )}
                      </g>
                    )
                  })}

                  {/* Colored Time-Point Dots (User Input, Context Inject, Ask, Start/Stop/Error) */}
                  {pointEvents.map((ev) => {
                    const idx = laneIndexMap.get(ev.agentId)
                    if (idx === undefined) return null
                    const y = laneY(idx)
                    const x = timeToX(ev.timestamp)
                    const cfg = POINT_COLORS[ev.pointType] || POINT_COLORS.context_inject
                    const active = selectedEventId === ev.id || hoveredEventId === ev.id

                    return (
                      <g
                        key={ev.id}
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectedEventId(ev.id)
                        }}
                        onMouseEnter={() => setHoveredEventId(ev.id)}
                        onMouseLeave={() => setHoveredEventId(null)}
                      >
                        {active && (
                          <circle
                            cx={x}
                            cy={y}
                            r={11}
                            fill={cfg.fill}
                            fillOpacity={0.22}
                          />
                        )}
                        <circle
                          cx={x}
                          cy={y}
                          r={active ? 6.5 : 5.2}
                          fill={cfg.fill}
                          stroke={active ? '#ffffff' : '#0b0c10'}
                          strokeWidth={2}
                        />
                      </g>
                    )
                  })}
                </svg>
              </div>
            </div>
          )}

          {/* Concentric Bottom Detail Inspector Panel */}
          <div className="h-[148px] shrink-0 rounded-2xl bg-[#111217] border border-white/[0.08] p-3.5 flex flex-col min-h-0">
            {selectedEvent ? (
              <>
                <div className="flex items-center justify-between gap-3 pb-2 border-b border-white/[0.06] shrink-0 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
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
                    <span className="text-[11.5px] text-ag-muted truncate">
                      {selectedEvent.kind === 'edge'
                        ? `${laneById.get(selectedEvent.fromAgentId)?.title || selectedEvent.fromAgentId} → ${laneById.get(selectedEvent.toAgentId)?.title || selectedEvent.toAgentId}`
                        : laneById.get(selectedEvent.agentId)?.title || selectedEvent.agentId}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 text-[11.5px] text-ag-secondary tabular-nums shrink-0">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 text-ag-muted" />
                      {selectedEvent.kind === 'span'
                        ? `${formatClock(selectedEvent.startAt)} (${formatOffset(selectedEvent.startAt - minTime)})`
                        : `${formatClock(selectedEvent.timestamp)} (${formatOffset(selectedEvent.timestamp - minTime)})`}
                    </span>
                    {selectedEvent.kind === 'span' && (
                      <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-white">
                        {formatDuration(selectedEvent.endAt - selectedEvent.startAt)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-auto pt-2 text-[12px] text-ag-secondary font-mono whitespace-pre-wrap break-all select-text">
                  {selectedEvent.detail || selectedEvent.label}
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
    </div>
  )
}
