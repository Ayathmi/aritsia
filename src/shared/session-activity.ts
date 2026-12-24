import type { Session, SubAgentSession, TimelineItem } from './types'

function withMissing<T extends { id: string }>(incoming: T[], existing: T[]): T[] {
  const ids = new Set(incoming.map((entry) => entry.id))
  return incoming.concat(existing.filter((entry) => !ids.has(entry.id)))
}

function keepStopNotices(incoming: TimelineItem[], existing: TimelineItem[]) {
  return withMissing(incoming, existing.filter((item) => item.role === 'system' && item.id.startsWith('msg_sys_stop_')))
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
    items: withMissing(items, current.items)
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
  const tasks = incoming.agentTasks?.map(t => {
    const prior = taskById.get(t.id)
    return prior && (prior.updatedAt > t.updatedAt || prior.status === 'stopped' || prior.status === 'completed')
      ? prior : t
  })
  return {
    ...incoming,
    items: keepStopNotices(incoming.items, current.items),
    subAgents: [...subs.values()],
    traceEvents: withMissing(current.traceEvents || [], incoming.traceEvents || []),
    agentTasks: current.agentTasks ? withMissing(tasks || [], current.agentTasks) : tasks
  }
}
