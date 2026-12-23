import type { AritsiaBridge } from '@shared/bridge-types'
import type { GenerationRecord } from '@shared/types'
import { invokeNative } from '../native-protocol'
import { joinPath } from '../path-utils'
import type { GetEnv } from './environment'

export function createHistory(getEnv: GetEnv): NonNullable<AritsiaBridge['history']> {
  let historyCache: GenerationRecord[] | null = null

  const loadHistory = async (): Promise<GenerationRecord[]> => {
    if (historyCache) return structuredClone(historyCache)
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'generation-history.json')
    })
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          historyCache = parsed
          return structuredClone(parsed)
        }
      } catch {
        // ignore
      }
    }
    historyCache = []
    return []
  }

  const saveHistory = async (list: GenerationRecord[]): Promise<void> => {
    historyCache = list.slice(0, 1000)
    const env = await getEnv()
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'generation-history.json'),
      content: JSON.stringify(historyCache, null, 2)
    })
  }

  return {
    list: async (filter) => {
      let rows = await loadHistory()
      if (filter?.workspaceId) rows = rows.filter((r) => r.workspaceId === filter.workspaceId)
      if (filter?.sessionId) rows = rows.filter((r) => r.sessionId === filter.sessionId)
      if (filter?.tag) {
        const tg = filter.tag.toLowerCase()
        rows = rows.filter((r) => r.tags.some((t) => t.toLowerCase() === tg))
      }
      if (filter?.query) {
        const q = filter.query.toLowerCase()
        rows = rows.filter(
          (r) =>
            r.prompt.toLowerCase().includes(q) ||
            r.model.toLowerCase().includes(q) ||
            r.tags.some((t) => t.toLowerCase().includes(q))
        )
      }
      return rows.slice(0, filter?.limit ?? 200)
    },
    add: async (rec) => {
      const rows = await loadHistory()
      const item: GenerationRecord = {
        id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        sessionId: rec.sessionId,
        workspaceId: rec.workspaceId,
        providerId: rec.providerId,
        model: rec.model,
        prompt: rec.prompt,
        negativePrompt: rec.negativePrompt,
        size: rec.size,
        quality: rec.quality,
        background: rec.background,
        geminiLayerMode: rec.geminiLayerMode,
        seed: rec.seed,
        requestId: rec.requestId,
        maskPath: rec.maskPath,
        parentImagePath: rec.parentImagePath,
        referenceImageHashes: rec.referenceImageHashes || [],
        outputPaths: rec.outputPaths || [],
        tags: rec.tags || []
      }
      await saveHistory([item, ...rows])
      return item
    },
    updateTags: async (id, tags) => {
      const rows = await loadHistory()
      const idx = rows.findIndex((r) => r.id === id)
      if (idx < 0) return null
      rows[idx] = { ...rows[idx], tags: Array.from(new Set(tags.filter(Boolean))) }
      await saveHistory(rows)
      return rows[idx]
    },
    delete: async (id) => {
      const rows = await loadHistory()
      await saveHistory(rows.filter((r) => r.id !== id))
      return true
    },
    archiveBatch: async () => ({ targetRoot: '', archived: [] })
  }
}
