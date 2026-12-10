import type {
  Session,
  SubAgentMode,
  SubAgentSession,
  TextStreamEvent,
  TimelineItem,
  TraceEvent
} from '@shared/types'
import type { StorageManager } from './storage'

export interface TrayAgentTreeEntry {
  sessionId: string
  agentId: string | null
  title: string
  label: string
  isRunning: boolean
  depth: number
}

/**
 * Builds a flat-order visual tree of all currently running agents (Root sessions + nested SubAgents)
 * for the system tray context menu so every running Agent is a clickable item and children expand as a tree.
 */
export function buildRunningAgentTreeItems(
  sessions: Session[],
  runningAgentIds: ReadonlySet<string>,
  locale: 'zh_CN' | 'en_US' = 'zh_CN'
): TrayAgentTreeEntry[] {
  const entries: TrayAgentTreeEntry[] = []

  const truncate = (text: string, max = 32) => {
    const clean = (text || '').trim() || 'Untitled'
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
  }

  for (const session of sessions) {
    const subs = session.subAgents || []
    const byParent = new Map<string, SubAgentSession[]>()
    for (const sub of subs) {
      const p = sub.parentId || session.id
      const arr = byParent.get(p) || []
      arr.push(sub)
      byParent.set(p, arr)
    }
    for (const arr of byParent.values()) {
      arr.sort((a, b) => a.createdAt - b.createdAt)
    }

    const activeSubMemo = new Map<string, boolean>()
    const isSubOrDescRunning = (sub: SubAgentSession): boolean => {
      if (activeSubMemo.has(sub.id)) return activeSubMemo.get(sub.id)!
      let active = runningAgentIds.has(sub.id) || sub.status === 'running'
      if (!active) {
        for (const child of byParent.get(sub.id) || []) {
          if (isSubOrDescRunning(child)) {
            active = true
            break
          }
        }
      }
      activeSubMemo.set(sub.id, active)
      return active
    }

    const rootRunning = runningAgentIds.has(session.id)
    const activeTopChildren = (byParent.get(session.id) || []).filter(isSubOrDescRunning)
    if (!rootRunning && activeTopChildren.length === 0) continue

    entries.push({
      sessionId: session.id,
      agentId: null,
      title: session.title,
      label: `${rootRunning ? '●' : '○'} ${truncate(session.title)}`,
      isRunning: rootRunning,
      depth: 0
    })

    const visitChildren = (parentId: string, prefix: string, depth: number) => {
      const activeKids = (byParent.get(parentId) || []).filter(isSubOrDescRunning)
      activeKids.forEach((child, idx) => {
        const isLast = idx === activeKids.length - 1
        const branch = isLast ? '└─ ' : '├─ '
        const childRunning = runningAgentIds.has(child.id) || child.status === 'running'
        const modeTag =
          child.mode === 'continuable'
            ? locale === 'zh_CN'
              ? '持续性'
              : 'cont'
            : locale === 'zh_CN'
              ? '一次性'
              : 'inst'
        entries.push({
          sessionId: session.id,
          agentId: child.id,
          title: child.title,
          label: `${prefix}${branch}${childRunning ? '●' : '○'} ${truncate(child.title, 24)} (${modeTag})`,
          isRunning: childRunning,
          depth
        })
        const nextPrefix = `${prefix}${isLast ? '   ' : '│  '}`
        visitChildren(child.id, nextPrefix, depth + 1)
      })
    }

    visitChildren(session.id, '  ', 1)
  }

  return entries
}

/**
 * Item #8 strict hierarchy rule:
 * An agent (root session or SubAgent) can ONLY communicate with (or start/stop):
 * 1) its direct parent (`parentId`), OR
 * 2) its direct children (`child.parentId === callerId`).
 * Siblings, cousins, grandparents, and grandchildren are strictly rejected.
 */
export function canAgentCommunicate(
  callerId: string,
  targetId: string,
  rootSessionId: string,
  subAgents: SubAgentSession[]
): { allowed: boolean; relation: 'parent' | 'child' | 'none'; reason?: string } {
  if (!callerId || !targetId || callerId === targetId) {
    return { allowed: false, relation: 'none', reason: 'Cannot message self or empty agent ID.' }
  }

  const targetSub = subAgents.find((s) => s.id === targetId)
  // Direct child check
  if (targetSub && targetSub.parentId === callerId) {
    return { allowed: true, relation: 'child' }
  }

  // Direct parent check (caller must be a SubAgent whose parentId === targetId)
  if (callerId !== rootSessionId) {
    const callerSub = subAgents.find((s) => s.id === callerId)
    if (callerSub && callerSub.parentId === targetId) {
      return { allowed: true, relation: 'parent' }
    }
  }

  return {
    allowed: false,
    relation: 'none',
    reason: `Hierarchy violation: agent "${callerId}" may only communicate with its direct parent or direct children (denied target "${targetId}").`
  }
}

export function getAgentDepth(
  agentId: string,
  rootSessionId: string,
  subAgents: SubAgentSession[]
): number {
  let depth = 0
  let cur = agentId
  const visited = new Set<string>()
  while (cur && cur !== rootSessionId && !visited.has(cur)) {
    visited.add(cur)
    const found = subAgents.find((s) => s.id === cur)
    if (!found) break
    depth++
    cur = found.parentId
  }
  return depth
}

export class SubAgentManager {
  private runningControllers = new Map<string, AbortController>()
  private runningRequestCounts = new Map<string, number>()
  private controllerTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private maxConcurrentSubAgents = 6
  private subAgentTimeoutMs = 10 * 60 * 1000 // 10 minutes default reclamation timeout

  constructor(
    private storage: StorageManager,
    private emitEvent: (ev: TextStreamEvent) => void,
    private onRunningChange?: () => void
  ) {}

  public markAgentRunning(agentId: string): void {
    const prev = this.runningRequestCounts.get(agentId) || 0
    this.runningRequestCounts.set(agentId, prev + 1)
    this.onRunningChange?.()
  }

  public unmarkAgentRunning(agentId: string): void {
    const prev = this.runningRequestCounts.get(agentId) || 0
    if (prev <= 1) {
      this.runningRequestCounts.delete(agentId)
    } else {
      this.runningRequestCounts.set(agentId, prev - 1)
    }
    this.onRunningChange?.()
  }

  public getRunningAgentIds(): Set<string> {
    const ids = new Set<string>()
    for (const id of this.runningControllers.keys()) ids.add(id)
    for (const [id, count] of this.runningRequestCounts.entries()) {
      if (count > 0) ids.add(id)
    }
    return ids
  }

  public registerController(agentId: string, ctrl: AbortController, timeoutMs?: number): void {
    this.runningControllers.set(agentId, ctrl)
    const oldTimer = this.controllerTimers.get(agentId)
    if (oldTimer) clearTimeout(oldTimer)
    const effectiveTimeout = Math.max(30_000, timeoutMs ?? this.subAgentTimeoutMs)
    const timer = setTimeout(() => {
      if (this.runningControllers.get(agentId) === ctrl) {
        try {
          ctrl.abort()
        } catch {
          // ignore
        }
        this.runningControllers.delete(agentId)
        this.controllerTimers.delete(agentId)
        this.onRunningChange?.()
      }
    }, effectiveTimeout)
    this.controllerTimers.set(agentId, timer)
    this.onRunningChange?.()
  }

  public clearController(agentId: string, ctrl?: AbortController): void {
    if (!ctrl || this.runningControllers.get(agentId) === ctrl) {
      this.runningControllers.delete(agentId)
      const timer = this.controllerTimers.get(agentId)
      if (timer) {
        clearTimeout(timer)
        this.controllerTimers.delete(agentId)
      }
      this.onRunningChange?.()
    }
  }

  /** F17: Aggregate results across all SubAgents in a session */
  public aggregateSubAgentResults(rootSessionId: string): Array<{
    id: string
    title: string
    role: string
    status: SubAgentSession['status']
    latestSummary: string
  }> {
    const root = this.storage.getSession(rootSessionId)
    if (!root) return []
    return (root.subAgents || []).map((sub) => {
      const lastAssistant = [...(sub.items || [])]
        .reverse()
        .find((it) => it.role === 'assistant' && it.content.trim())
      return {
        id: sub.id,
        title: sub.title,
        role: sub.role,
        status: sub.status,
        latestSummary: (lastAssistant?.content || '').trim().slice(0, 600)
      }
    })
  }

  public isRunning(agentId: string): boolean {
    return this.runningControllers.has(agentId)
  }

  public appendTraceEvent(rootSessionId: string, event: TraceEvent): void {
    const sess = this.storage.getSession(rootSessionId)
    if (sess) {
      const nextEvents = [...(sess.traceEvents || []), event]
      this.storage.saveSession({ ...sess, traceEvents: nextEvents })
    }
    this.emitEvent({
      requestId: `trace_${Date.now()}`,
      sessionId: rootSessionId,
      itemId: '',
      type: 'trace_event',
      traceEvent: event
    })
  }

  public createSubAgentRecord(params: {
    rootSessionId: string
    parentId: string
    title: string
    role: string
    mode: SubAgentMode
    model?: string
    providerId?: string
  }): SubAgentSession {
    const root = this.storage.getSession(params.rootSessionId)
    if (!root) throw new Error(`Root session not found: ${params.rootSessionId}`)

    const depth = getAgentDepth(params.parentId, params.rootSessionId, root.subAgents || [])
    if (depth >= 4) {
      throw new Error('Maximum SubAgent nesting depth (4) reached.')
    }
    const activeSubs = (root.subAgents || []).filter((s) => s.status === 'running').length
    if (activeSubs >= this.maxConcurrentSubAgents) {
      throw new Error(
        `Maximum concurrent SubAgents (${this.maxConcurrentSubAgents}) reached. Wait for an active SubAgent to finish or stop one first.`
      )
    }

    const now = Date.now()
    const sub: SubAgentSession = {
      id: `sub_${now}_${Math.random().toString(36).slice(2, 6)}`,
      rootSessionId: params.rootSessionId,
      parentId: params.parentId,
      workspaceId: root.workspaceId,
      title: params.title.trim() || 'SubAgent',
      role: params.role.trim() || 'Assistant',
      mode: params.mode,
      status: 'running',
      activationCount: 1,
      selectedTextProviderId: params.providerId || root.selectedTextProviderId,
      selectedTextModel: params.model || root.selectedTextModel,
      selectedImageProviderId: root.selectedImageProviderId,
      selectedImageModel: root.selectedImageModel,
      selectedReasoningEffort: root.selectedReasoningEffort,
      contextUsedTokens: 0,
      createdAt: now,
      updatedAt: now,
      items: []
    }

    const updatedRoot = {
      ...root,
      subAgents: [...(root.subAgents || []), sub]
    }
    this.storage.saveSession(updatedRoot)

    this.emitEvent({
      requestId: `sub_create_${now}`,
      sessionId: params.rootSessionId,
      agentId: sub.id,
      itemId: '',
      type: 'subagent_updated',
      subAgent: sub
    })
    this.onRunningChange?.()

    this.appendTraceEvent(params.rootSessionId, {
      id: `tr_edge_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'edge',
      fromAgentId: params.parentId,
      toAgentId: sub.id,
      edgeType: 'spawn',
      timestamp: now,
      label: `Spawn ${sub.title} (${sub.mode})`,
      detail: `Role: ${sub.role}`
    })

    this.appendTraceEvent(params.rootSessionId, {
      id: `tr_pt_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'point',
      agentId: sub.id,
      pointType: 'agent_start',
      timestamp: now,
      label: `${sub.title} started`
    })

    return sub
  }

  public updateSubAgent(
    rootSessionId: string,
    subAgentId: string,
    updater: (prev: SubAgentSession) => SubAgentSession
  ): SubAgentSession | null {
    const root = this.storage.getSession(rootSessionId)
    if (!root) return null
    const existing = (root.subAgents || []).find((s) => s.id === subAgentId)
    if (!existing) return null
    const updated = updater({ ...existing, updatedAt: Date.now() })
    const nextSubs = (root.subAgents || []).map((s) => (s.id === subAgentId ? updated : s))
    this.storage.saveSession({ ...root, subAgents: nextSubs })
    this.emitEvent({
      requestId: `sub_upd_${Date.now()}`,
      sessionId: rootSessionId,
      agentId: subAgentId,
      itemId: '',
      type: 'subagent_updated',
      subAgent: updated
    })
    this.onRunningChange?.()
    return updated
  }

  /**
   * Stops a SubAgent (and any running descendants) and sends an explicit stop notification
   * message back to its parent/launcher per modify_5.md Item #8.
   */
  public stopSubAgent(
    rootSessionId: string,
    targetAgentId: string,
    stoppedBy: string,
    reason?: string
  ): { ok: boolean; error?: string; subAgent?: SubAgentSession } {
    const root = this.storage.getSession(rootSessionId)
    if (!root) return { ok: false, error: 'Root session not found' }
    const subs = root.subAgents || []
    const target = subs.find((s) => s.id === targetAgentId)
    if (!target) return { ok: false, error: `SubAgent not found: ${targetAgentId}` }

    // Recursively stop running direct children first
    const directChildren = subs.filter((s) => s.parentId === targetAgentId)
    for (const child of directChildren) {
      if (this.isRunning(child.id) || child.status === 'running') {
        this.stopSubAgent(rootSessionId, child.id, targetAgentId, 'Parent SubAgent stopped')
      }
    }

    // Abort target controller
    const ctrl = this.runningControllers.get(targetAgentId)
    if (ctrl) {
      ctrl.abort()
      this.runningControllers.delete(targetAgentId)
    }

    const now = Date.now()
    const freshRoot = this.storage.getSession(rootSessionId) || root
    const freshSubs = (freshRoot.subAgents || []).map((s) =>
      s.id === targetAgentId
        ? {
            ...s,
            status: 'stopped' as const,
            updatedAt: now,
            items: s.items.map((it) => ({ ...it, isStreaming: false, isReasoningActive: false }))
          }
        : s
    )
    const stoppedSub = freshSubs.find((s) => s.id === targetAgentId)!

    // Send mandatory stop notification message to parent/launcher!
    const noticeText = reason
      ? `[SubAgent Stopped] "${target.title}" (${target.id}) was stopped by ${stoppedBy}. Reason: ${reason}`
      : `[SubAgent Stopped] "${target.title}" (${target.id}) was manually stopped.`

    const notifyItem: TimelineItem = {
      id: `msg_sys_stop_${now}_${Math.random().toString(36).slice(2, 5)}`,
      role: 'system',
      mode: 'text',
      createdAt: now,
      content: noticeText
    }

    let nextRootItems = freshRoot.items
    let nextSubsWithNotice = freshSubs
    if (target.parentId === rootSessionId) {
      nextRootItems = [...freshRoot.items, notifyItem]
    } else {
      nextSubsWithNotice = freshSubs.map((s) =>
        s.id === target.parentId ? { ...s, items: [...s.items, notifyItem], updatedAt: now } : s
      )
    }

    this.storage.saveSession({
      ...freshRoot,
      items: nextRootItems,
      subAgents: nextSubsWithNotice
    })

    // Emit updated target SubAgent
    this.emitEvent({
      requestId: `sub_stop_${now}`,
      sessionId: rootSessionId,
      agentId: targetAgentId,
      itemId: '',
      type: 'subagent_updated',
      subAgent: stoppedSub
    })
    this.onRunningChange?.()

    // If parent is also a SubAgent, emit updated parent too
    if (target.parentId !== rootSessionId) {
      const updatedParent = nextSubsWithNotice.find((s) => s.id === target.parentId)
      if (updatedParent) {
        this.emitEvent({
          requestId: `sub_parent_notify_${now}`,
          sessionId: rootSessionId,
          agentId: updatedParent.id,
          itemId: '',
          type: 'subagent_updated',
          subAgent: updatedParent
        })
      }
    }

    // Record Trace point + stop_notify Bézier edge to parent!
    this.appendTraceEvent(rootSessionId, {
      id: `tr_stop_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'point',
      agentId: targetAgentId,
      pointType: 'agent_stop',
      timestamp: now,
      label: `Stopped: ${target.title}`,
      detail: reason || 'Manually stopped'
    })
    this.appendTraceEvent(rootSessionId, {
      id: `tr_stop_edge_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'edge',
      fromAgentId: targetAgentId,
      toAgentId: target.parentId,
      edgeType: 'stop_notify',
      timestamp: now,
      label: `Stop notified → parent`,
      detail: noticeText
    })

    return { ok: true, subAgent: stoppedSub }
  }
}
