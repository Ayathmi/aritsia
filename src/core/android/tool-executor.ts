import type { AritsiaBridge } from '@shared/bridge-types'
import { toolOutputLog } from '../request-budget'
import { getAllowedToolNames, isOfficeAgentTool, parseToolArguments } from '@shared/agent-tools'
import type { Workspace } from '@shared/types'
import type { GeneratedImageContext } from '../generated-image-tools'
import type { NativeEnvInfo } from '../native-protocol'
import { ToolAudit } from '../tool-audit'
import type { AgentControl } from './agent-control'
import { callPython, type GetEnv } from './environment'
import { generatedFiles, inspectWorkspace, officeFiles } from './file-tools'
import type { ImageTool } from './image-tool'
import { askUser, prepareImagePrompt, setIterationGoal } from './interactive-tools'
import type { SubAgentTools } from './subagent-tools'
import type { Tasks } from './tasks'
import type { ExecuteTool, ToolArgs, ToolContext, ToolResult } from './tool-context'
import { authorizeTool } from './tool-permissions'

interface ToolServices {
  getEnv: GetEnv
  loadWorkspaces: AritsiaBridge['workspace']['list']
  tasks: Tasks
  appendTraceEvent: AgentControl['appendTraceEvent']
  generateImage: ImageTool
  subAgents: SubAgentTools
}

export function createToolExecutor({
  getEnv, loadWorkspaces, tasks, appendTraceEvent, generateImage, subAgents
}: ToolServices): ExecuteTool {
  const { emitText } = tasks

  const dispatch = async (
    callId: string,
    toolName: string,
    args: ToolArgs,
    ctx: ToolContext,
    ws: Workspace | undefined,
    env: NativeEnvInfo,
    audit: ToolAudit,
    imageContext: GeneratedImageContext
  ): Promise<ToolResult> => {
    if (isOfficeAgentTool(toolName)) return officeFiles(toolName, args, ctx, imageContext, env)
    switch (toolName) {
      case 'list_workspace_files':
      case 'inspect_art_file':
        return inspectWorkspace(toolName, args, ctx, ws, env, audit)
      case 'list_generated_images':
      case 'copy_generated_image_to_workspace':
        return generatedFiles(toolName, args, imageContext)
      case 'prepare_image_prompt':
        return prepareImagePrompt(args, ctx, emitText)
      case 'set_iteration_goal':
        return setIterationGoal(args, ctx, emitText)
      case 'generate_image':
        return generateImage(args, ctx, imageContext, callId)
      case 'ask_user':
        return askUser(args, ctx, tasks, appendTraceEvent, callId)
      case 'spawn_subagent':
        return subAgents.spawn(args, ctx, ws, executeTool)
      case 'message_subagent':
        return subAgents.message(args, ctx)
      case 'stop_subagent':
        return subAgents.stop(args, ctx)
      default:
        throw new Error(`Unsupported Android tool: ${toolName}`)
    }
  }

  const executeTool: ExecuteTool = async (callId, toolName, rawArgs, ctx) => {
    const audit = new ToolAudit(ctx, callId, toolName, rawArgs, ctx.logAudit)
    return audit.run(() => performTool(callId, toolName, rawArgs, ctx, audit))
  }

  const performTool = async (
    callId: string, toolName: string, rawArgs: string, ctx: ToolContext, audit: ToolAudit
  ): Promise<ToolResult> => {
    const allowed = getAllowedToolNames(ctx.controlMode, {
      enableAdobeTools: false,
      enableOfficeTools: ctx.settings.enableOfficeTools === true,
      allowSubAgents: true
    })
    if (!allowed.includes(toolName)) {
      audit.blocked = true
      return {
        ok: false,
        summary: `Blocked: ${toolName}`,
        payload: { ok: false, error: `Tool "${toolName}" is not permitted in mode "${ctx.controlMode}".` }
      }
    }

    const args = parseToolArguments(rawArgs)
    if (!args) {
      return {
        ok: false,
        summary: 'Invalid tool arguments JSON',
        payload: { ok: false, error: 'Invalid JSON arguments' }
      }
    }

    const argsSummary = Object.entries(args)
      .slice(0, 3)
      .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
      .join(', ')
    const rawCommand = `${toolName}(${JSON.stringify(args, null, 2)})`
    const startedAt = Date.now()

    emitText({
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      agentId: ctx.agentId,
      itemId: ctx.itemId,
      type: 'tool_start',
      toolCall: {
        id: callId,
        name: toolName,
        argsSummary,
        rawCommand,
        status: 'running',
        startedAt
      }
    })

    const env = await getEnv()
    const wss = await loadWorkspaces()
    const ws = wss.find((w) => w.id === ctx.workspaceId)
    const imageContext: GeneratedImageContext = {
      workspaceRoot: ws?.primaryFolder,
      history: ctx.officeAttachmentHistory || ctx.history,
      generatedImages: ctx.generatedImages,
      callPython: (method, params) => callPython(method, params, ctx.signal)
    }
    try {
      await authorizeTool(toolName, args, rawCommand, allowed, ctx, ws, tasks, audit, callId, imageContext, loadWorkspaces)
      const { ok, summary, payload, previewImages } = await dispatch(callId, toolName, args, ctx, ws, env, audit, imageContext)

      const endedAt = Date.now()
      const exitCode = ok ? 0 : 1
      const finalResult = ok ? `运行成功 (退出码 0)` : `运行失败 (退出码 1): ${summary}`
      const outputLog = toolOutputLog(payload)

      await appendTraceEvent(ctx.sessionId, {
        id: `tr_tl_${endedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'span',
        agentId: ctx.agentId,
        phase: 'tool',
        startAt: startedAt,
        endAt: Math.max(startedAt + 40, endedAt),
        label: toolName,
        detail: outputLog,
        rawCommand,
        outputLog,
        exitCode,
        finalResult,
        previewImages
      })

      emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        itemId: ctx.itemId,
        type: 'tool_done',
        toolCall: {
          id: callId,
          name: toolName,
          argsSummary,
          rawCommand,
          outputLog,
          exitCode,
          finalResult,
          previewImages,
          startedAt,
          endedAt,
          status: ok ? 'completed' : 'error',
          resultSummary: summary,
          error: ok ? undefined : summary
        }
      })
      return { ok, summary, payload }
    } catch (err) {
      const endedAt = Date.now()
      const errMsg = err instanceof Error ? err.message : String(err)
      await appendTraceEvent(ctx.sessionId, {
        id: `tr_tlerr_${endedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'span',
        agentId: ctx.agentId,
        phase: 'tool',
        startAt: startedAt,
        endAt: Math.max(startedAt + 40, endedAt),
        label: `${toolName} (error)`,
        detail: errMsg,
        rawCommand,
        outputLog: errMsg,
        exitCode: 1,
        finalResult: `运行失败 (退出码 1): ${errMsg}`
      })
      emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        itemId: ctx.itemId,
        type: 'tool_done',
        toolCall: {
          id: callId,
          name: toolName,
          argsSummary,
          rawCommand,
          outputLog: errMsg,
          exitCode: 1,
          finalResult: `运行失败 (退出码 1): ${errMsg}`,
          startedAt,
          endedAt,
          status: 'error',
          error: errMsg
        }
      })
      return { ok: false, summary: errMsg, payload: { ok: false, error: errMsg } }
    }
  }

  return executeTool
}
