import type { Session, TimelineItem, TokenUsageInfo } from '@shared/types'
import type { GetAppState, SetAppState } from './app-state'

// Compare only observations of the same reply and provider. A newer call can use
// fewer tokens, so ordering by the size of the context would hide real compaction.
export function latestUsage(local?: TokenUsageInfo, incoming?: TokenUsageInfo) {
  if (!incoming) return local
  if (local && ((incoming.contextModel && local.contextModel && local.contextModel !== incoming.contextModel) ||
      (incoming.contextProviderId && local.contextProviderId && local.contextProviderId !== incoming.contextProviderId))) return incoming
  // A billing-only terminal frame cannot erase the window measured while streaming.
  if (local?.contextTokens && !incoming.contextTokens && !incoming.totalTokens) return local
  if (local?.contextSequence && incoming.contextSequence &&
      local.contextModel === incoming.contextModel && local.contextProviderId === incoming.contextProviderId &&
      incoming.contextSequence < local.contextSequence) return local
  if (local?.contextTokens && !incoming.contextTokens) {
    return { ...local, ...incoming, contextTokens: local.contextTokens, contextBreakdown: local.contextBreakdown,
      contextEstimated: local.contextEstimated, replayedContext: local.replayedContext }
  }
  return incoming
}

export function updateItemsForAgent(
  session: Session,
  agentId: string | undefined,
  mapper: (items: TimelineItem[]) => TimelineItem[]
): Session {
  if (!agentId || agentId === session.id) {
    return { ...session, items: mapper(session.items) }
  }
  const subs = session.subAgents || []
  return {
    ...session,
    subAgents: subs.map((sub) =>
      sub.id === agentId ? { ...sub, items: mapper(sub.items), updatedAt: Date.now() } : sub
    )
  }
}

export async function listConversations() {
  const sessions = await window.aritsia.session.list()
  return sessions.filter((session) => session.started || session.items.length > 0)
}

// A save acknowledges the submitted snapshot. If streaming or another edit changed it
// in the meantime, apply only the requested change to the current session.
export async function saveSessionUpdate(
  set: SetAppState,
  get: GetAppState,
  original: Session,
  change: (current: Session) => Session
) {
  const saved = await window.aritsia.session.save(change(original))
  const current = get().sessions.find((s) => s.id === original.id)
  if (!current) return
  let next = saved
  if (current !== original) {
    const updated = change(current)
    if (updated === current) return
    next = { ...updated, updatedAt: Math.max(saved.updatedAt, current.updatedAt) }
  }
  set((prev) => ({ sessions: prev.sessions.map((s) => s.id === original.id ? next : s) }))
  // A concurrent terminal event may already have persisted its own, pre-change snapshot.
  if (current !== original) await window.aritsia.session.save(next)
}
