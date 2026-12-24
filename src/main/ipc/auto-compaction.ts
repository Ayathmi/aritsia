import { modelTrace } from '../../core/network-trace'
import type { NetworkRecorder } from '@shared/request-audit'
import type { AppSettings, TextStreamEvent, TimelineItem, TraceEvent } from '@shared/types'
import { getModelContextLimit } from '@shared/models'
import { compactionDecision, type PromptOptions } from '../../core/context-tokens'
import { getActiveContextSlice } from '../../core/pure-engine'
import { runContextCompaction } from '../../core/compaction'
import { insertCompactionCheckpoint } from '@shared/timelineQueue'
import { resolveEffectiveTextConfig } from '../openai-service'
import type { AritsiaBridge } from '@shared/bridge-types'

export async function compactTextHistory(
  payload: Parameters<AritsiaBridge['openai']['sendText']>[0],
  settings: AppSettings,
  signal: AbortSignal,
  activeAgentId: string,
  emit: (event: TextStreamEvent) => void,
  onTrace: (trace: TraceEvent) => void,
  audit?: NetworkRecorder,
  options: PromptOptions & { saveCheckpoint?: (item: TimelineItem) => void } = {}
): Promise<TimelineItem[]> {
  const { history, model } = payload
  const contextLimit = getModelContextLimit(model, settings.modelProfiles)
  const decision = await compactionDecision(history, model, settings, {
    ...options, providerId: payload.providerId, controlMode: payload.controlMode, activeGoal: payload.activeGoal,
    currentUserId: payload.taskRun?.task.userItemId,
    enableAdobeTools: process.platform === 'win32' || process.platform === 'darwin'
  })
  if (decision === 'keep') return getActiveContextSlice(history)

  const cmpStart = Date.now()
  const endpoint = resolveEffectiveTextConfig(settings, payload.providerId)
  const cmpOutcome = await runContextCompaction({
    endpoint,
    trace: modelTrace({ ...payload, audit, settings }, 'text', payload.model, endpoint.apiKey),
    model: payload.model,
    items: history,
    contextLimit,
    force: decision === 'force',
    strategy: settings.compactionStrategy,
    signal
  })
  if (!cmpOutcome) return getActiveContextSlice(history)

  const cmpEnd = Date.now()
  const cmpItemId = `msg_cmp_${cmpEnd}`
  const cmpItem: TimelineItem = {
    id: cmpItemId,
    role: 'system',
    mode: 'text',
    createdAt: cmpEnd,
    content: cmpOutcome.summary,
    compactionSummary: cmpOutcome
  }
  const effectiveHistory = getActiveContextSlice(insertCompactionCheckpoint(history, cmpItem))

  // The subagent manager owns host-initiated follow-ups and already publishes its updated timeline.
  if (options.saveCheckpoint) options.saveCheckpoint(cmpItem)
  else emit({
    requestId: payload.requestId,
    sessionId: payload.sessionId,
    agentId: activeAgentId,
    itemId: payload.itemId,
    type: 'compaction_done',
    compaction: { itemId: cmpItemId, ...cmpOutcome }
  })
  onTrace({
    id: `tr_acmp_${cmpEnd}_${Math.random().toString(36).slice(2, 5)}`,
    kind: 'span',
    agentId: activeAgentId,
    phase: 'compacting',
    startAt: cmpStart,
    endAt: Math.max(cmpStart + 50, cmpEnd),
    label: `Auto-Compact (${cmpOutcome.compactedCount} msgs)`
  })
  onTrace({
    id: `tr_acmp_pt_${cmpEnd}_${Math.random().toString(36).slice(2, 5)}`,
    kind: 'point',
    agentId: activeAgentId,
    pointType: 'context_inject',
    timestamp: cmpEnd,
    label: `Compacted (~${cmpOutcome.estimatedSavedTokens} tok saved)`
  })
  return effectiveHistory
}
