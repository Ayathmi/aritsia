import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppSettings, ContextBreakdown, ControlMode, IterationGoal, Session, SubAgentSession, TimelineItem, Workspace } from '@shared/types'
import { allAnswerItems } from '@shared/answer-versions'
import { analyzeConversationContext, analyzeNextContext } from '../../../core/context-tokens'
import { latestCheckpointIndex } from '../../../core/pure-engine'
import { activeContextTokens, contextTotal } from '../../../core/token-usage'
import { useAppStore } from '../../store/useAppStore'

export interface ContextReading {
  model: string
  providerId?: string
  checkpointId?: string
  tokens?: number
  breakdown?: ContextBreakdown
  estimated: boolean
  unavailable?: boolean
}

// A tool loop can bill many calls. Only the last invocation occupies this window.
export function invocationUsage(
  items: TimelineItem[], model: string, running: boolean, activeItemId?: string
): ContextReading | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.role !== 'assistant' || item.mode !== 'text') continue
    // A host-created subagent streams without a renderer-owned task id.
    if (running && (activeItemId ? item.id !== activeItemId : !item.isStreaming)) continue
    const usage = item.usage
    if (!usage?.contextTokens) {
      // A failed or cancelled attempt without a response has no new measurement.
      if (!running && !usage?.totalTokens) continue
      return undefined
    }
    return {
      model: usage.contextModel || item.model || model,
      providerId: usage.contextProviderId,
      checkpointId: usage.contextCheckpointId,
      tokens: activeContextTokens(usage),
      breakdown: usage.replayedContext ?? usage.contextBreakdown,
      estimated: !!usage.replayedContext || (usage.contextEstimated ?? usage.estimated ?? true)
    }
  }
}

export function useContextUsage(
  workspace: Workspace, session: Session, subAgent: SubAgentSession | null, activeItemId?: string, open = false
) {
  const settings = useAppStore(s => s.settings)!
  const owner = subAgent ?? session
  const running = Boolean(activeItemId) || subAgent?.status === 'running'
  const model = subAgent?.selectedTextModel || session.selectedTextModel || settings.defaultTextModel
  const providerId = subAgent?.selectedTextProviderId || session.selectedTextProviderId || settings.defaultTextProviderId
  const reasoningEffort = subAgent?.selectedReasoningEffort ?? session.selectedReasoningEffort ?? settings.reasoningEffort
  const mode = session.controlMode || settings.controlMode || 'read_only'
  const goal = !subAgent && (mode === 'accelerate' || mode === 'unrestricted') ? session.iterationGoal : null
  const latest = invocationUsage(owner.items, model, running, activeItemId)
  const checkpointId = owner.items[latestCheckpointIndex(owner.items)]?.id
  const scope = JSON.stringify([workspace.id, session.id, owner.id, model, providerId, reasoningEffort, mode, checkpointId,
    Object.keys(owner.answerVersions ?? {})])
  const context = useMemo(() => ({ workspace, settings, model, providerId, reasoningEffort, mode, goal, checkpointId, scope }),
    [workspace, settings, model, providerId, reasoningEffort, mode, goal, checkpointId, scope])
  const history = useSampledHistory(owner.items, running, scope)
  const current = useReading(context, history, false)
  const canProject = !running && subAgent?.mode !== 'instant'
  const prompt = useAppStore(s => canProject && open && s.composerMode === 'text' ? s.composerPrompt.trim() : '')
  const attachments = useAppStore(s => canProject && open && s.composerMode === 'text' ? s.composerAttachments : undefined)
  const draft = useMemo(() => {
    if (!open || !canProject) return
    const item: TimelineItem = { role: 'user', mode: 'text', id: 'draft', createdAt: 0, content: prompt, attachments }
    return prompt || attachments?.length ? [...owner.items, item] : owner.items
  }, [open, canProject, owner.items, prompt, attachments])
  const next = useReading(context, draft, true)
  const spent = useMemo(() => open ? sessionUsage(session, subAgent) : undefined,
    [open, session.items, session.answerVersions, session.subAgents, subAgent])
  return { current, latest, projected: canProject ? next : undefined, running, spent }
}

// Fold once per assistant reply. A reply's counters already include every tool
// continuation. Compaction and switching answer versions never undo those calls.
export function sessionUsage(session: Session, subAgent: SubAgentSession | null) {
  const totals = { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimated: false }
  const owners = subAgent ? [subAgent] : [session, ...(session.subAgents ?? [])]
  for (const owner of owners) {
    for (const item of allAnswerItems(owner)) {
      const usage = item.usage
      if (item.role !== 'assistant' || !usage) continue
      totals.inputTokens += usage.inputTokens
      totals.outputTokens += usage.outputTokens
      totals.totalTokens += usage.totalTokens
      totals.estimated ||= !!usage.estimated
    }
  }
  return totals
}

// Follow a long stream at a bounded rate, including when no gap between
// deltas is long enough for a debounce timer. Always measure the final history.
function useSampledHistory(items: TimelineItem[], running: boolean, scope: string) {
  const latest = useRef(items)
  const [sample, setSample] = useState({ items, scope })
  useEffect(() => { latest.current = items }, [items])
  useEffect(() => {
    if (!running) return
    setSample({ items: latest.current, scope })
    const timer = setInterval(() => {
      setSample(previous => previous.items === latest.current ? previous : { items: latest.current, scope })
    }, 1000)
    return () => clearInterval(timer)
  }, [running, scope])
  return running && sample.scope === scope ? sample.items : items
}

interface MeterContext {
  settings: AppSettings
  workspace: Workspace
  model: string
  providerId?: string
  reasoningEffort?: string
  mode: ControlMode
  goal?: IterationGoal | null
  scope: string
  checkpointId?: string
}

function useReading(context: MeterContext, items: TimelineItem[] | undefined, preview: boolean): ContextReading {
  const [result, setResult] = useState<{ scope: string; items: TimelineItem[]; reading: ContextReading }>()
  useEffect(() => {
    if (!items) return
    const { scope, model, settings, workspace, providerId, reasoningEffort, mode, goal, checkpointId } = context
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const platform = window.aritsia.platform
        const servers = platform !== 'android' && mode !== 'read_only' && mode !== 'fill_prompt' && settings.mcpServers.some(s => s.enabled)
          ? await window.aritsia.mcp.listStates() : []
        if (cancelled) return
        const analyze = preview ? analyzeNextContext : analyzeConversationContext
        const breakdown = await analyze(items, model, settings, {
          workspace, providerId, reasoningEffort, controlMode: mode, activeGoal: goal?.status === 'ended' ? null : goal,
          enableAdobeTools: platform === 'win32' || platform === 'darwin', allowSubAgents: true,
          mcpTools: servers.flatMap(server => server.connected ? server.tools : [])
        })
        if (!cancelled) setResult({ scope, items, reading: {
          model, checkpointId, tokens: contextTotal(breakdown), breakdown, estimated: true
        } })
      } catch (error) {
        if (cancelled) return
        console.error('Context analysis failed', error)
        setResult({ scope, items, reading: { model, estimated: true, unavailable: true } })
      }
    }, preview ? 180 : 60)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [context, items, preview])

  // Never replace a session estimate with one invocation's usage sample.
  return result?.scope === context.scope && (!preview || result.items === items)
    ? result.reading : { model: context.model, estimated: true }
}
