import type { NetworkRecorder } from '@shared/request-audit'
import type { AritsiaBridge } from '@shared/bridge-types'
import type { SubAgentSession, TimelineItem, TraceEvent } from '@shared/types'
import { runContextCompactionNative } from '../android-openai'
import { resolveUserAsk } from '../pure-engine'
import type { SessionStore } from './sessions'
import type { Tasks } from './tasks'

export function createAgentControl(
  { loadSessions, mutateSession }: SessionStore,
  { emitText, subAgentControllers }: Tasks,
  loadSettings: AritsiaBridge['settings']['get'],
  audit?: NetworkRecorder
) {
  const appendTraceEvent = async (rootSessionId: string, ev: TraceEvent) => {
    const saved = await mutateSession(rootSessionId, (sess) => ({
      ...sess, traceEvents: [...(sess.traceEvents || []), ev]
    }))
    if (!saved) return
    emitText({
      requestId: 'trace_' + ev.id,
      sessionId: rootSessionId,
      itemId: '',
      type: 'trace_event',
      traceEvent: ev
    })
  }

  const stopSubAgent = async (
    rootSessionId: string,
    targetAgentId: string,
    stoppedBy: string,
    reason?: string
  ): Promise<{ ok: boolean; error?: string; subAgent?: SubAgentSession }> => {
    const map = await loadSessions()
    const root = map.get(rootSessionId)
    if (!root) return { ok: false, error: 'Root session not found' }
    const subs = root.subAgents || []
    const target = subs.find((s) => s.id === targetAgentId)
    if (!target) return { ok: false, error: `SubAgent not found: ${targetAgentId}` }

    // Stop the parent immediately. Child controllers also observe this signal.
    const ctrl = subAgentControllers.get(targetAgentId)
    ctrl?.abort()
    subAgentControllers.delete(targetAgentId)
    for (const child of subs.filter((s) => s.parentId === targetAgentId)) {
      if (subAgentControllers.has(child.id) || child.status === 'running') {
        await stopSubAgent(rootSessionId, child.id, targetAgentId, 'Parent SubAgent stopped')
      }
    }

    const now = Date.now()

    const noticeText = reason
      ? `[SubAgent Stopped] "${target.title}" (${target.id}) was stopped by ${stoppedBy}. Reason: ${reason}`
      : `[SubAgent Stopped] "${target.title}" (${target.id}) was manually stopped.`
    const notifyItem: TimelineItem = {
      id: `msg_sys_stop_${now}_${Math.random().toString(36).slice(2, 5)}`,
      role: 'system',
      mode: 'text',
      createdAt: now,
      content: noticeText
    }

    const saved = await mutateSession(rootSessionId, (current) => ({
      ...current,
      items: target.parentId === rootSessionId ? [...current.items, notifyItem] : current.items,
      subAgents: current.subAgents?.map((s) => {
        if (s.id === targetAgentId && s.activationCount === target.activationCount) {
          return { ...s, status: 'stopped' as const, updatedAt: now,
            items: s.items.map((it) => ({ ...it, isStreaming: false, isReasoningActive: false })) }
        }
        if (s.id === target.parentId) return { ...s, items: [...s.items, notifyItem], updatedAt: now }
        return s
      })
    }))
    const nextSubs = saved?.subAgents || []
    const stoppedSub = nextSubs.find((s) => s.id === targetAgentId)
    if (!stoppedSub) return { ok: false, error: 'SubAgent no longer exists' }

    emitText({
      requestId: 'sub_stop_' + notifyItem.id,
      sessionId: rootSessionId,
      agentId: targetAgentId,
      itemId: '',
      type: 'subagent_updated',
      subAgent: stoppedSub
    })

    if (target.parentId !== rootSessionId) {
      const parentSub = nextSubs.find((s) => s.id === target.parentId)
      if (parentSub) {
        emitText({
          requestId: 'sub_pnotify_' + notifyItem.id,
          sessionId: rootSessionId,
          agentId: parentSub.id,
          itemId: '',
          type: 'subagent_updated',
          subAgent: parentSub
        })
      }
    }

    await appendTraceEvent(rootSessionId, {
      id: `tr_stop_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'point',
      agentId: targetAgentId,
      pointType: 'agent_stop',
      timestamp: now,
      label: `Stopped: ${target.title}`,
      detail: reason || 'Manually stopped'
    })
    await appendTraceEvent(rootSessionId, {
      id: `tr_stop_edge_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'edge',
      fromAgentId: targetAgentId,
      toAgentId: target.parentId,
      edgeType: 'stop_notify',
      timestamp: now,
      label: 'Stop notified → parent',
      detail: noticeText
    })

    return { ok: true, subAgent: stoppedSub }
  }

  const agent: AritsiaBridge['agent'] = {
    answerAsk: async (payload) => resolveUserAsk(payload.askId, payload.answer, payload.skipped),
    stopSubAgent: async (payload) =>
      stopSubAgent(payload.sessionId, payload.targetAgentId, 'user', payload.reason),
    compactContext: async (payload) => {
      const settings = await loadSettings()
      const startAt = Date.now()
      const outcome = await runContextCompactionNative({
        audit,
        settings,
        providerId: payload.providerId,
        model: payload.model,
        items: payload.items
      })
      const endAt = Date.now()
      if (outcome) {
        await appendTraceEvent(payload.sessionId, {
          id: `tr_cmp_${endAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: payload.agentId || payload.sessionId,
          phase: 'compacting',
          startAt,
          endAt: Math.max(startAt + 50, endAt),
          label: `Compact (${outcome.compactedCount} msgs)`,
          detail: outcome.summary
        })
      }
      return outcome
    }
  }

  return { agent, appendTraceEvent, stopSubAgent }
}

export type AgentControl = ReturnType<typeof createAgentControl>
