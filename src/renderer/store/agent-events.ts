import type { TextStreamEvent } from '@shared/types'
import type { SetAppState } from './app-state'
import { latestUsage } from './conversation-items'
import { activeContextTokens } from '../../core/token-usage'

// Host trace and subagent lifecycle notifications may precede a renderer-owned text task.
export function applyAgentNotification(set: SetAppState, ev: TextStreamEvent) {
  if (ev.type === 'trace_event' && ev.traceEvent) {
    set((prev) => ({
      sessions: prev.sessions.map((s) =>
        s.id === ev.sessionId
          ? { ...s, traceEvents: [...(s.traceEvents || []), ev.traceEvent!] }
          : s
      )
    }))
    return
  }

  // SubAgent lifecycle upsert (Item #8)
  if (ev.type === 'subagent_updated' && ev.subAgent) {
    const incoming = ev.subAgent
    set((prev) => ({
      sessions: prev.sessions.map((s) => {
        if (s.id !== ev.sessionId) return s
        const subs = s.subAgents || []
        const exists = subs.some((x) => x.id === incoming.id)
        const nextSubs = exists
          ? subs.map((x) => {
              if (x.id !== incoming.id) return x
              if (incoming.activationCount < x.activationCount) return x
              // A delayed host snapshot may refer to a now-hidden answer.
              // Only the renderer can switch the active conversation branch.
              if (x.answerVersions) {
                const received = new Set(incoming.items.map(item => item.id))
                if (x.items.some(item => x.answerVersions![item.id] && !received.has(item.id))) return x
              }
              // Lifecycle snapshots can be captured before a usage event reaches the renderer.
              const localItems = new Map(x.items.map(item => [item.id, item]))
              const mergedItems = incoming.items.map((incItem) => {
                const localItem = localItems.get(incItem.id)
                if (!localItem) return incItem
                const usage = latestUsage(localItem.usage, incItem.usage)
                if (localItem.blocks?.length && !incItem.blocks?.length) {
                  return { ...incItem, usage, blocks: localItem.blocks, toolCalls: localItem.toolCalls || incItem.toolCalls }
                }
                return usage === incItem.usage ? incItem : { ...incItem, usage }
              })
              let contextUsedTokens = incoming.contextUsedTokens
              for (let i = mergedItems.length - 1; i >= 0; i--) {
                const tokens = activeContextTokens(mergedItems[i].usage)
                if (tokens) { contextUsedTokens = tokens; break }
              }
              return { ...incoming, answerVersions: x.answerVersions ?? incoming.answerVersions,
                contextUsedTokens, items: mergedItems }
            })
          : [...subs, incoming]
        return { ...s, subAgents: nextSubs }
      })
    }))
    return
  }
}
