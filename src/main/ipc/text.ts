import { workspaceInstructions } from '@shared/agent-instructions'
import { ipcMain } from 'electron'
import type { ControlMode, TextStreamEvent, TraceEvent } from '@shared/types'
import { renderPdfOfficeScreenshots } from '../pdf-screenshots'
import { isAbortError, isLocalOnlyAttachment } from '../../core/pure-engine'
import { resolveEffectiveTextConfig, runTextStreamWithRetry } from '../openai-service'
import { executeSafeAgentTool, type AgentToolContext } from '../agent-executor'
import type { AritsiaBridge } from '@shared/bridge-types'
import { saveOfficeDocumentToDevice } from './office-export'
import { compactTextHistory } from './auto-compaction'
import { runWithTextFailover } from './text-routing'
import type { IpcServices } from './services'
import { sendToRenderer } from './windows'

type TextServices = Pick<
  IpcServices,
  | 'storage'
  | 'usageStore'
  | 'python'
  | 'mcpManager'
  | 'subAgentManager'
  | 'notifyUser'
  | 'audit'
  | 'checkpointManager'
  | 'activeAbortControllers'
>

export function registerTextHandlers(services: TextServices): void {
  const {
    storage,
    usageStore,
    python,
    mcpManager,
    subAgentManager,
    notifyUser,
    audit,
    checkpointManager,
    activeAbortControllers
  } = services

  ipcMain.handle(
    'openai:sendText',
    async (_ev, payload: Parameters<AritsiaBridge['openai']['sendText']>[0]) => {
      const settings = storage.getSettings()
      const ws = storage.getWorkspace(payload.workspaceId)
      const generatedDir = ws ? storage.getWorkspaceGeneratedDir(ws) : storage.getCacheDir()
      const activeAgentId = payload.agentId || payload.sessionId
      const isSubAgentTurn = Boolean(payload.agentId && payload.agentId !== payload.sessionId)

      const controller = new AbortController()
      activeAbortControllers.set(payload.requestId, controller)
      subAgentManager.markAgentRunning(activeAgentId)
      if (isSubAgentTurn) {
        subAgentManager.registerController(activeAgentId, controller)
      }

      const startedAt = Date.now()
      const emit = (ev: TextStreamEvent) =>
        sendToRenderer('openai:textEvent', { ...ev, agentId: ev.agentId ?? activeAgentId })
      const onTrace = (tr: TraceEvent) =>
        subAgentManager.appendTraceEvent(payload.sessionId, tr)
      const controlMode: ControlMode = payload.controlMode || settings.controlMode || 'read_only'
      const mcpTools = mcpManager.getAllDiscoveredTools()

      // Record user input point in trajectory trace with full content & attachments
      const lastUser = [...payload.history].reverse().find((it) => it.role === 'user')
      const userAttNote =
        lastUser?.attachments && lastUser.attachments.length > 0
          ? `\n[Attachments: ${lastUser.attachments.map((a) => a.name).join(', ')}]`
          : ''
      onTrace({
        id: `tr_usr_${startedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'point',
        agentId: activeAgentId,
        pointType: 'user_input',
        timestamp: startedAt,
        label: 'User Input',
        detail: `${(lastUser?.content || '').slice(0, 8000)}${userAttNote}`.trim()
      })

      try {
        const effectiveHistory = await compactTextHistory(
          payload, settings, controller.signal, activeAgentId, emit, onTrace
        )

        const toolCtx: AgentToolContext = {
          requestId: payload.requestId,
          workspaceId: payload.workspaceId,
          sessionId: payload.sessionId,
          agentId: activeAgentId,
          itemId: payload.itemId,
          controlMode,
          textProviderId: payload.providerId,
          textModel: payload.model,
          imageProviderId: payload.imageProviderId,
          imageModel: payload.imageModel || settings.defaultImageModel,
          imageDefaults: payload.imageDefaults || {
            size: 'auto',
            quality: 'auto',
            background: 'auto',
            n: 1
          },
          settings,
          history: effectiveHistory,
          officeAttachmentHistory: payload.history,
          generatedImages: new Map(),
          primaryPsdPath: payload.primaryPsdPath,
          currentGoal: payload.activeGoal ?? null,
          generatedDir,
          signal: controller.signal,
          storage,
          usageStore,
          python,
          renderPdfOfficeScreenshots,
          saveOfficeDocumentToDevice,
          mcpManager,
          subAgentManager,
          notifyUser: (title, body) => notifyUser(title, body, false),
          onTrace,
          emitText: emit,
          auditLog: audit,
          generatedCountThisTurn: 0,
          toolCallsThisTurn: 0
        }

        // S13: Record Network Privacy Audit entry (verifying raw PSD is never uploaded)
        const textCfg = resolveEffectiveTextConfig(settings, payload.providerId)
        const lastUserForAudit = [...effectiveHistory].reverse().find((it) => it.role === 'user')
        const sentAttKinds = (lastUserForAudit?.attachments || [])
          .filter((a) => !isLocalOnlyAttachment(a))
          .map((a) => a.kind)
        const textProviderName =
          (settings.providers || []).find((p) => p.id === (payload.providerId || settings.defaultTextProviderId))?.name ||
          'Default'
        const textHost = new URL(textCfg.baseUrl).host

        const executeTextAttempt = (provId: string | undefined, mdl: string) =>
          runTextStreamWithRetry({
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            agentId: activeAgentId,
            itemId: payload.itemId,
            settings,
            providerId: provId,
            model: mdl,
            reasoningEffort: payload.reasoningEffort,
            controlMode,
            allowSubAgents: true,
            maxToolCalls: (ws?.budgetLimits || settings.budgetLimits)?.maxToolCallsPerTask,
            systemPromptOverride: workspaceInstructions(ws),
            activeGoal: payload.activeGoal ?? null,
            mcpTools,
            history: effectiveHistory,
            generatedDir,
            generatedImages: toolCtx.generatedImages,
            signal: controller.signal,
            emit,
            onTrace,
            executeTool:
              controlMode === 'read_only'
                ? undefined
                : (callId, name, rawArgs) => executeSafeAgentTool(callId, name, rawArgs, toolCtx)
          })

        const outcome = await runWithTextFailover(payload, settings.taskRouting, executeTextAttempt)

        audit.recordNetwork({
          kind: 'text',
          providerName: textProviderName,
          endpointHost: textHost,
          model: payload.model,
          attachmentKinds: sentAttKinds,
          estimatedBytes: Math.round((outcome.usage.inputTokens || 100) * 4),
          status: 'ok'
        })

        usageStore.record({
          kind: 'text',
          workspaceId: payload.workspaceId,
          sessionId: payload.sessionId,
          model: payload.model,
          success: true,
          inputTokens: outcome.usage.inputTokens,
          outputTokens: outcome.usage.outputTokens,
          reasoningTokens: outcome.usage.reasoningTokens,
          totalTokens: outcome.usage.totalTokens,
          tokensPerSecond: outcome.usage.tokensPerSecond,
          activeOutputDurationMs: outcome.usage.activeOutputDurationMs,
          durationMs: Date.now() - startedAt
        })

        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          agentId: activeAgentId,
          itemId: payload.itemId,
          type: 'done',
          responseId: outcome.responseId,
          usage: outcome.usage,
          tokensPerSecond: outcome.usage.tokensPerSecond
        })

        // F16: Record execution checkpoint for replay / session audit
        try {
          checkpointManager.record({
            sessionId: payload.sessionId,
            agentId: activeAgentId,
            stepIndex: effectiveHistory.length,
            status: 'completed',
            summary: `Text turn (${payload.model}): ${(outcome.text || '').replace(/\s+/g, ' ').slice(0, 140)}`
          })
        } catch {
          // non-fatal
        }

        // Item #17: System notification on task completion (when app is in background/unfocused)
        notifyUser(
          settings.locale === 'zh_CN' ? 'Aritsia 任务完成' : 'Aritsia Task Completed',
          (outcome.text || payload.model).replace(/\s+/g, ' ').slice(0, 100),
          true
        )

        return { ok: true, outcome }
      } catch (err) {
        const aborted = controller.signal.aborted || isAbortError(err)
        const errMsg = err instanceof Error ? err.message : String(err)
        const partialUsage = (err as Error & { partialUsage?: import('@shared/types').TokenUsageInfo })
          ?.partialUsage

        if (aborted) {
          // Item #10: Still record consumed context/thinking tokens when stopped by user
          if (
            partialUsage &&
            (partialUsage.outputTokens > 0 || partialUsage.reasoningTokens > 0)
          ) {
            usageStore.record({
              kind: 'text',
              workspaceId: payload.workspaceId,
              sessionId: payload.sessionId,
              model: payload.model,
              success: false,
              inputTokens: partialUsage.inputTokens,
              outputTokens: partialUsage.outputTokens,
              reasoningTokens: partialUsage.reasoningTokens,
              totalTokens: partialUsage.totalTokens,
              tokensPerSecond: partialUsage.tokensPerSecond,
              activeOutputDurationMs: partialUsage.activeOutputDurationMs,
              durationMs: Date.now() - startedAt,
              error: 'ABORTED'
            })
          }
        } else {
          // Item #10: Include partial thinking/output usage on network/API errors as well
          usageStore.record({
            kind: 'text',
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            model: payload.model,
            success: false,
            inputTokens: partialUsage?.inputTokens,
            outputTokens: partialUsage?.outputTokens,
            reasoningTokens: partialUsage?.reasoningTokens,
            totalTokens: partialUsage?.totalTokens,
            tokensPerSecond: partialUsage?.tokensPerSecond,
            activeOutputDurationMs: partialUsage?.activeOutputDurationMs,
            durationMs: Date.now() - startedAt,
            error: errMsg
          })
          onTrace({
            id: `tr_err_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            kind: 'point',
            agentId: activeAgentId,
            pointType: 'error',
            timestamp: Date.now(),
            label: 'Task Failed',
            detail: errMsg
          })
          // Item #17: System notification on task failure (NOT individual recoverable tool errors)
          notifyUser(
            settings.locale === 'zh_CN' ? 'Aritsia 任务失败' : 'Aritsia Task Failed',
            errMsg.slice(0, 140),
            false
          )
        }
        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          agentId: activeAgentId,
          itemId: payload.itemId,
          type: 'error',
          usage: partialUsage,
          error: aborted ? 'ABORTED' : errMsg
        })
        return { ok: false, error: aborted ? 'ABORTED' : errMsg }
      } finally {
        activeAbortControllers.delete(payload.requestId)
        subAgentManager.unmarkAgentRunning(activeAgentId)
        if (isSubAgentTurn) {
          subAgentManager.clearController(activeAgentId, controller)
        }
      }
    }
  )
}
