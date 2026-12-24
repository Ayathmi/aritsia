import { recoverTask } from './agent-task'
import type { AssistantContentBlock, Session, SubAgentSession, TimelineItem, ToolCallRecord } from './types'

function recoverAssetItems(items: TimelineItem[], tasks: Session['agentTasks']) {
  if (!tasks?.length) return items
  const recorded = new Set(items.flatMap(i => i.images?.map(a => a.id) || []))
  const recovered: TimelineItem[] = []
  for (const task of tasks) for (const op of task.operations) {
    const images = op.assets?.filter(asset => !recorded.has(asset.id) &&
      (op.state !== 'done' || asset.receipt?.stage !== 'preview' || !!asset.receipt?.outcome))
    if (!images?.length) continue
    for (const image of images) recorded.add(image.id)
    recovered.push({ id: 'recovered_' + op.id, role: 'image_result', mode: 'image', model: task.imageModel,
      createdAt: op.endedAt || op.startedAt, content: op.label, originPromptItemId: task.userItemId, images,
      interrupted: op.state !== 'done' })
  }
  return recovered.length ? [...items, ...recovered.sort((a,b) => a.createdAt - b.createdAt)] : items
}

function isItemInFlight(item: TimelineItem, pending: Set<string>): boolean {
  if (item.isStreaming || item.isReasoningActive) return true
  if (item.toolCalls?.some((tc) => tc.status === 'running')) return true
  if (
    item.blocks?.some(
      (b) =>
        (b.type === 'reasoning' && b.active) ||
        (b.type === 'tool' && b.toolCall.status === 'running') ||
        (b.type === 'ask' && b.ask.status === 'pending' && !pending.has(b.ask.askId))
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

function recoverItem(item: TimelineItem, now: number, pending: Set<string>): { item: TimelineItem; changed: boolean } {
  if (!isItemInFlight(item, pending)) {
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
    if (b.type === 'ask' && b.ask.status === 'pending' && !pending.has(b.ask.askId)) {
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
      liveImages: undefined,
      isReasoningActive: false,
      retry: undefined,
      interrupted: true,
      interruptedAt: now,
      toolCalls: nextToolCalls,
      blocks: nextBlocks
    }
  }
}

function recoverItemsList(
  items: TimelineItem[],
  now: number,
  pending: Set<string>
): { items: TimelineItem[]; changed: boolean } {
  let changed = false
  const next = items.map((it) => {
    const res = recoverItem(it, now, pending)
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

  const agentTasks = session.agentTasks?.map(task => recoverTask(task, now))
  if (session.agentTasks?.some(task => task.status === 'running')) changed = true
  const pending = new Set(agentTasks?.flatMap(t => t.operations.flatMap(op => op.pending ? [op.pending.ask.askId] : [])))
  const rootRes = recoverItemsList(session.items || [], now, pending)
  if (rootRes.changed) changed = true

  let nextSubs: SubAgentSession[] | undefined = session.subAgents
  if (session.subAgents && session.subAgents.length > 0) {
    let subsChanged = false
    const mapped = session.subAgents.map((sub) => {
      const subItemsRes = recoverItemsList(sub.items || [], now, pending)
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

  const restored = recoverAssetItems(rootRes.items, agentTasks)
  if (!changed && restored === rootRes.items) {
    return { session, changed: false }
  }

  return {
    changed: true,
    session: {
      ...session,
      agentTasks,
      items: restored,
      subAgents: nextSubs,
      iterationGoal: nextGoal,
      updatedAt: now
    }
  }
}
