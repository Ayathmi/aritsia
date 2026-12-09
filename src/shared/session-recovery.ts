import type { AssistantContentBlock, Session, SubAgentSession, TimelineItem, ToolCallRecord } from './types'

function isItemInFlight(item: TimelineItem): boolean {
  if (item.isStreaming || item.isReasoningActive) return true
  if (item.toolCalls?.some((tc) => tc.status === 'running')) return true
  if (
    item.blocks?.some(
      (b) =>
        (b.type === 'reasoning' && b.active) ||
        (b.type === 'tool' && b.toolCall.status === 'running') ||
        (b.type === 'ask' && b.ask.status === 'pending')
    )
  ) {
    return true
  }
  return false
}

function finalizeInterruptedToolCall(tc: ToolCallRecord, now: number): ToolCallRecord {
  if (tc.status !== 'running') return tc
  return {
    ...tc,
    status: 'error',
    interrupted: true,
    endedAt: tc.endedAt ?? now,
    error: tc.error || 'Interrupted'
  }
}

function recoverItem(item: TimelineItem, now: number): { item: TimelineItem; changed: boolean } {
  if (!isItemInFlight(item)) {
    return { item, changed: false }
  }

  const nextToolCalls = item.toolCalls?.map((tc) => finalizeInterruptedToolCall(tc, now))
  const nextBlocks: AssistantContentBlock[] | undefined = item.blocks?.map((b) => {
    if (b.type === 'reasoning' && b.active) {
      return { ...b, active: false }
    }
    if (b.type === 'tool' && b.toolCall.status === 'running') {
      return { ...b, toolCall: finalizeInterruptedToolCall(b.toolCall, now) }
    }
    if (b.type === 'ask' && b.ask.status === 'pending') {
      return {
        ...b,
        ask: {
          ...b.ask,
          status: 'skipped',
          answeredAt: now
        }
      }
    }
    return b
  })

  return {
    changed: true,
    item: {
      ...item,
      isStreaming: false,
      isReasoningActive: false,
      retryAttempt: undefined,
      retryDelayMs: undefined,
      interrupted: true,
      interruptedAt: now,
      toolCalls: nextToolCalls,
      blocks: nextBlocks
    }
  }
}

function recoverItemsList(
  items: TimelineItem[],
  now: number
): { items: TimelineItem[]; changed: boolean } {
  let changed = false
  const next = items.map((it) => {
    const res = recoverItem(it, now)
    if (res.changed) changed = true
    return res.item
  })
  return { items: changed ? next : items, changed }
}

/**
 * Recovers any in-flight thinking / text output / tool execution / image generation items
 * that were cut off when the application was closed or terminated on any platform
 * (Windows, macOS, Linux, or Android).
 */
export function recoverInterruptedSession(
  session: Session,
  now: number = Date.now()
): { session: Session; changed: boolean } {
  let changed = false

  const rootRes = recoverItemsList(session.items || [], now)
  if (rootRes.changed) changed = true

  let nextSubs: SubAgentSession[] | undefined = session.subAgents
  if (session.subAgents && session.subAgents.length > 0) {
    let subsChanged = false
    const mapped = session.subAgents.map((sub) => {
      const subItemsRes = recoverItemsList(sub.items || [], now)
      let subChanged = subItemsRes.changed
      let items = subItemsRes.items
      let status = sub.status

      if (status === 'running') {
        status = 'stopped'
        subChanged = true
        // If no item was flagged yet, flag the last assistant item so the warning shows visibly
        if (!subItemsRes.changed && items.length > 0) {
          const lastIdx = items.length - 1
          if (items[lastIdx].role === 'assistant' && !items[lastIdx].interrupted) {
            items = items.map((it, idx) =>
              idx === lastIdx
                ? { ...it, isStreaming: false, isReasoningActive: false, interrupted: true, interruptedAt: now }
                : it
            )
          }
        }
      }

      if (subChanged) {
        subsChanged = true
        return { ...sub, status, items, updatedAt: now }
      }
      return sub
    })
    if (subsChanged) {
      nextSubs = mapped
      changed = true
    }
  }

  let nextGoal = session.iterationGoal
  if (nextGoal && nextGoal.status === 'active' && changed) {
    nextGoal = { ...nextGoal, status: 'awaiting_review', updatedAt: now }
  }

  if (!changed) {
    return { session, changed: false }
  }

  return {
    changed: true,
    session: {
      ...session,
      items: rootRes.items,
      subAgents: nextSubs,
      iterationGoal: nextGoal,
      updatedAt: now
    }
  }
}
