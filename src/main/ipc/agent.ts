import { modelTrace } from '../../core/network-trace'
import { ipcMain } from 'electron'
import type { TimelineItem } from '@shared/types'
import { resolveUserAsk } from '../../core/pure-engine'
import { runContextCompaction } from '../../core/compaction'
import { getModelContextLimit } from '@shared/models'
import { resolveEffectiveTextConfig } from '../openai-service'
import type { IpcServices } from './services'

export function registerAgentHandlers(
  { storage, subAgentManager, audit }: Pick<IpcServices, 'storage' | 'subAgentManager' | 'audit'>
): void {
  ipcMain.handle(
    'agent:answerAsk',
    (_ev, payload: { askId: string; answer: string; skipped: boolean }) => {
      return resolveUserAsk(payload.askId, payload.answer, payload.skipped)
    }
  )

  ipcMain.handle(
    'agent:stopSubAgent',
    (_ev, payload: { sessionId: string; targetAgentId: string; reason?: string }) => {
      return subAgentManager.stopSubAgent(
        payload.sessionId,
        payload.targetAgentId,
        'user',
        payload.reason
      )
    }
  )

  ipcMain.handle(
    'agent:compactContext',
    async (
      _ev,
      payload: {
        sessionId: string
        agentId?: string
        providerId?: string
        model: string
        items: TimelineItem[]
      }
    ) => {
      const settings = storage.getSettings()
      const endpoint = resolveEffectiveTextConfig(settings, payload.providerId)
      const traceAgentId = payload.agentId || payload.sessionId
      const startAt = Date.now()
      const outcome = await runContextCompaction({
        endpoint,
        trace: modelTrace({ ...payload, audit, settings }, 'text', payload.model, endpoint.apiKey),
        model: payload.model,
        items: payload.items,
        contextLimit: getModelContextLimit(payload.model, settings.modelProfiles),
        strategy: settings.compactionStrategy
      })
      const endAt = Date.now()
      if (outcome) {
        subAgentManager.appendTraceEvent(payload.sessionId, {
          id: `tr_cmp_${endAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: traceAgentId,
          phase: 'compacting',
          startAt,
          endAt: Math.max(startAt + 50, endAt),
          label: `Compact (${outcome.compactedCount} msgs)`,
          detail: outcome.summary.slice(0, 300)
        })
        subAgentManager.appendTraceEvent(payload.sessionId, {
          id: `tr_cmp_pt_${endAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'point',
          agentId: traceAgentId,
          pointType: 'context_inject',
          timestamp: endAt,
          label: `Compacted checkpoint (~${outcome.estimatedSavedTokens} tok saved)`
        })
      }
      return outcome
    }
  )
}
