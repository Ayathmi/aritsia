import type { Session, SubAgentSession, TimelineItem } from './types'

// Only the active path is in owner.items. Each hidden alternative owns its
// suffix, including any later turns. The shared prefix is never duplicated.
interface AnswerTail {
  items: TimelineItem[]
  contextUsedTokens: number
  tasks?: Session['agentTasks']
  root?: Pick<Session, 'stage' | 'status' | 'hasError' | 'lastResponseId' | 'iterationGoal' | 'primaryPsdPath'>
  agentStatus?: SubAgentSession['status']
}

export interface AnswerChoices {
  selected: number
  others: AnswerTail[]
}

export type AnswerVersions = Record<string, AnswerChoices>
type Owner = Session | SubAgentSession

export function* hiddenAnswers(owner: Pick<Owner, 'answerVersions'>) {
  for (const group of Object.values(owner.answerVersions ?? {})) yield* group.others
}

/** Billing includes answers that are no longer in the current prompt. */
export function* allAnswerItems(owner: Pick<Owner, 'items' | 'answerVersions'>): Iterable<TimelineItem> {
  const seen = new Set<string>()
  for (const section of [owner, ...hiddenAnswers(owner)]) {
    for (const item of section.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      yield item
    }
  }
}

export function lastSentMessage(items: TimelineItem[]): TimelineItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.role === 'user') {
      // Messages injected by a parent agent cannot be edited by the user.
      if (/^msg_(sub_u|su)_/.test(item.id)) return
      return item
    }
    if (item.role !== 'image_result' || !item.imageParams) continue
    if (item.imageOrigin === 'user') return item
    if (item.imageOrigin === 'tool') continue
    // Before explicit provenance, desktop gave tool results a dedicated ID.
    // Android used the same ID format but carried the text request's receipt.
    const requestId = item.images?.[0]?.receipt?.requestId
    if (!item.id.startsWith('msg_img_agent_') && (!requestId || requestId.startsWith('req_img_'))) return item
  }
}

/** An edit creates an empty slot for the regular send path to fill. Switching
 * restores the saved output directly, without replaying any model or tool. */
export function changeAnswer(
  session: Session, owner: Owner, itemId: string, target: { edit: string } | { select: number }
): Session | undefined {
  const at = owner.items.findIndex(it => it.id === itemId)
  if (at < 0 || owner.items.some(it => it.isStreaming)) return
  const current = owner.answerVersions?.[itemId]
  if ('edit' in target) {
    if (lastSentMessage(owner.items)?.id !== itemId) return
  } else if (!current || !Number.isInteger(target.select) || target.select < 0 ||
      target.select > current.others.length || target.select === current.selected) return

  const tail = owner.items.slice(at)
  const ids = new Set(tail.map(item => item.id))
  const tasks = session.agentTasks?.filter(task => task.agentId === owner.id && ids.has(task.userItemId))
  if (tasks?.some(task => task.status === 'running')) return
  const others = [...(current?.others ?? [])]
  const child = 'rootSessionId' in owner
  others.splice(current?.selected ?? 0, 0, {
    items: tail, contextUsedTokens: owner.contextUsedTokens, tasks,
    agentStatus: child ? owner.status : undefined,
    root: child ? undefined : {
      stage: session.stage, status: session.status, hasError: session.hasError,
      lastResponseId: session.lastResponseId, iterationGoal: session.iterationGoal, primaryPsdPath: session.primaryPsdPath
    }
  })
  const selected = 'select' in target ? target.select : others.length
  const restored = others.splice(selected, 1)[0]
  const nextId = 'edit' in target ? target.edit : restored.items[0].id
  const answerVersions = { ...owner.answerVersions }
  delete answerVersions[itemId]
  answerVersions[nextId] = { selected, others }

  const agentTasks = [...(restored?.tasks ?? []), ...(session.agentTasks ?? []).filter(task => !tasks?.includes(task))]
  const imageEdit = 'edit' in target && tail[0].role === 'image_result'
  const path = {
    answerVersions, items: owner.items.slice(0, at).concat(restored?.items ?? []),
    updatedAt: Date.now(), contextUsedTokens: imageEdit ? owner.contextUsedTokens : restored?.contextUsedTokens ?? 0
  }
  if (child) return {
    ...session, agentTasks, updatedAt: path.updatedAt,
    subAgents: session.subAgents?.map(sub => sub.id === owner.id
      ? { ...sub, ...path, status: restored?.agentStatus ?? sub.status } : sub)
  }
  // Missing optional keys after a JSON round trip mean "none" for this path.
  const root = restored?.root
  return { ...session, ...path, agentTasks, ...root, lastResponseId: imageEdit ? session.lastResponseId : root?.lastResponseId,
    iterationGoal: root ? root.iterationGoal : session.iterationGoal,
    primaryPsdPath: root ? root.primaryPsdPath : session.primaryPsdPath }
}
