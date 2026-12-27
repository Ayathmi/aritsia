import type { Session, SubAgentSession, TimelineItem } from './types'
import { hiddenAnswers } from './answer-versions'

function withMissing<T extends { id: string }>(incoming: T[], existing: T[]): T[] {
  const ids = new Set(incoming.map((entry) => entry.id))
  return incoming.concat(existing.filter((entry) => !ids.has(entry.id)))
}

// The renderer intentionally moved these records into an inactive answer.
// Do not append them as missing host activity after saving or reloading.
function activeItems(owner: Session | SubAgentSession, existing: TimelineItem[]) {
  if (!owner.answerVersions) return existing
  const hidden = new Set<string>()
  for (const branch of hiddenAnswers(owner)) for (const item of branch.items) hidden.add(item.id)
  return existing.filter(item => !hidden.has(item.id))
}

function mergeSubAgent(current: SubAgentSession, incoming: SubAgentSession): SubAgentSession {
  if (current.activationCount !== incoming.activationCount) {
    return current.activationCount > incoming.activationCount ? current : incoming
  }
  const saved = new Map(current.items.map(item => [item.id, item]))
  const newTurn = incoming.items.some(item => item.isStreaming && !saved.has(item.id))
  const closed = !newTurn && current.status !== 'running' && (
    incoming.status === 'running' || current.status === 'stopped'
  )
  const items = incoming.items.map(item => {
    const prior = saved.get(item.id)
    if (!prior) return item
    if (closed && item.isStreaming && !prior.isStreaming) {
      return { ...item, ...prior, blocks: item.blocks?.length ? item.blocks : prior.blocks }
    }
    return {
      ...item,
      blocks: item.blocks?.length ? item.blocks : prior.blocks,
      images: item.images?.length ? item.images : prior.images
    }
  })
  return {
    ...incoming,
    status: closed ? current.status : incoming.status,
    updatedAt: Math.max(incoming.updatedAt, current.updatedAt),
    items: withMissing(items, activeItems(incoming, current.items))
  }
}

/** A renderer snapshot can be in flight while an independent child appends
 * host-owned records. Preserve those records without undoing user edits. */
export function mergeSessionActivity(current: Session | undefined, incoming: Session): Session {
  if (!current) return incoming
  const subs = new Map((current.subAgents || []).map(sub => [sub.id, sub]))
  for (const sub of incoming.subAgents || []) {
    const prior = subs.get(sub.id)
    subs.set(sub.id, prior ? mergeSubAgent(prior, sub) : sub)
  }
  const taskById = new Map(current.agentTasks?.map(t => [t.id, t]))
  const hiddenTasks = new Set<string>()
  for (const owner of [incoming, ...subs.values()]) {
    for (const branch of hiddenAnswers(owner)) for (const task of branch.tasks ?? []) hiddenTasks.add(task.id)
  }
  const tasks = incoming.agentTasks?.map(t => {
    const prior = taskById.get(t.id)
    return prior && (prior.updatedAt > t.updatedAt || prior.status === 'stopped' || prior.status === 'completed')
      ? prior : t
  })
  return {
    ...incoming,
    items: withMissing(incoming.items, activeItems(incoming, current.items.filter(item =>
      item.role === 'system' && item.id.startsWith('msg_sys_stop_')))),
    subAgents: [...subs.values()],
    traceEvents: withMissing(current.traceEvents || [], incoming.traceEvents || []),
    agentTasks: current.agentTasks ? withMissing(tasks || [], current.agentTasks.filter(t => !hiddenTasks.has(t.id))) : tasks
  }
}
