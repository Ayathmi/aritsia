import type { TraceEvent } from './types'

export interface ActiveTimelineSegment {
  realStart: number
  realEnd: number
  virtualStart: number
  virtualEnd: number
}

export interface TraceTimeProjection {
  minTime: number
  maxTime: number
  totalVirtualMs: number
  totalOmittedMs: number
  segments: ActiveTimelineSegment[]
}

export interface TraceProjectionOptions {
  /** Gaps longer than this with zero thinking/output/tool/event activity are directly omitted */
  idleThresholdMs?: number
  fallbackStart?: number
  fallbackEnd?: number
}

/**
 * Builds a monotonic piecewise-linear time projection that directly omits inactive stretches
 * (periods with no output, no thinking, and no tool/command calls) without inserting cut markers.
 */
export function buildTraceTimeProjection(
  events: TraceEvent[],
  options: TraceProjectionOptions = {}
): TraceTimeProjection {
  const idleThresholdMs = options.idleThresholdMs ?? 800

  const intervals: Array<{ start: number; end: number }> = []
  let minT = Number.POSITIVE_INFINITY
  let maxT = Number.NEGATIVE_INFINITY

  for (const ev of events) {
    if (ev.kind === 'span') {
      const s = ev.startAt
      const e = Math.max(ev.endAt, ev.startAt + 40)
      intervals.push({ start: s, end: e })
      minT = Math.min(minT, s)
      maxT = Math.max(maxT, e)
    } else {
      const ts = ev.timestamp
      intervals.push({ start: ts - 180, end: ts + 180 })
      minT = Math.min(minT, ts)
      maxT = Math.max(maxT, ts)
    }
  }

  if (!Number.isFinite(minT) || !Number.isFinite(maxT)) {
    const fbStart = options.fallbackStart ?? Date.now()
    const fbEnd = Math.max(options.fallbackEnd ?? fbStart + 4000, fbStart + 2000)
    return {
      minTime: fbStart,
      maxTime: fbEnd,
      totalVirtualMs: fbEnd - fbStart,
      totalOmittedMs: 0,
      segments: [
        {
          realStart: fbStart,
          realEnd: fbEnd,
          virtualStart: 0,
          virtualEnd: fbEnd - fbStart
        }
      ]
    }
  }

  const normalized = intervals
    .map((iv) => ({
      start: Math.max(minT, iv.start),
      end: Math.max(Math.max(minT, iv.start) + 40, iv.end)
    }))
    .sort((a, b) => a.start - b.start)

  maxT = Math.max(maxT, normalized[normalized.length - 1]?.end ?? minT + 1000)

  // Merge active intervals separated by <= idleThresholdMs; directly omit longer inactive periods
  const merged: Array<{ start: number; end: number }> = [normalized[0]]
  for (let i = 1; i < normalized.length; i++) {
    const cur = normalized[i]
    const prev = merged[merged.length - 1]
    if (cur.start <= prev.end + idleThresholdMs) {
      prev.end = Math.max(prev.end, cur.end)
    } else {
      merged.push({ ...cur })
    }
  }

  const segments: ActiveTimelineSegment[] = []
  let virtualCursor = 0
  let totalOmittedMs = 0

  for (let i = 0; i < merged.length; i++) {
    const m = merged[i]
    if (i > 0) {
      const prev = merged[i - 1]
      totalOmittedMs += Math.max(0, m.start - prev.end)
    }
    const segDur = Math.max(80, m.end - m.start)
    segments.push({
      realStart: m.start,
      realEnd: m.end,
      virtualStart: virtualCursor,
      virtualEnd: virtualCursor + segDur
    })
    virtualCursor += segDur
  }

  return {
    minTime: minT,
    maxTime: maxT,
    totalVirtualMs: Math.max(1200, virtualCursor),
    totalOmittedMs,
    segments
  }
}

/**
 * Projects any real wall-clock timestamp monotonically onto the active-only timeline.
 */
export function mapTimestampToVirtual(ts: number, proj: TraceTimeProjection): number {
  const { segments } = proj
  if (segments.length === 0) return 0
  if (ts <= segments[0].realStart) return segments[0].virtualStart

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (ts <= seg.realEnd) {
      const span = Math.max(1, seg.realEnd - seg.realStart)
      const ratio = Math.max(0, Math.min(1, (ts - seg.realStart) / span))
      return seg.virtualStart + ratio * (seg.virtualEnd - seg.virtualStart)
    }
    const nextSeg = segments[i + 1]
    if (nextSeg && ts < nextSeg.realStart) {
      // Timestamps inside omitted idle intervals snap cleanly to the active boundary
      return seg.virtualEnd
    }
  }

  return segments[segments.length - 1].virtualEnd
}
