import type { ReviewResult } from './assisted-review'
import { CONTROL_MODE_ORDER, parseToolArguments } from '@shared/agent-tools'
import type { ModeApproval } from '@shared/bridge-types'
import type { AskQuestionState, AuditLogEntry, ControlMode } from '@shared/types'
import { registerApproval, resolveApproval, taskFor } from './task-run'
import { waitForUserAsk } from './pure-engine'

type Event = Omit<AuditLogEntry, 'id' | 'timestamp' | 'prevHash' | 'hash'>
type ToolResult = { ok: boolean; summary: string; payload: Record<string, unknown> }
type Context = {
  requestId: string
  agentId?: string
  sessionId: string
  controlMode: ControlMode
  signal: AbortSignal
}

export type ToolRejectionHandler = (
  call: { id: string; name: string; arguments: string }, error: string, blocked: boolean
) => Promise<void>

/** Protocol validation and turn budgets can prevent a tool reaching either executor. */
export function rejectedToolAudit(ctx: Context, append: (entry: Event) => unknown): ToolRejectionHandler {
  return async (call, error, blocked) => {
    const audit = new ToolAudit(ctx, call.id, call.name, call.arguments, append)
    audit.blocked = blocked
    await audit.failed(error)
  }
}

/** The renderer reports only the decision. Build the actual entry in the host. */
export function modeApprovalEvent({ from, to, approved, durationMs }: ModeApproval): Event {
  if ((!CONTROL_MODE_ORDER.includes(from) && from !== 'fill_prompt') || !['auto_generate', 'assisted_review', 'accelerate', 'unrestricted'].includes(to) ||
      typeof approved !== 'boolean' || !Number.isSafeInteger(durationMs) || durationMs < 0 || from === to) {
    throw new Error('Invalid control mode confirmation')
  }
  return {
    category: 'approval_request',
    action: 'change_control_mode',
    summary: `${from} → ${to}`,
    outcome: approved ? 'confirmed' : 'blocked',
    durationMs,
    requestBody: JSON.stringify({ from, to }),
    responseBody: JSON.stringify({ approved })
  }
}

/** One instance per invocation, including concurrent tools and child agents. */
export class ToolAudit {
  private readonly started = Date.now()
  private readonly context: Pick<Event, 'requestBody' | 'requestId' | 'detail'>
  private risk?: Pick<Event, 'category' | 'target' | 'detail' | 'action'>
  blocked = false

  constructor(
    private readonly ctx: Context,
    private readonly callId: string,
    private readonly name: string,
    args: string,
    private readonly append: (entry: Event) => unknown
  ) {
    const requestBody = parseToolArguments(args)
      ? args.trim() || '{}'
      : JSON.stringify({ invalidArguments: true, characters: args.length })
    this.context = {
      requestId: ctx.requestId,
      requestBody,
      detail: `agent=${ctx.agentId || ctx.sessionId} · call=${callId} · mode=${ctx.controlMode}`
    }
  }

  /** Preserve existing security classifications without adding a second tool row. */
  classify(category: Event['category'], target?: string, detail?: string, action = this.name) {
    this.risk = { category, target, action, detail: [this.context.detail, detail].filter(Boolean).join('\n') }
    if (category === 'out_of_workspace_blocked') this.blocked = true
  }

  async review(result: ReviewResult, digest: string) {
    await this.append({
      ...this.context, category: 'approval_request', action: 'review_action', target: this.name,
      detail: [this.context.detail, result.providerId, result.model, digest, result.reason, ...result.risks].filter(Boolean).join('\n'),
      summary: [result.model, result.decision, result.reason].join(' · ').slice(0, 500),
      outcome: result.decision === 'approve_once' ? 'confirmed' : 'referred',
      durationMs: result.durationMs, responseBody: JSON.stringify(result)
    })
  }

  async approval(ask: AskQuestionState, approve: string, reason: string, present?: () => void) {
    const event = {
      ...this.context, category: 'approval_request' as const, action: this.name, target: ask.askId,
      detail: `${this.context.detail}\n${reason}`
    }
    const { signal } = this.ctx
    const run = taskFor(signal)
    const previous = registerApproval(this.ctx, this.callId, ask)
    const valid = previous?.reviewDigest && previous.reviewDigest === ask.reviewDigest
    const decision: ReturnType<typeof waitForUserAsk> = valid
      ? Promise.resolve({ answer: approve, skipped: false })
      : waitForUserAsk(ask, signal, run?.timeout)
    if (!valid) present?.()
    const reply = await decision.catch(async (error) => {
      this.blocked = true
      await this.append({
        ...event, outcome: 'blocked', summary: 'Approval interrupted', durationMs: Date.now() - ask.createdAt,
        error: error instanceof Error ? error.message : String(error)
      })
      throw error
    })
    if (reply.deferred) {
      resolveApproval(signal, this.callId, 'waiting')
      await this.append({ ...event, summary: 'Deferred pending user decision', outcome: 'referred',
        durationMs: Date.now() - ask.createdAt, responseBody: JSON.stringify({ executed: false, deferred: true }) })
      throw new Error('Deferred pending user decision')
    }
    const approved = !reply.skipped && reply.answer === approve
    resolveApproval(signal, this.callId, approved ? 'approved' : 'denied')
    this.blocked = !approved
    const summary = reply.skipped ? 'Approval skipped' : approved ? 'User approved' : 'User denied'
    await this.append({
      ...event, summary, outcome: approved ? 'confirmed' : 'blocked', durationMs: Date.now() - ask.createdAt,
      responseBody: JSON.stringify({ approved, skipped: reply.skipped })
    })
    return { ...reply, approved }
  }

  async run<T extends ToolResult>(execute: () => Promise<T>): Promise<T> {
    let result: T
    try {
      result = await execute()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.failed(message)
      throw error
    }
    await this.finish(result)
    return result
  }

  failed(message: string) {
    return this.finish({ ok: false, summary: message, payload: { error: message } })
  }

  private async finish({ ok, summary, payload }: ToolResult) {
    // Do not retain user answers, full documents or untrusted MCP results.
    if (this.name === 'ask_user' && ok) summary = payload.skipped ? 'Question skipped' : 'Question answered'
    if (this.risk?.category === 'mcp_event' && ok) summary = 'MCP tool completed'
    const error = !ok ? (typeof payload.error === 'string' ? payload.error : summary) : undefined
    await this.append({
      ...this.context, category: 'tool_call', action: this.name, ...this.risk,
      durationMs: Date.now() - this.started,
      outcome: !ok && summary.startsWith('Deferred pending user') ? 'referred' :
        this.blocked ? 'blocked' : ok ? 'allowed' : 'error',
      summary: summary.slice(0, 500), error, responseBody: JSON.stringify({ ok, summary })
    })
  }
}
