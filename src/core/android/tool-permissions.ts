import type { Workspace } from '@shared/types'
import type { AritsiaBridge } from '@shared/bridge-types'
import { nativeTransfer, invokeNative, type NativeHttpResponse } from '../native-protocol'
import type { GeneratedImageContext } from '../generated-image-tools'
import { confirmOperation } from '../review-gate'
import { hasMarkdownInput } from '../markdown-input'
import { taskFor, hasLateDecision } from '../task-run'
import { evaluateToolAuthorization } from '@shared/capability-policy'
import { taskLimits } from '@shared/task-limits'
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
  { emitText }: Tasks,
  audit: ToolAudit,
  callId: string,
  files: GeneratedImageContext,
  loadWorkspaces: AritsiaBridge['workspace']['list']
): Promise<void> {
  const officeTool = isOfficeAgentTool(toolName)
  const savesGeneratedImage = toolName === 'copy_generated_image_to_workspace'
  const usesWorkspaceImage = toolName === 'generate_image'
  if (!officeTool && !savesGeneratedImage && !usesWorkspaceImage) return

  const externalInput = ctx.officeContentRead || hasMarkdownInput(ctx.history)
  const decision = evaluateToolAuthorization({
    toolName,
    controlMode: ctx.controlMode,
    allowedBuiltInTools: allowed,
    isMcpTool: false,
    taintedByUntrustedData: externalInput || (ctx.officeAttachmentHistory || ctx.history).some(
      (item) => item.attachments?.some((attachment) => attachment.kind === 'office')
    ),
    dryRunHighRiskTools: ctx.settings.dryRunHighRiskTools,
    twoPhaseWorkspaceWrites: ctx.settings.twoPhaseWorkspaceWrites,
    budgetLimits: taskFor(ctx.signal) ? undefined : taskLimits(ctx.settings.budgetLimits, ws?.budgetLimits),
    toolCallsThisTurn: ctx.protectedToolCallsThisTurn || 0,
    generatedImagesThisTurn: ctx.generatedCountThisTurn
  })
  if (!decision.allowed) {
    audit.blocked = true
    throw new Error(decision.reason || 'Tool operation is not permitted.')
  }
  ctx.protectedToolCallsThisTurn = (ctx.protectedToolCallsThisTurn || 0) + 1
  if (decision.requiresConfirmation || hasLateDecision(ctx.signal, callId)) {
    const approved = await confirmOperation({
      ctx, callId, rawCommand, files, audit, emit: emitText,
      reason: decision.reason, target: { name: toolName, args, externalInput },
      network: ctx.audit, usage: ctx.recordUsage,
      resourceState: async () => {
        const current = (await loadWorkspaces()).find((workspace) => workspace.id === ctx.workspaceId)
        if (current?.primaryFolder !== ws?.primaryFolder) throw new Error('Workspace changed. Request fresh approval.')
        return { root: current?.primaryFolder, imageModel: ctx.imageModel, imageProvider: ctx.imageProviderId, defaults: ctx.imageDefaults }
      },
      send: (request, signal) => nativeTransfer(signal, async (requestId) => {
        const result = await invokeNative<NativeHttpResponse>('http.request', { requestId, method: 'POST', ...request })
        return { status: result.status, text: result.text || '' }
      })
    })
    if (!approved) throw new Error('Tool operation was declined.')
  }
}
