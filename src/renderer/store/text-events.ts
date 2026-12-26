import { replaceTask } from '@shared/agent-task'
import { activeContextTokens } from '../../core/token-usage'
import type { TextEventsSlice, GetAppState, SetAppState } from './app-state'
import { t } from '@shared/i18n'
import type { TimelineItem } from '@shared/types'
import { createInitialQueueState, insertCompactionCheckpoint, onTextPhaseTransition } from '@shared/timelineQueue'
import { mutateAssistantItem } from './assistant-blocks'
import { latestUsage, updateItemsForAgent } from './conversation-items'
import { applyAgentResult } from './agent-results'
import { applyAgentNotification } from './agent-events'
import { finishRootText, finishSubAgent } from './text-completion'
import { retryProgress } from './retry-progress'
import type { StreamSaves } from './stream-saves'

export function createTextEventsSlice(set: SetAppState, get: GetAppState, saves: StreamSaves): TextEventsSlice {
  return {
    timelineQueues: {},

    handleTextEvent: (ev) => {
      const st = get()
      const session = st.sessions.find((s) => s.id === ev.sessionId)
      if (!session) return

      const isSubEvent = Boolean(ev.agentId && ev.agentId !== ev.sessionId)
      const taskKey = isSubEvent ? ev.agentId! : ev.sessionId
      const prevQueue = st.timelineQueues[ev.sessionId] || createInitialQueueState()

      if (ev.type === 'trace_event' || ev.type === 'subagent_updated') {
        applyAgentNotification(set, ev)
        return
      }

      const activeTask = st.activeTextTasks[taskKey]
      if (activeTask) {
        if (activeTask.requestId !== ev.requestId || activeTask.itemId !== ev.itemId) return
      } else if (
        !isSubEvent ||
        !session.subAgents?.some((sub) => sub.id === ev.agentId && sub.items.some(
          (item) => item.id === ev.itemId && item.isStreaming
        ))
      ) {
        return
      }

      if (ev.usage) {
        const owner = isSubEvent ? session.subAgents?.find(sub => sub.id === ev.agentId) : session
        const local = owner?.items.find(item => item.id === ev.itemId)?.usage
        const usage = latestUsage(local, ev.usage)
        if (usage !== ev.usage) {
          if (ev.type === 'usage' && usage === local) return
          ev = { ...ev, usage }
        }
      }

      if (ev.type === 'task_update' && ev.task) {
        const next = replaceTask(session, ev.task)
        set({ sessions: st.sessions.map(s => s.id === next.id ? next : s) })
        saves.saveNow(next)
        return
      }

      // Auto context compaction checkpoint (Item #19)
      if (ev.type === 'compaction_done' && ev.compaction) {
        const cmp = ev.compaction
        const cmpItem: TimelineItem = {
          id: cmp.itemId,
          role: 'system',
          mode: 'text',
          createdAt: Date.now(),
          content: cmp.summary,
          compactionSummary: {
            beforeItemId: cmp.beforeItemId,
            compactedCount: cmp.compactedCount,
            estimatedSavedTokens: cmp.estimatedSavedTokens,
            summary: cmp.summary
          }
        }
        const nextSess = updateItemsForAgent(session, ev.agentId, (items) => insertCompactionCheckpoint(items, cmpItem))
        set((prev) => ({
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? nextSess : s))
        }))
        const locale = st.settings?.locale ?? 'zh_CN'
        st.showToast(t(locale, 'compactionDoneToast', { count: cmp.compactedCount }))
        return
      }

      // Per-step usage & speed update (Item #10: includes thinking steps, abort, and network error)
      if (ev.type === 'usage' && ev.usage) {
        const nextUsage = ev.usage
        const contextTokens = activeContextTokens(nextUsage)
        const nextSpeed = ev.tokensPerSecond ?? nextUsage.tokensPerSecond
        set((prev) => ({
          sessions: prev.sessions.map((s) => {
            if (s.id !== ev.sessionId) return s
            if (isSubEvent) {
              return {
                ...s,
                subAgents: (s.subAgents || []).map((sub) =>
                  sub.id === ev.agentId
                    ? {
                        ...sub,
                        contextUsedTokens: contextTokens ?? sub.contextUsedTokens,
                        items: sub.items.map((it) =>
                          it.id === ev.itemId ? { ...it, usage: nextUsage } : it
                        )
                      }
                    : sub
                )
              }
            }
            return {
              ...s,
              contextUsedTokens: contextTokens ?? s.contextUsedTokens,
              items: s.items.map((it) => (it.id === ev.itemId ? { ...it, usage: nextUsage } : it))
            }
          }),
          ...(nextSpeed !== undefined && prev.activeTextTasks[taskKey]
            ? {
                activeTextTasks: {
                  ...prev.activeTextTasks,
                  [taskKey]: {
                    ...prev.activeTextTasks[taskKey],
                    liveTokensPerSecond: nextSpeed
                  }
                }
              }
            : {})
        }))
        return
      }

      if (
        ev.type === 'start' ||
        ev.type === 'reasoning_start' ||
        ev.type === 'reasoning_delta' ||
        ev.type === 'text_delta' ||
        ev.type === 'tool_start' ||
        ev.type === 'tool_done' ||
        ev.type === 'ask_prompt' ||
        ev.type === 'ask_resolved'
      ) {
        const nextSess = updateItemsForAgent(session, ev.agentId, (items) =>
          items.map((it) => (it.id === ev.itemId ? mutateAssistantItem(it, ev) : it))
        )
        set((prev) => ({
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? nextSess : s)),
          ...(ev.type === 'start' && !isSubEvent
            ? {
                timelineQueues: {
                  ...prev.timelineQueues,
                  [ev.sessionId]: { ...prevQueue, phase: 'outputting' }
                }
              }
            : ev.type === 'reasoning_start' && !isSubEvent
              ? {
                  timelineQueues: {
                    ...prev.timelineQueues,
                    [ev.sessionId]: { ...prevQueue, phase: 'reasoning' }
                  }
                }
              : {}),
          ...(ev.tokensPerSecond !== undefined && prev.activeTextTasks[taskKey]
            ? {
                activeTextTasks: {
                  ...prev.activeTextTasks,
                  [taskKey]: {
                    ...prev.activeTextTasks[taskKey],
                    liveTokensPerSecond: ev.tokensPerSecond
                  }
                }
              }
            : {})
        }))
        if (ev.type === 'tool_start' || ev.type === 'tool_done' || ev.type === 'ask_prompt') {
          saves.saveNow(nextSess)
        } else {
          saves.schedule(ev.sessionId)
        }
        return
      }

      if (ev.type === 'reasoning_done') {
        if (isSubEvent) {
          const nextSess = updateItemsForAgent(session, ev.agentId, (items) =>
            items.map((it) => (it.id === ev.itemId ? mutateAssistantItem(it, ev) : it))
          )
          set((prev) => ({
            sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? nextSess : s))
          }))
          return
        }
        const marked = session.items.map((it) =>
          it.id === ev.itemId ? mutateAssistantItem(it, ev) : it
        )
        const { items: nextItems, queue: nextQueue } = onTextPhaseTransition(
          marked,
          prevQueue,
          'outputting',
          'reasoning_done'
        )
        set((prev) => ({
          sessions: prev.sessions.map((s) =>
            s.id === ev.sessionId ? { ...s, items: nextItems } : s
          ),
          timelineQueues: {
            ...prev.timelineQueues,
            [ev.sessionId]: nextQueue
          }
        }))
        return
      }

      if (ev.type === 'retry') {
        const updatedSession = updateItemsForAgent(session, ev.agentId, (items) =>
          items.map((it) => it.id === ev.itemId ? { ...it, retry: retryProgress(ev) } : it)
        )
        set((prev) => ({
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? updatedSession : s))
        }))
        return
      }

      if (ev.type === 'done' || ev.type === 'error') {
        const isViewing = st.activeSessionId === ev.sessionId && st.mainView === 'workspace'
        const result = isSubEvent
          ? { session: finishSubAgent(session, ev), queue: undefined }
          : finishRootText(session, ev, prevQueue, isViewing)
        set((prev) => {
          const tasks = { ...prev.activeTextTasks }
          delete tasks[taskKey]
          return {
            sessions: prev.sessions.map((s) => s.id === ev.sessionId ? result.session : s),
            activeTextTasks: tasks,
            ...(result.queue && { timelineQueues: { ...prev.timelineQueues, [ev.sessionId]: result.queue } })
          }
        })
        saves.saveNow(result.session)
        get().flushTaskDecision(taskKey)
        return
      }

      applyAgentResult(set, st, session, ev)
    }
  }
}
