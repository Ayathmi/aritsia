import { attenuateSubAgentMode } from '@shared/capability-policy'
import { taskLimits } from '@shared/task-limits'
import { shareTask } from '../task-run'
import { activeContextTokens } from '../token-usage'
import type { GeneratedImageItem, SubAgentMode, SubAgentSession, TimelineItem, Workspace } from '@shared/types'
import { requestRelay } from '@shared/model-vendors'
import { canAgentCommunicate, getAgentDepth } from '../pure-engine'
import type { AgentControl } from './agent-control'
import type { ModelRequests } from './model-requests'
import type { SessionStore } from './sessions'
import type { Tasks } from './tasks'
import type { ExecuteTool, ToolArgs, ToolContext, ToolResult } from './tool-context'
import { rejectedToolAudit } from '../tool-audit'

export function createSubAgentTools(
  { loadSessions, mutateSession }: SessionStore,
  { appendTraceEvent, stopSubAgent }: AgentControl,
  { emitText, subAgentControllers, followParent }: Tasks,
  requestText: ModelRequests['requestText']
) {
  const spawn = async (
    args: ToolArgs,
    ctx: ToolContext,
    ws: Workspace | undefined,
    executeTool: ExecuteTool
  ): Promise<ToolResult> => {
    const title = String(args.title || 'SubAgent').trim()
    const role = String(args.role || 'Specialist').trim()
    const mode: SubAgentMode = args.mode === 'continuable' ? 'continuable' : 'instant'
    const taskPrompt = String(args.task || '').trim()
    if (!taskPrompt) throw new Error('task is required')

    const map = await loadSessions()
    const root = map.get(ctx.sessionId)
    if (!root) throw new Error('Root session not found')
    const depth = getAgentDepth(ctx.agentId, ctx.sessionId, root.subAgents || [])
    if (depth >= 4) throw new Error('Maximum SubAgent nesting depth (4) reached.')

    const now = Date.now()
    const subId = 'sub_' + crypto.randomUUID()
    const requestId = 'subreq_' + subId
    const userItem: TimelineItem = {
      id: 'msg_su_' + subId,
      role: 'user',
      mode: 'text',
      createdAt: now,
      content: taskPrompt
    }
    const assistantItemId = 'msg_sa_' + subId
    const assistantPlaceholder: TimelineItem = {
      id: assistantItemId,
      role: 'assistant',
      mode: 'text',
      createdAt: now + 1,
      model: ctx.textModel,
      relayVendor: requestRelay(ctx.settings, 'text', ctx.textProviderId),
      content: '',
      reasoning: '',
      blocks: [],
      isStreaming: true
    }
    const sub: SubAgentSession = {
      id: subId,
      rootSessionId: ctx.sessionId,
      parentId: ctx.agentId,
      workspaceId: ctx.workspaceId,
      title,
      role,
      mode,
      status: 'running',
      activationCount: 1,
      selectedTextProviderId: ctx.textProviderId,
      selectedTextModel: ctx.textModel,
      selectedImageProviderId: ctx.imageProviderId,
      selectedImageModel: ctx.imageModel,
      contextUsedTokens: 0,
      createdAt: now,
      updatedAt: now,
      items: [userItem, assistantPlaceholder]
    }

    ctx.signal.throwIfAborted()
    const subCtrl = new AbortController()
    const unlinkNotices = followParent(requestId, ctx.requestId)
    shareTask(ctx.signal, subCtrl.signal)
    subAgentControllers.set(subId, subCtrl)
    const onParentAbort = () => subCtrl.abort()
    ctx.signal.addEventListener('abort', onParentAbort, { once: true })

    let created = false
    try {
      const saved = await mutateSession(ctx.sessionId, (current) => {
        subCtrl.signal.throwIfAborted()
        const existing = current.subAgents || []
        if (existing.filter(s => s.status === 'running').length >= 6) {
          throw new Error('Maximum concurrent SubAgents (6) reached.')
        }
        return { ...current, subAgents: [...existing, sub] }
      })
      if (!saved) throw new Error('Root session no longer exists')
      created = true
      emitText({ requestId, sessionId: ctx.sessionId, agentId: subId, itemId: '',
        type: 'subagent_updated', subAgent: sub })
      await appendTraceEvent(ctx.sessionId, {
        id: 'tr_edge_' + subId, kind: 'edge', fromAgentId: ctx.agentId, toAgentId: subId,
        edgeType: 'spawn', timestamp: now, label: `Spawn ${title} (${mode})`, detail: taskPrompt
      })
      subCtrl.signal.throwIfAborted()
      const childHistory = [userItem]
      const childToolCtx = {
        ...ctx,
        controlMode: attenuateSubAgentMode(ctx.controlMode, mode),
        requestId,
        agentId: subId,
        itemId: assistantItemId,
        history: childHistory,
        officeAttachmentHistory: childHistory,
        generatedImages: new Map<string, GeneratedImageItem>(),
        signal: subCtrl.signal,
        generatedCountThisTurn: 0,
        protectedToolCallsThisTurn: 0,
        officeContentRead: ctx.officeContentRead
      }
      const outcome = await requestText({
        requestId: childToolCtx.requestId,
        sessionId: ctx.sessionId,
        agentId: subId,
        itemId: assistantItemId,
        settings: ctx.settings,
        providerId: ctx.textProviderId,
        model: ctx.textModel,
        controlMode: childToolCtx.controlMode,
        allowSubAgents: mode !== 'instant' && depth + 1 < 4,
        maxToolCalls: taskLimits(ctx.settings.budgetLimits, ws?.budgetLimits).maxToolCallsPerTask,
        systemPromptOverride: `You are SubAgent "${title}" (${role}). Complete your parent agent's task clearly and concisely.`,
        history: childHistory,
        generatedDir: ctx.generatedDir,
        generatedImages: childToolCtx.generatedImages,
        signal: subCtrl.signal,
        emit: (ev) => emitText({ ...ev, agentId: subId }),
        onTrace: (tr) => void appendTraceEvent(ctx.sessionId, tr),
        onToolRejected: rejectedToolAudit(childToolCtx, ctx.logAudit),
        executeTool: (cId, tName, rArgs) => executeTool(cId, tName, rArgs, childToolCtx)
      })

      subCtrl.signal.throwIfAborted()
      const freshRoot = await mutateSession(ctx.sessionId, (current) => ({
        ...current,
        subAgents: current.subAgents?.map(x => x.id !== subId || x.status !== 'running' ? x : {
          ...x, status: 'completed', updatedAt: Date.now(),
          contextUsedTokens: activeContextTokens(outcome.usage) ?? x.contextUsedTokens,
          items: x.items.map(item => item.id !== assistantItemId ? item : {
            ...item, content: outcome.text, reasoning: outcome.reasoning,
            images: [...childToolCtx.generatedImages.values()],
            isStreaming: false, isReasoningActive: false, usage: outcome.usage
          })
        })
      }))
      if (freshRoot) {
        emitText({
          requestId,
          sessionId: ctx.sessionId,
          agentId: subId,
          itemId: assistantItemId,
          type: 'done',
          usage: outcome.usage,
          tokensPerSecond: outcome.usage.tokensPerSecond
        })
      }
      await appendTraceEvent(ctx.sessionId, {
        id: 'tr_ret_' + subId,
        kind: 'edge',
        fromAgentId: subId,
        toAgentId: ctx.agentId,
        edgeType: 'result_return',
        timestamp: Date.now(),
        label: `${title} → Result`,
        detail: outcome.text.slice(0, 4000)
      })
      return {
        ok: true,
        summary: `SubAgent "${title}" completed`,
        payload: { ok: true, subagent_id: subId, mode, reply: outcome.text }
      }
    } catch (error) {
      if (created) {
        const aborted = subCtrl.signal.aborted
        const message = aborted ? 'ABORTED' : error instanceof Error ? error.message : String(error)
        await mutateSession(ctx.sessionId, current => ({
          ...current,
          subAgents: current.subAgents?.map(s => s.id !== subId || s.status !== 'running' ? s : {
            ...s, status: aborted ? 'stopped' : 'error', updatedAt: Date.now(),
            items: s.items.map(i => i.id === assistantItemId ? {
              ...i, error: aborted ? undefined : message, isStreaming: false, isReasoningActive: false
            } : i)
          })
        }))
        emitText({ requestId, sessionId: ctx.sessionId, agentId: subId, itemId: assistantItemId,
          type: 'error', error: message })
      }
      throw error
    } finally {
      unlinkNotices()
      subAgentControllers.delete(subId)
      ctx.signal.removeEventListener('abort', onParentAbort)
    }
  }

  const message = async (args: ToolArgs, ctx: ToolContext): Promise<ToolResult> => {
    const targetId = String(args.target_agent_id || '').trim()
    const msgText = String(args.message || '').trim()
    const root = (await loadSessions()).get(ctx.sessionId)
    if (!root) throw new Error('Root session not found')
    const check = canAgentCommunicate(ctx.agentId, targetId, ctx.sessionId, root.subAgents || [])
    if (!check.allowed) throw new Error(check.reason || 'Hierarchy violation')

    await appendTraceEvent(ctx.sessionId, {
      id: 'tr_msg_' + crypto.randomUUID(),
      kind: 'edge',
      fromAgentId: ctx.agentId,
      toAgentId: targetId,
      edgeType: 'message',
      timestamp: Date.now(),
      label: `Message (${check.relation})`,
      detail: msgText
    })
    return {
      ok: true,
      summary: `Messaged ${targetId}`,
      payload: { ok: true, delivered: true, relation: check.relation }
    }
  }

  const stop = async (args: ToolArgs, ctx: ToolContext): Promise<ToolResult> => {
    const targetId = String(args.target_agent_id || '').trim()
    const reason = String(args.reason || '').trim() || undefined
    const root = (await loadSessions()).get(ctx.sessionId)
    if (!root) throw new Error('Root session not found')
    const check = canAgentCommunicate(ctx.agentId, targetId, ctx.sessionId, root.subAgents || [])
    if (!check.allowed || check.relation !== 'child') {
      throw new Error('Can only stop direct child SubAgents.')
    }
    const stopped = await stopSubAgent(ctx.sessionId, targetId, ctx.agentId, reason)
    return {
      ok: true,
      summary: stopped.ok ? `Stopped ${targetId}` : stopped.error || 'Stop failed',
      payload: { ok: stopped.ok, error: stopped.error }
    }
  }

  return { spawn, message, stop }
}

export type SubAgentTools = ReturnType<typeof createSubAgentTools>
