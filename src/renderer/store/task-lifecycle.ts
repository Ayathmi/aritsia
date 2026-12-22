import type { TaskLifecycleSlice, GetAppState } from './app-state'
import { recoverInterruptedSession } from '@shared/session-recovery'
import type { Session } from '@shared/types'

export function createTaskLifecycleSlice(
  get: GetAppState,
  clearStreamingSaveTimer: (sessionId: string) => void
): TaskLifecycleSlice {
  return {
    abortSessionTasks: async (sessionId) => {
      const st = get()
      const activeSubId = st.activeAgentBySession[sessionId] || null
      if (activeSubId) {
        await st.stopSubAgent(sessionId, activeSubId)
        return
      }
      const txt = st.activeTextTasks[sessionId]
      const img = st.activeImageTasks[sessionId]
      if (txt) await window.aritsia.openai.abort(txt.requestId)
      if (img) await window.aritsia.openai.abort(img.requestId)
    },

    markActiveTasksInterrupted: async () => {
      const st = get()
      const affectedSessionIds = new Set<string>()
      for (const task of Object.values(st.activeTextTasks)) {
        affectedSessionIds.add(task.sessionId)
      }
      for (const task of Object.values(st.activeImageTasks)) {
        affectedSessionIds.add(task.sessionId)
      }
      if (affectedSessionIds.size === 0) return

      const now = Date.now()
      const toSave: Session[] = []
      for (const sess of st.sessions) {
        if (!affectedSessionIds.has(sess.id)) continue
        clearStreamingSaveTimer(sess.id)
        const { session: recovered, changed } = recoverInterruptedSession(sess, now)
        if (changed) toSave.push(recovered)
      }
      if (toSave.length > 0) {
        await Promise.all(toSave.map((s) => window.aritsia.session.save(s).catch(() => s)))
      }
    }
  }
}
