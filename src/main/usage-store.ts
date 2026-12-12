import fs from 'fs'
import path from 'path'
import type { StatsOverview, StatsRange, UsageRecord } from '@shared/types'
import { buildStatsOverview } from '../core/pure-engine'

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
