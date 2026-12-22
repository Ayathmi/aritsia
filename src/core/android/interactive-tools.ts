import type { AskQuestionState } from '@shared/types'
import { waitForUserAsk } from '../pure-engine'
import type { AgentControl } from './agent-control'
import type { Tasks } from './tasks'
import type { ToolArgs, ToolContext, ToolResult } from './tool-context'

export function prepareImagePrompt(args: ToolArgs, ctx: ToolContext, emitText: Tasks['emitText']): ToolResult {
  const prompt = String(args.prompt || '').trim()
  if (!prompt) throw new Error('prompt cannot be empty')
  emitText({
    requestId: ctx.requestId,
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    itemId: ctx.itemId,
    type: 'fill_image_prompt',
    filledPrompt: {
      prompt,
      size: typeof args.size === 'string' ? args.size : undefined,
      quality: args.quality as 'auto' | 'low' | 'medium' | 'high' | undefined,
      background: args.background as 'auto' | 'transparent' | 'opaque' | undefined,
      n: typeof args.n === 'number' ? Math.max(1, Math.min(10, Math.round(args.n))) : undefined
    }
  })
  return { ok: true, summary: 'Prompt filled', payload: { ok: true, filled: true } }
}

export function setIterationGoal(args: ToolArgs, ctx: ToolContext, emitText: Tasks['emitText']): ToolResult {
  const title = String(args.title || '').trim() || 'Iterative Art Goal'
  const criteria = Array.isArray(args.criteria)
    ? args.criteria.map((c) => String(c).trim()).filter(Boolean)
    : []
  const nextGoal = {
    title,
    criteria,
    status: 'active' as const,
    currentRound: ctx.currentGoal?.currentRound || 0,
    updatedAt: Date.now()
  }
  ctx.currentGoal = nextGoal
  emitText({
    requestId: ctx.requestId,
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    itemId: ctx.itemId,
    type: 'goal_updated',
    goal: nextGoal
  })
  return { ok: true, summary: title, payload: { ok: true, goal: nextGoal } }
}

export async function askUser(
  args: ToolArgs,
  ctx: ToolContext,
  { emitText, notifyAndroid }: Tasks,
  appendTraceEvent: AgentControl['appendTraceEvent']
): Promise<ToolResult> {
  const question = String(args.question || '').trim()
  if (!question) throw new Error('question is required')
  const options = Array.isArray(args.options)
    ? args.options.map((o) => String(o).trim()).filter(Boolean)
    : []
  const askId = `ask_${ctx.sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
  const askObj: AskQuestionState = {
    askId,
    question,
    options,
    status: 'pending',
    createdAt: Date.now()
  }
  emitText({
    requestId: ctx.requestId,
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    itemId: ctx.itemId,
    type: 'ask_prompt',
    ask: askObj
  })
  await appendTraceEvent(ctx.sessionId, {
    id: `tr_ask_${Date.now()}`,
    kind: 'point',
    agentId: ctx.agentId,
    pointType: 'ask_prompt',
    timestamp: Date.now(),
    label: 'Ask User',
    detail: question
  })
  notifyAndroid(
    ctx.settings.locale === 'zh_CN' ? 'Aritsia 需要你的回答' : 'Aritsia has a question',
    question.slice(0, 120),
    false,
    ctx.sessionId,
    ctx.agentId === ctx.sessionId ? null : ctx.agentId
  )
  const reply = await waitForUserAsk(askObj, ctx.signal)
  const resolvedAsk: AskQuestionState = {
    ...askObj,
    status: reply.skipped ? 'skipped' : 'answered',
    answer: reply.skipped ? undefined : reply.answer,
    answeredAt: Date.now()
  }
  emitText({
    requestId: ctx.requestId,
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    itemId: ctx.itemId,
    type: 'ask_resolved',
    ask: resolvedAsk
  })
  await appendTraceEvent(ctx.sessionId, {
    id: `tr_askr_${Date.now()}`,
    kind: 'point',
    agentId: ctx.agentId,
    pointType: 'ask_reply',
    timestamp: Date.now(),
    label: reply.skipped ? 'Ask Skipped' : 'Ask Answered',
    detail: reply.skipped ? 'User skipped' : reply.answer
  })
  return {
    ok: true,
    summary: reply.skipped ? 'Skipped by user' : `Answered: ${reply.answer.slice(0, 60)}`,
    payload: { ok: true, skipped: reply.skipped, answer: reply.answer }
  }
}
