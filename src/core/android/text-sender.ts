import { reviewIntent } from '../assisted-review'
import type { AritsiaBridge } from '@shared/bridge-types'
import { outputFolder } from '@shared/agent-task'
import { TaskRun, replayContext, taskEndpointScope } from '../task-run'
import { workspaceInstructions } from '@shared/agent-instructions'
import { TurnNotices } from '../task-notices'
import { getModelContextLimit } from '@shared/models'
import { insertCompactionCheckpoint } from '@shared/timelineQueue'
import type { ControlMode, GeneratedImageItem, TimelineItem, TokenUsageInfo } from '@shared/types'
import { runContextCompactionNative } from '../android-openai'
import { joinPath, sanitizeFsName } from '../path-utils'
import { estimateNextContext } from '../context-tokens'
import { getActiveContextSlice, isAbortError, shouldAutoCompact } from '../pure-engine'
import type { GenerationServices } from './generation-services'
import type { ModelRequests } from './model-requests'
import type { ExecuteTool } from './tool-context'
import { rejectedToolAudit } from '../tool-audit'

export function createTextSender(
  { audit, getEnv, loadSettings, tasks, appendTraceEvent, recordUsage, logAudit }: GenerationServices,
  loadWorkspaces: AritsiaBridge['workspace']['list'],
  requestText: ModelRequests['requestText'],
  executeTool: ExecuteTool
): AritsiaBridge['openai']['sendText'] {
  const { emitText, notifyAndroid } = tasks
  return async (payload) => {
    const settings = await loadSettings()
    const workspace = (await loadWorkspaces()).find((item) => item.id === payload.workspaceId)
    const env = await getEnv()
    let generatedDir = joinPath(env.generatedDir, sanitizeFsName(payload.workspaceId, 'ws'))
    const activeAgentId = payload.agentId || payload.sessionId
    const isSubTurn = Boolean(payload.agentId && payload.agentId !== payload.sessionId)

    const notices = new TurnNotices(notifyAndroid, settings.locale === 'zh_CN', payload.sessionId,
      isSubTurn ? activeAgentId : null, payload.model)
    const { signal, finish } = tasks.start(
      payload.requestId,
      settings.locale === 'zh_CN' ? 'Aritsia 正在运行' : 'Aritsia Running',
      payload.model,
      payload.sessionId,
      isSubTurn ? activeAgentId : undefined,
      notices
    )
    const startedAt = Date.now()
    let task: TaskRun | undefined
    try {
      const controlMode: ControlMode = payload.controlMode || settings.controlMode || 'read_only'
      if (controlMode !== 'read_only' && controlMode !== 'fill_prompt') {
        const folder = outputFolder((payload.taskPlan ?? payload.taskRun?.task.plan)?.outputFolder)
        if (folder) generatedDir = joinPath(generatedDir, folder)
        task = new TaskRun(payload, settings, workspace?.budgetLimits || settings.budgetLimits, signal, emitText,
          workspace?.primaryFolder, await taskEndpointScope(payload, settings))
      }
      const lastUser = [...payload.history].reverse().find((it) => it.role === 'user')
      const userAttNote =
        lastUser?.attachments && lastUser.attachments.length > 0
          ? `\n[Attachments: ${lastUser.attachments.map((a) => a.name).join(', ')}]`
          : ''
      await appendTraceEvent(payload.sessionId, {
        id: `tr_usr_${startedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'point',
        agentId: activeAgentId,
        pointType: 'user_input',
        timestamp: startedAt,
        label: 'User Input',
        detail: `${(lastUser?.content || '').slice(0, 8000)}${userAttNote}`.trim()
      })

      let effectiveHistory = payload.history
      const ctxLimit = getModelContextLimit(payload.model, settings.modelProfiles)
      const canCompact = settings.autoCompactionEnabled !== false &&
        effectiveHistory.length > (settings.compactionStrategy?.keepRecentTurns ?? 4)
      if (canCompact && shouldAutoCompact(await estimateNextContext(effectiveHistory, payload.model, settings, {
        workspace, controlMode, activeGoal: payload.activeGoal
      }), ctxLimit, settings)) {
        const cmpStart = Date.now()
        const cmpOutcome = await runContextCompactionNative({
          audit,
          settings,
          providerId: payload.providerId,
          model: payload.model,
          items: effectiveHistory,
          requestId: payload.requestId
        })
        if (cmpOutcome) {
          const cmpEnd = Date.now()
          const cmpItemId = `msg_cmp_${cmpEnd}`
          const cmpItem: TimelineItem = {
            id: cmpItemId,
            role: 'system',
            mode: 'text',
            createdAt: cmpEnd,
            content: cmpOutcome.summary,
            compactionSummary: cmpOutcome
          }
          effectiveHistory = getActiveContextSlice(insertCompactionCheckpoint(effectiveHistory, cmpItem))
          emitText({
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            agentId: activeAgentId,
            itemId: payload.itemId,
            type: 'compaction_done',
            compaction: { itemId: cmpItemId, ...cmpOutcome }
          })
          await appendTraceEvent(payload.sessionId, {
            id: `tr_acmp_${cmpEnd}`,
            kind: 'span',
            agentId: activeAgentId,
            phase: 'compacting',
            startAt: cmpStart,
            endAt: Math.max(cmpStart + 50, cmpEnd),
            label: `Auto-Compact (${cmpOutcome.compactedCount} msgs)`,
            detail: cmpOutcome.summary
          })
        }
      }

      const toolCtx = {
        logAudit, audit, recordUsage, reviewIntent: reviewIntent(payload.history),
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
          quality: 'auto' as const,
          background: 'auto' as const,
          n: 1
        },
        settings,
        history: effectiveHistory,
        officeAttachmentHistory: payload.history,
        generatedImages: task?.assetsFor(activeAgentId) ?? new Map<string, GeneratedImageItem>(),
        primaryPsdPath: payload.primaryPsdPath,
        currentGoal: payload.activeGoal ?? null,
        generatedDir,
        signal,
        generatedCountThisTurn: 0
      }

      const outcome = await requestText({
        systemPromptOverride: workspaceInstructions(workspace),
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentId: activeAgentId,
        itemId: payload.itemId,
        settings,
        providerId: payload.providerId,
        model: payload.model,
        reasoningEffort: payload.reasoningEffort,
        controlMode,
        allowSubAgents: true,
        maxToolCalls: (workspace?.budgetLimits || settings.budgetLimits)?.maxToolCallsPerTask,
        activeGoal: payload.activeGoal ?? null,
        history: effectiveHistory,
        generatedDir,
        generatedImages: toolCtx.generatedImages,
        signal,
        emit: (ev) => emitText({ ...ev, agentId: ev.agentId ?? activeAgentId }),
        onTrace: (tr) => void appendTraceEvent(payload.sessionId, tr),
        onToolRejected: rejectedToolAudit(toolCtx, logAudit),
        executeTool:
          controlMode === 'read_only'
            ? undefined
            : (cId, name, rawArgs) => executeTool(cId, name, rawArgs, replayContext(toolCtx, cId))
      })

      task?.finish()
      await recordUsage({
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

      emitText({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentId: activeAgentId,
        itemId: payload.itemId,
        type: 'done',
        responseId: outcome.responseId,
        usage: outcome.usage,
        tokensPerSecond: outcome.usage.tokensPerSecond
      })

      notices.finish(outcome.text || '')
      return { ok: true }
    } catch (err) {
      const aborted = signal.aborted || isAbortError(err)
      const errMsg = err instanceof Error ? err.message : String(err)
      task?.finish(aborted ? 'ABORTED' : errMsg)
      const partialUsage = (err as Error & { partialUsage?: TokenUsageInfo })?.partialUsage

      if (aborted) {
        if (partialUsage && (partialUsage.outputTokens > 0 || partialUsage.reasoningTokens > 0)) {
          await recordUsage({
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
        await recordUsage({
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
        await appendTraceEvent(payload.sessionId, {
          id: 'tr_err_' + payload.requestId,
          kind: 'point',
          agentId: activeAgentId,
          pointType: 'error',
          timestamp: Date.now(),
          label: 'Task Failed',
          detail: errMsg
        })
        notices.finish('', errMsg)
      }

      emitText({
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
      finish()
    }
  }
}
