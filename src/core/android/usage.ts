import type { AritsiaBridge } from '@shared/bridge-types'
import type { UsageRecord } from '@shared/types'
import { invokeNative } from '../native-protocol'
import { joinPath } from '../path-utils'
import { buildStatsOverview } from '../pure-engine'
import type { GetEnv } from './environment'

export function createUsageStore(getEnv: GetEnv) {
  let usageCache: UsageRecord[] | null = null

  const loadUsage = async (): Promise<UsageRecord[]> => {
    if (usageCache) return usageCache
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'usage.jsonl')
    })
    const list: UsageRecord[] = []
    if (raw) {
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          list.push(JSON.parse(trimmed) as UsageRecord)
        } catch {
          // ignore
        }
      }
    }
    usageCache = list
    return list
  }

  const recordUsage = async (
    entry: Omit<UsageRecord, 'id' | 'timestamp'> & { timestamp?: number }
  ) => {
    const list = await loadUsage()
    const env = await getEnv()
    const full: UsageRecord = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: entry.timestamp ?? Date.now(),
      ...entry
    }
    list.push(full)
    await invokeNative('fs.appendText', {
      path: joinPath(env.storageRoot, 'usage.jsonl'),
      content: JSON.stringify(full) + '\n'
    })
  }

  const stats: AritsiaBridge['stats'] = {
    getOverview: async (range) => {
      const records = await loadUsage()
      return buildStatsOverview(records, range)
    }
  }

  return { stats, recordUsage }
}

export type RecordUsage = ReturnType<typeof createUsageStore>['recordUsage']
