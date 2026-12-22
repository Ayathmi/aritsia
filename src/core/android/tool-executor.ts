import type { AritsiaBridge } from '@shared/bridge-types'
import { getAllowedToolNames, isOfficeAgentTool, parseToolArguments } from '@shared/agent-tools'
import type { Workspace } from '@shared/types'
import type { GeneratedImageContext } from '../generated-image-tools'
import type { NativeEnvInfo } from '../native-protocol'
import type { AgentControl } from './agent-control'
import { callPython, type GetEnv } from './environment'
import { generatedFiles, inspectWorkspace, officeFiles } from './file-tools'
import type { ImageTool } from './image-tool'
import { askUser, prepareImagePrompt, setIterationGoal } from './interactive-tools'
import type { SettingsStore } from './settings'
import type { SubAgentTools } from './subagent-tools'
import type { Tasks } from './tasks'
import type { ExecuteTool, ToolArgs, ToolContext, ToolResult } from './tool-context'
import { authorizeTool } from './tool-permissions'

interface ToolServices {
  getEnv: GetEnv
  loadWorkspaces: AritsiaBridge['workspace']['list']
  logAudit: SettingsStore['logAudit']
  tasks: Tasks
  appendTraceEvent: AgentControl['appendTraceEvent']
  generateImage: ImageTool
  subAgents: SubAgentTools
}

export function createToolExecutor({
  getEnv, loadWorkspaces, logAudit, tasks, appendTraceEvent, generateImage, subAgents
}: ToolServices): ExecuteTool {
  const { emitText } = tasks

  const dispatch = async (
    toolName: string,
    args: ToolArgs,
    ctx: ToolContext,
    ws: Workspace | undefined,
    env: NativeEnvInfo
  ): Promise<ToolResult> => {
    const imageContext: GeneratedImageContext = {
      workspaceRoot: ws?.primaryFolder,
      history: ctx.officeAttachmentHistory || ctx.history,
      generatedImages: ctx.generatedImages,
      callPython
    }
    if (isOfficeAgentTool(toolName)) return officeFiles(toolName, args, ctx, imageContext, env)
    switch (toolName) {
      case 'list_workspace_files':
      case 'inspect_art_file':
        return inspectWorkspace(toolName, args, ctx, ws, env)
      case 'list_generated_images':
      case 'copy_generated_image_to_workspace':
        return generatedFiles(toolName, args, imageContext)
      case 'prepare_image_prompt':
        return prepareImagePrompt(args, ctx, emitText)
      case 'set_iteration_goal':
        return setIterationGoal(args, ctx, emitText)
      case 'generate_image':
        return generateImage(args, ctx, imageContext)
      case 'ask_user':
        return askUser(args, ctx, tasks, appendTraceEvent)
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
    const allowed = getAllowedToolNames(ctx.controlMode, {
      enableAdobeTools: false,
      enableOfficeTools: ctx.settings.enableOfficeTools === true,
      allowSubAgents: true
    })
    if (!allowed.includes(toolName)) {
      await logAudit({ category: 'tool_call', action: toolName, outcome: 'blocked', summary: `Blocked in ${ctx.controlMode}` })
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
    try {
      await authorizeTool(toolName, args, rawCommand, allowed, ctx, ws, tasks)
      const { ok, summary, payload, previewImages } = await dispatch(toolName, args, ctx, ws, env)

      const endedAt = Date.now()
      const exitCode = ok ? 0 : 1
      const finalResult = ok ? `运行成功 (退出码 0)` : `运行失败 (退出码 1): ${summary}`
      const outputLog = JSON.stringify(payload, null, 2).slice(0, 12_000)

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
      await logAudit({ category: 'tool_call', action: toolName, outcome: ok ? 'allowed' : 'error', summary: ok ? 'Tool completed' : 'Tool failed' })
      return { ok, summary, payload }
    } catch (err) {
      const endedAt = Date.now()
      const errMsg = err instanceof Error ? err.message : String(err)
      const denied = errMsg.startsWith('Access denied:')
      await logAudit({
        category: denied ? 'out_of_workspace_blocked' : 'tool_call',
        action: toolName,
        outcome: denied ? 'blocked' : 'error',
        summary: denied ? 'Access outside the workspace was blocked' : 'Tool failed'
      })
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
