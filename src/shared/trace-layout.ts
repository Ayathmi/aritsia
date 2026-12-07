import type { TraceEvent } from './types'

export interface ActiveTimelineSegment {
  realStart: number
  realEnd: number
  virtualStart: number
  virtualEnd: number
}

export interface CollapsedIdleGap {
  realStart: number
  realEnd: number
  skippedMs: number
  virtualStart: number
  virtualEnd: number
}

export interface TraceTimeProjection {
  minTime: number
  maxTime: number
  totalVirtualMs: number
  totalSkippedMs: number
  segments: ActiveTimelineSegment[]
  collapsedGaps: CollapsedIdleGap[]
}

export interface TraceProjectionOptions {
  compressIdleGaps: boolean
  /** Gaps longer than this with zero input/output/command activity are collapsed */
  idleThresholdMs?: number
  /** Visual virtual duration allocated to each collapsed gap cut marker */
  gapVisualMs?: number
  fallbackStart?: number
  fallbackEnd?: number
}

/**
 * Builds a monotonic piecewise-linear time projection for the Trajectory Trace canvas.
 * When `compressIdleGaps` is true (default), stretches with no user input, no model output,
 * no thinking, and no tool/command execution are excised into compact cut markers.
 */
export function buildTraceTimeProjection(
  events: TraceEvent[],
  options: TraceProjectionOptions
): TraceTimeProjection {
  const idleThresholdMs = options.idleThresholdMs ?? 1500
  const gapVisualMs = options.gapVisualMs ?? 1200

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
      totalSkippedMs: 0,
      segments: [
        {
          realStart: fbStart,
          realEnd: fbEnd,
          virtualStart: 0,
          virtualEnd: fbEnd - fbStart
        }
      ],
      collapsedGaps: []
    }
  }

  // Clamp interval starts so point padding doesn't pull before minT
  const normalized = intervals
    .map((iv) => ({
      start: Math.max(minT, iv.start),
      end: Math.max(Math.max(minT, iv.start) + 40, iv.end)
    }))
    .sort((a, b) => a.start - b.start)

  maxT = Math.max(maxT, normalized[normalized.length - 1]?.end ?? minT + 1000)

  if (!options.compressIdleGaps || normalized.length === 0) {
    const span = Math.max(1500, maxT - minT)
    return {
      minTime: minT,
      maxTime: minT + span,
      totalVirtualMs: span,
      totalSkippedMs: 0,
      segments: [
        {
          realStart: minT,
          realEnd: minT + span,
          virtualStart: 0,
          virtualEnd: span
        }
      ],
      collapsedGaps: []
    }
  }

  // Merge active intervals separated by <= idleThresholdMs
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
  const collapsedGaps: CollapsedIdleGap[] = []
  let virtualCursor = 0
  let totalSkippedMs = 0

  for (let i = 0; i < merged.length; i++) {
    const m = merged[i]
    if (i > 0) {
      const prev = merged[i - 1]
      const skippedMs = m.start - prev.end
      totalSkippedMs += skippedMs
      collapsedGaps.push({
        realStart: prev.end,
        realEnd: m.start,
        skippedMs,
        virtualStart: virtualCursor,
        virtualEnd: virtualCursor + gapVisualMs
      })
      virtualCursor += gapVisualMs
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
    totalVirtualMs: Math.max(1500, virtualCursor),
    totalSkippedMs,
    segments,
    collapsedGaps
  }
}

/**
 * Projects any real wall-clock timestamp monotonically into virtual compressed milliseconds.
 */
export function mapTimestampToVirtual(ts: number, proj: TraceTimeProjection): number {
  const { segments, collapsedGaps } = proj
  if (segments.length === 0) return 0
  if (ts <= segments[0].realStart) return segments[0].virtualStart

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (ts <= seg.realEnd) {
      const span = Math.max(1, seg.realEnd - seg.realStart)
      const ratio = Math.max(0, Math.min(1, (ts - seg.realStart) / span))
      return seg.virtualStart + ratio * (seg.virtualEnd - seg.virtualStart)
    }
    const gap = collapsedGaps[i]
    if (gap && ts < gap.realEnd) {
      const gapSpan = Math.max(1, gap.realEnd - gap.realStart)
      const ratio = Math.max(0, Math.min(1, (ts - gap.realStart) / gapSpan))
      return gap.virtualStart + ratio * (gap.virtualEnd - gap.virtualStart)
    }
  }

  return segments[segments.length - 1].virtualEnd
}
