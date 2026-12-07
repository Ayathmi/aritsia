import fs from 'fs'
import path from 'path'
import type { StatsBucketPoint, StatsOverview, StatsRange, UsageRecord } from '@shared/types'

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`
}

export function buildStatsOverview(
  records: UsageRecord[],
  range: StatsRange,
  nowMs: number = Date.now()
): StatsOverview {
  let cumulativeTokens = 0
  let cumulativeInputTokens = 0
  let cumulativeOutputTokens = 0
  let cumulativeReasoningTokens = 0
  let totalOutputForSpeed = 0
  let totalOutputSec = 0
  let latestOutputSpeed = 0
  let latestTextTs = 0

  let imageRequests = 0
  let imageSuccesses = 0
  let totalImagesObtained = 0

  for (const r of records) {
    if (r.kind === 'text') {
      cumulativeInputTokens += r.inputTokens || 0
      cumulativeOutputTokens += r.outputTokens || 0
      cumulativeReasoningTokens += r.reasoningTokens || 0
      cumulativeTokens += r.totalTokens || (r.inputTokens || 0) + (r.outputTokens || 0)

      // Item #10: Average output rate strictly = total output / active output time
      const outTok = r.outputTokens || 0
      if (outTok > 0) {
        if (typeof r.activeOutputDurationMs === 'number' && r.activeOutputDurationMs > 0) {
          totalOutputForSpeed += outTok
          totalOutputSec += r.activeOutputDurationMs / 1000
          if (r.timestamp >= latestTextTs) {
            latestTextTs = r.timestamp
            latestOutputSpeed =
              typeof r.tokensPerSecond === 'number' && r.tokensPerSecond > 0
                ? r.tokensPerSecond
                : outTok / Math.max(0.05, r.activeOutputDurationMs / 1000)
          }
        } else if (typeof r.tokensPerSecond === 'number' && r.tokensPerSecond > 0) {
          totalOutputForSpeed += outTok
          totalOutputSec += outTok / r.tokensPerSecond
          if (r.timestamp >= latestTextTs) {
            latestTextTs = r.timestamp
            latestOutputSpeed = r.tokensPerSecond
          }
        }
      }
    } else if (r.kind === 'image') {
      imageRequests += 1
      if (r.success) {
        imageSuccesses += 1
        totalImagesObtained += r.imageCount || 0
      }
    }
  }

  let bucketMs: number
  let bucketCount: number
  if (range === '1h') {
    bucketMs = 60_000 // 1 minute
    bucketCount = 60
  } else if (range === '1d') {
    bucketMs = 3_600_000 // 1 hour
    bucketCount = 24
  } else {
    bucketMs = 86_400_000 // 1 day
    bucketCount = 30
  }

  // Align latest bucket end to current bucket boundary
  const alignedEnd = Math.floor(nowMs / bucketMs) * bucketMs
  const startMs = alignedEnd - (bucketCount - 1) * bucketMs

  const buckets = Array.from({ length: bucketCount }, (_, i) => {
    const ts = startMs + i * bucketMs
    const d = new Date(ts)
    let label: string
    if (range === '1h') {
      label = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    } else if (range === '1d') {
      label = `${pad2(d.getHours())}:00`
    } else {
      label = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
    }
    return {
      timestamp: ts,
      label,
      textTokens: 0,
      outputForSpeed: 0,
      outputSec: 0,
      imageRequests: 0,
      imageSuccesses: 0,
      imagesObtained: 0
    }
  })

  for (const r of records) {
    if (r.timestamp < startMs || r.timestamp >= alignedEnd + bucketMs) continue
    const idx = Math.floor((r.timestamp - startMs) / bucketMs)
    if (idx < 0 || idx >= bucketCount) continue
    const b = buckets[idx]
    if (r.kind === 'text') {
      b.textTokens += r.totalTokens || (r.inputTokens || 0) + (r.outputTokens || 0)
      const outTok = r.outputTokens || 0
      if (outTok > 0) {
        if (typeof r.activeOutputDurationMs === 'number' && r.activeOutputDurationMs > 0) {
          b.outputForSpeed += outTok
          b.outputSec += r.activeOutputDurationMs / 1000
        } else if (typeof r.tokensPerSecond === 'number' && r.tokensPerSecond > 0) {
          b.outputForSpeed += outTok
          b.outputSec += outTok / r.tokensPerSecond
        }
      }
    } else if (r.kind === 'image') {
      b.imageRequests += 1
      if (r.success) {
        b.imageSuccesses += 1
        b.imagesObtained += r.imageCount || 0
      }
    }
  }

  const series: StatsBucketPoint[] = buckets.map((b) => ({
    timestamp: b.timestamp,
    label: b.label,
    textTokens: b.textTokens,
    textOutputSpeed: b.outputSec > 0 ? Number((b.outputForSpeed / b.outputSec).toFixed(1)) : 0,
    imageRequests: b.imageRequests,
    imagesObtained: b.imagesObtained,
    imageSuccessRate:
      b.imageRequests > 0 ? Number(((b.imageSuccesses / b.imageRequests) * 100).toFixed(1)) : 0
  }))

  return {
    range,
    totals: {
      cumulativeTokens,
      cumulativeInputTokens,
      cumulativeOutputTokens,
      cumulativeReasoningTokens,
      avgOutputSpeed:
        totalOutputSec > 0 ? Number((totalOutputForSpeed / totalOutputSec).toFixed(1)) : 0,
      latestOutputSpeed: Number(latestOutputSpeed.toFixed(1)),
      imageRequests,
      totalImagesObtained,
      imageSuccessRate:
        imageRequests > 0 ? Number(((imageSuccesses / imageRequests) * 100).toFixed(1)) : 0
    },
    series
  }
}

export class UsageStore {
  private getFilePath: () => string
  private records: UsageRecord[] = []

  constructor(getFilePath: () => string) {
    this.getFilePath = getFilePath
    this.reload()
  }

  public reload(): void {
    this.records = []
    const file = this.getFilePath()
    if (!fs.existsSync(file)) return
    try {
      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/)
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          this.records.push(JSON.parse(trimmed) as UsageRecord)
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore
    }
  }

  public record(entry: Omit<UsageRecord, 'id' | 'timestamp'> & { timestamp?: number }): UsageRecord {
    const full: UsageRecord = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: entry.timestamp ?? Date.now(),
      ...entry
    }
    this.records.push(full)
    const file = this.getFilePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(full) + '\n', 'utf-8')
    return full
  }

  public getOverview(range: StatsRange): StatsOverview {
    return buildStatsOverview(this.records, range)
  }
}
