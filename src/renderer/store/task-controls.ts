import { replaceTask, type AgentTask, type TaskDecision } from '@shared/agent-task'
import { planLimits, taskLimits, validTaskQuotas } from '@shared/task-limits'
import type { Session, TimelineItem } from '@shared/types'
import type { GetAppState, SetAppState, TextRequestSlice } from './app-state'

function closeQuestion(session: Session, id: string, decision?: TaskDecision) {
  const update = (items: TimelineItem[]) => items.map((item): TimelineItem =>
    !item.blocks?.some(b => b.type === 'ask' && b.ask.askId === id) ? item : {
      ...item, blocks: item.blocks.map(b => b.type !== 'ask' || b.ask.askId !== id ? b : {
        ...b, ask: { ...b.ask, status: !decision || decision.skipped ? 'skipped' : 'answered',
          answer: !decision || decision.skipped ? undefined : decision.answer ?? b.ask.options[decision.approved ? 0 : 1], answeredAt: Date.now() }
      })
    })
  return { ...session, items: update(session.items),
    subAgents: session.subAgents?.map(sub => ({ ...sub, items: update(sub.items) })) }
}

// Late decisions remain in memory until the current provider loop finishes. No
// grants are persisted or consumed by a different session on restart.
export function createTaskControls(set: SetAppState, get: GetAppState):
  Omit<TextRequestSlice, 'activeTextTasks' | 'sendTextMessage'> {
  const waiting = new Map<string, { task: string; decision: TaskDecision }[]>()
  const find = (id: string) => {
    const session = get().sessions.find(s => s.agentTasks?.some(t => t.id === id))
    return { session, task: session?.agentTasks?.find(t => t.id === id) }
  }
  const update = (next: Session) => set(prev => ({
    sessions: prev.sessions.map(s => s.id === next.id ? next : s)
  }))
  const busy = (task: AgentTask) => get().activeTextTasks[task.agentId]
  return {
    queuedDecisions: [],
    flushTaskDecision: agentId => {
      const queue = waiting.get(agentId)
      while (queue?.length) {
        const item = queue.shift()!
        const { task } = find(item.task)
        set(prev => ({ queuedDecisions: prev.queuedDecisions.filter(id => id !== item.decision.askId) }))
        if (!task || task.status !== 'waiting' ||
          !task.operations.some(op => op.pending?.ask.askId === item.decision.askId)) continue
        void get().resumeTask(item.task, item.decision)
        break
      }
      if (!queue?.length) waiting.delete(agentId)
    },
    saveTaskPlan: async (id, plan) => {
      const { session, task } = find(id)
      const st = get()
      const zh = st.settings?.locale === 'zh_CN'
      const failed = () => {
        st.showToast(zh ? '任务配置保存失败，请重试' : 'Could not save task settings. Try again.')
        return false
      }
      if (!task || !session || ['completed', 'stopped'].includes(task.status) || !validTaskQuotas(plan)) return failed()
      if (task.status === 'running') {
        // The root request publishes the saved plan and subsequent progress in order.
        const active = busy(task)
        if (!active) return failed()
        try {
          return await window.aritsia.openai.saveTaskPlan(active.requestId, task.id, plan) || failed()
        } catch { return failed() }
      }
      const workspace = st.workspaces.find(w => w.id === task.workspaceId)
      const base = taskLimits(st.settings?.budgetLimits, workspace?.budgetLimits)
      const saved = { ...task, plan, limits: planLimits(base, plan), pendingLimits: undefined, updatedAt: Date.now() }
      const next = replaceTask(session, saved)
      update(next)
      try {
        await window.aritsia.session.save(next)
        return true
      } catch {
        const current = find(id)
        if (current.session && current.task === saved) update(replaceTask(current.session, task))
        return failed()
      }
    },
    resumeTask: async (id, decision, acknowledgeUnknown) => {
      const { session, task } = find(id)
      if (!task || !session || task.status === 'stopped' || task.status === 'completed') return
      const st = get()
      if (task.mode !== (session.controlMode || st.settings?.controlMode)) {
        st.showToast(st.settings?.locale === 'zh_CN' ? '请先恢复任务原有权限档位' : 'Restore the original control mode first')
        return
      }
      if (decision && !task.operations.some(op => op.pending?.ask.askId === decision.askId)) return
      if (busy(task)) {
        if (!decision) return
        const queue = waiting.get(task.agentId) ?? []
        if (queue.some(x => x.decision.askId === decision.askId)) return
        queue.push({ task: id, decision })
        set(prev => ({ queuedDecisions: [...prev.queuedDecisions, decision.askId] }))
        waiting.set(task.agentId, queue)
        return
      }
      if (decision) update(closeQuestion(session, decision.askId, decision))
      await get().sendTextMessage('', [], { resume: { task, decision, acknowledgeUnknown }, taskPlan: task.plan })
    },
    stopTask: async id => {
      const { task, session } = find(id)
      if (!task || !session) return
      const active = busy(task)
      set(prev => ({ queuedDecisions: prev.queuedDecisions.filter(ask =>
        !task.operations.some(op => op.pending?.ask.askId === ask)) }))
      waiting.set(task.agentId, (waiting.get(task.agentId) || []).filter(x => x.task !== task.id))
      if (active && task.status === 'running') {
        await window.aritsia.openai.abort(active.requestId)
        return
      }
      let next = session
      for (const op of task.operations) if (op.pending) next = closeQuestion(next, op.pending.ask.askId, undefined)
      next = replaceTask(next, { ...task, status: 'stopped', updatedAt: Date.now(),
        operations: task.operations.map(op => op.pending ? { ...op, state: 'denied', pending: undefined } : op) })
      update(next)
      await window.aritsia.session.save(next)
    }
  }
}
