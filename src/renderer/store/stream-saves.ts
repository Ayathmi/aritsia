import type { GetAppState } from './app-state'
import type { Session } from '@shared/types'

// Coalesce deltas per root session. A tool boundary or terminal event supersedes the pending save.
export function createStreamSaves(get: GetAppState) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function cancel(sessionId: string) {
    const timer = timers.get(sessionId)
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(sessionId)
  }

  function saveNow(session: Session) {
    cancel(session.id)
    void window.aritsia.session.save(session)
  }

  function schedule(sessionId: string) {
    if (timers.has(sessionId)) return
    timers.set(sessionId, setTimeout(() => {
      timers.delete(sessionId)
      const latest = get().sessions.find((s) => s.id === sessionId)
      if (latest) void window.aritsia.session.save(latest)
    }, 1200))
  }

  return { cancel, saveNow, schedule }
}

export type StreamSaves = ReturnType<typeof createStreamSaves>
