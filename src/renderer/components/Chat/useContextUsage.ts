import { useEffect, useMemo, useState } from 'react'
import type { ContextBreakdown, Session, SubAgentSession, TimelineItem, Workspace } from '@shared/types'
import { analyzeNextContext } from '../../../core/context-tokens'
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
  const canProject = !running && subAgent?.mode !== 'instant'
  const checkpointId = canProject ? owner.items[latestCheckpointIndex(owner.items)]?.id : undefined
  // A draft is a different request. Keep the measured window in the toolbar until
  // the user changes the route or compacts the active history.
  const projecting = canProject && (!latest || latest.model !== model ||
    (latest.providerId != null && latest.providerId !== providerId) || latest.checkpointId !== checkpointId)
  const previewNeeded = canProject && (projecting || open)
  const prompt = useAppStore(s => previewNeeded && s.composerMode === 'text' ? s.composerPrompt.trim() : '')
  const attachments = useAppStore(s => previewNeeded && s.composerMode === 'text' ? s.composerAttachments : undefined)

  // Identity includes the exact timeline, draft and route. Never show a late estimate for a different input.
  const request = useMemo(() => {
    if (!previewNeeded) return
    const draft: TimelineItem = {
      role: 'user', mode: 'text', id: 'draft', createdAt: 0, content: prompt, attachments
    }
    const items = prompt || attachments?.length ? [...owner.items, draft] : owner.items
    return { key: Symbol(), items, workspace, settings, model, providerId, reasoningEffort, mode, goal }
  }, [previewNeeded, owner.items, workspace, settings, model, providerId, reasoningEffort, mode, goal, prompt, attachments])
  const [preview, setPreview] = useState<{ key: symbol; reading: ContextReading }>()

  useEffect(() => {
    if (!request) return
    const { key, items, model, settings, workspace, providerId, reasoningEffort, mode, goal } = request
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const platform = window.aritsia.platform
        const servers = platform !== 'android' && mode !== 'read_only' && mode !== 'fill_prompt' && settings.mcpServers.some(s => s.enabled)
          ? await window.aritsia.mcp.listStates() : []
        if (cancelled) return
        const breakdown = await analyzeNextContext(items, model, settings, {
          workspace, providerId, reasoningEffort, controlMode: mode, activeGoal: goal?.status === 'ended' ? null : goal,
          enableAdobeTools: platform === 'win32' || platform === 'darwin', allowSubAgents: true,
          mcpTools: servers.flatMap(server => server.connected ? server.tools : [])
        })
        const tokens = contextTotal(breakdown)
        if (!cancelled) setPreview({ key, reading: { model, tokens, breakdown, estimated: true } })
      } catch (error) {
        if (cancelled) return
        console.error('Context analysis failed', error)
        setPreview({ key, reading: { model, estimated: true, unavailable: true } })
      }
    }, 180)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [request])

  const projected = canProject ? (request && preview?.key === request.key ? preview.reading :
    { model, estimated: true }) : undefined
  const current: ContextReading = (projecting ? projected : latest) ?? {
    model, estimated: projecting, unavailable: !projecting && !running
  }
  return { current, latest, projected, projecting, running }
}
