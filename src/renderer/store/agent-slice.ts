import type { AgentSlice, GetAppState, SetAppState } from './app-state'
import { t } from '@shared/i18n'
import type { TimelineItem } from '@shared/types'
import { insertCompactionCheckpoint } from '@shared/timelineQueue'
import { saveSessionUpdate, updateItemsForAgent } from './conversation-items'

export function createAgentSlice(set: SetAppState, get: GetAppState): AgentSlice {
  return {
    activeAgentBySession: {},
    compactingSessions: {},

    setActiveSubAgent: (sessionId, subAgentId) =>
      set((prev) => ({
        activeAgentBySession: { ...prev.activeAgentBySession, [sessionId]: subAgentId }
      })),

    stopSubAgent: async (sessionId, subAgentId) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      const targetSub = sess?.subAgents?.find((x) => x.id === subAgentId)
      await window.aritsia.agent.stopSubAgent({ sessionId, targetAgentId: subAgentId })
      // Merge persisted SubAgents, Trace events, and any new parent stop-notice items without clobbering live Root streaming
      const allSessions = await window.aritsia.session.list()
      const diskSess = allSessions.find((s) => s.id === sessionId)
      if (diskSess) {
        set((prev) => ({
          sessions: prev.sessions.map((s) => {
            if (s.id !== sessionId) return s
            const liveIds = new Set(s.items.map((it) => it.id))
            const newSystemNotices = diskSess.items.filter(
              (it) => it.role === 'system' && !liveIds.has(it.id)
            )
            const traceIds = new Set(s.traceEvents?.map((event) => event.id))
            const subAgents = new Map(s.subAgents?.map((sub) => [sub.id, sub]))
            for (const saved of diskSess.subAgents || []) {
              const live = subAgents.get(saved.id)
              if (!live || live === sess?.subAgents?.find((sub) => sub.id === saved.id)) {
                subAgents.set(saved.id, saved)
              } else if (saved.status === 'stopped' && live.status === 'running' &&
                live.activationCount === saved.activationCount) {
                // A final delta may have arrived while the same activation was stopping.
                subAgents.set(saved.id, {
                  ...live,
                  status: 'stopped',
                  items: live.items.map((item) => ({ ...item, isStreaming: false, isReasoningActive: false }))
                })
              }
            }
            return {
              ...s,
              items: newSystemNotices.length > 0 ? [...s.items, ...newSystemNotices] : s.items,
              subAgents: [...subAgents.values()],
              traceEvents: [...(s.traceEvents || []), ...(diskSess.traceEvents || []).filter((ev) => !traceIds.has(ev.id))]
            }
          })
        }))
      }
      const locale = st.settings?.locale ?? 'zh_CN'
      st.showToast(t(locale, 'subAgentStoppedNotice', { title: targetSub?.title || subAgentId }))
    },

    answerAskQuestion: async (askId, answer, skipped) => {
      const live = await window.aritsia.agent.answerAsk({ askId, answer, skipped })
      if (live) return
      for (const session of get().sessions) {
        for (const task of session.agentTasks || []) {
          const pending = task.operations.find(op => op.pending?.ask.askId === askId)?.pending
          if (!pending) continue
          return get().resumeTask(task.id, undefined, { askId, answer, skipped, approved: pending.ask.kind === 'confirmation' && !skipped && answer === pending.ask.options[0] })
        }
      }
      get().showToast(get().settings?.locale === 'zh_CN' ? '请求已结束' : 'Request no longer active')
    },

    compactSessionContext: async (sessionId) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess || !st.settings) return
      const activeSubId = st.activeAgentBySession[sessionId] || null
      const targetSub = activeSubId ? sess.subAgents?.find((x) => x.id === activeSubId) : null
      const targetItems = targetSub ? targetSub.items : sess.items
      const model =
        (targetSub?.selectedTextModel || sess.selectedTextModel || st.settings.defaultTextModel)
      const providerId =
        targetSub?.selectedTextProviderId ||
        sess.selectedTextProviderId ||
        st.settings.defaultTextProviderId

      set((prev) => ({
        compactingSessions: { ...prev.compactingSessions, [sessionId]: true }
      }))
      try {
        const outcome = await window.aritsia.agent.compactContext({
          sessionId,
          agentId: targetSub?.id || sessionId,
          providerId,
          model,
          items: targetItems
        })
        if (outcome) {
          const cmpItem: TimelineItem = {
            id: `msg_cmp_${Date.now()}`,
            role: 'system',
            mode: 'text',
            createdAt: Date.now(),
            content: outcome.summary,
            compactionSummary: outcome
          }
          const latestSess = get().sessions.find((s) => s.id === sessionId)
          if (!latestSess) return
          await saveSessionUpdate(set, get, latestSess, (current) =>
            updateItemsForAgent(current, targetSub?.id, (items) => insertCompactionCheckpoint(items, cmpItem))
          )
          st.showToast(t(st.settings.locale, 'compactionDoneToast', { count: outcome.compactedCount }))
        }
      } catch (error) {
        st.showToast(error instanceof Error ? error.message : String(error))
      } finally {
        set((prev) => ({
          compactingSessions: { ...prev.compactingSessions, [sessionId]: false }
        }))
      }
    },

    endIterationGoal: async (sessionId) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess || !sess.iterationGoal) return
      const endedGoal = {
        ...sess.iterationGoal,
        status: 'ended' as const,
        updatedAt: Date.now()
      }
      await saveSessionUpdate(set, get, sess, (current) =>
        current.iterationGoal === sess.iterationGoal ? { ...current, iterationGoal: endedGoal } : current
      )
      const locale = st.settings?.locale ?? 'zh_CN'
      st.showToast(t(locale, 'endIterationToast'))
    }
  }
}
