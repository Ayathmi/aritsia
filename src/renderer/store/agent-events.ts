import type { TextStreamEvent } from '@shared/types'
import type { SetAppState } from './app-state'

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
              // Preserve live streamed blocks on running item if incoming doesn't carry newer blocks
              const mergedItems = incoming.items.map((incItem) => {
                const localItem = x.items.find((li) => li.id === incItem.id)
                if (localItem?.blocks && localItem.blocks.length > 0 && !incItem.blocks) {
                  return { ...incItem, blocks: localItem.blocks, toolCalls: localItem.toolCalls || incItem.toolCalls }
                }
                return incItem
              })
              return { ...incoming, items: mergedItems }
            })
          : [...subs, incoming]
        return { ...s, subAgents: nextSubs }
      })
    }))
    return
  }
}
