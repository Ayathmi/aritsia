import type { AskQuestionState, Workspace } from '@shared/types'
import { evaluateToolAuthorization } from '@shared/capability-policy'
import { isOfficeAgentTool } from '@shared/agent-tools'
import type { ToolAudit } from '../tool-audit'
import type { Tasks } from './tasks'
import type { ToolArgs, ToolContext } from './tool-context'

export async function authorizeTool(
  toolName: string,
  args: ToolArgs,
  rawCommand: string,
  allowed: string[],
  ctx: ToolContext,
  ws: Workspace | undefined,
  { emitText, notifyAndroid }: Tasks,
  audit: ToolAudit
): Promise<void> {
  const officeTool = isOfficeAgentTool(toolName)
  const savesGeneratedImage = toolName === 'copy_generated_image_to_workspace'
  const usesWorkspaceImage = toolName === 'generate_image' && args.workspace_image_files !== undefined
  if (!officeTool && !savesGeneratedImage && !usesWorkspaceImage) return

  const decision = evaluateToolAuthorization({
    toolName,
    controlMode: ctx.controlMode,
    allowedBuiltInTools: allowed,
    isMcpTool: false,
    taintedByUntrustedData: ctx.officeContentRead || (ctx.officeAttachmentHistory || ctx.history).some(
      (item) => item.attachments?.some((attachment) => attachment.kind === 'office')
    ),
    dryRunHighRiskTools: ctx.settings.dryRunHighRiskTools,
    twoPhaseWorkspaceWrites: ctx.settings.twoPhaseWorkspaceWrites,
    budgetLimits: ws?.budgetLimits || ctx.settings.budgetLimits,
    toolCallsThisTurn: ctx.protectedToolCallsThisTurn || 0,
    generatedImagesThisTurn: ctx.generatedCountThisTurn
  })
  if (!decision.allowed) {
    audit.blocked = true
    throw new Error(decision.reason || 'Tool operation is not permitted.')
  }
  ctx.protectedToolCallsThisTurn = (ctx.protectedToolCallsThisTurn || 0) + 1
  if (decision.requiresConfirmation) {
    const zh = ctx.settings.locale === 'zh_CN'
    const approve = zh ? '允许本次执行' : 'Approve once'
    const operation = officeTool
      ? zh ? '确认办公文档操作' : 'Confirm Office document operation'
      : zh ? '确认图像操作' : 'Confirm image operation'
    const ask: AskQuestionState = {
      kind: 'confirmation',
      askId: `ask_tool_${ctx.sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      question: `${operation}\n${rawCommand}`,
      options: [approve, zh ? '拒绝执行' : 'Deny'],
      status: 'pending',
      createdAt: Date.now()
    }
    const askEvent = {
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      agentId: ctx.agentId,
      itemId: ctx.itemId
    }
    emitText({ ...askEvent, type: 'ask_prompt', ask })
    notifyAndroid(
      zh ? 'Aritsia 需要安全操作确认' : 'Aritsia Security Confirmation',
      toolName, false, ctx.sessionId, ctx.agentId
    )
    const reply = await audit.approval(ask, approve, decision.reason || operation)
    emitText({
      ...askEvent,
      type: 'ask_resolved',
      ask: {
        ...ask,
        status: reply.skipped ? 'skipped' : 'answered',
        answer: reply.skipped ? undefined : reply.answer,
        answeredAt: Date.now()
      }
    })
    if (!reply.approved) throw new Error('Tool operation was declined.')
  }
}
