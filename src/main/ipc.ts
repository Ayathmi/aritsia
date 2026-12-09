import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import fs from 'fs'
import path from 'path'
import type {
  ApiEndpointConfig,
  AppSettings,
  AttachmentItem,
  ControlMode,
  GifDisassembleResult,
  ImageGenEvent,
  ImageGenerationParams,
  ImageInspectResult,
  IterationGoal,
  McpServerConfig,
  OfficeDocInfo,
  OfficeRenderResult,
  PsdInspectResult,
  Session,
  StatsRange,
  TextStreamEvent,
  TimelineItem
} from '@shared/types'
import {
  filterImageModels,
  filterTextModels,
  getModelContextLimit,
  guessOfficeMimeType,
  isOfficeDocFile,
  type ModelVendor
} from '@shared/models'
import { StorageManager } from './storage'
import { UsageStore } from './usage-store'
import { PythonRuntimeManager } from './python-runtime'
import { detectAvailableShells, McpClientManager, importMcpbBundle } from './mcp-manager'
import { SubAgentManager } from './subagent-manager'
import { resolveUserAsk } from './ask-registry'
import {
  estimateTimelineTokens,
  runContextCompaction,
  shouldAutoCompact
} from './compaction'
import { fetchVendorLogoPath } from './vendor-logos'
import {
  fetchOpenAIModels,
  isLocalOnlyAttachment,
  resolveEffectiveTextConfig,
  runImageGenerationWithRetry,
  runTextStreamWithRetry
} from './openai-service'
import { executeSafeAgentTool, type AgentToolContext } from './agent-executor'
import { isAbortError } from './retry'

const activeAbortControllers = new Map<string, AbortController>()

function getMainWindow(): BrowserWindow | null {
  return BrowserWindow.getAllWindows()[0] || null
}

function sendToRenderer(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }
}

export function registerIpcHandlers(
  storage: StorageManager,
  usageStore: UsageStore,
  python: PythonRuntimeManager,
  mcpManager: McpClientManager,
  subAgentManager: SubAgentManager,
  notifyUser: (title: string, body: string, onlyWhenUnfocused?: boolean) => void
): void {
  // --- Window controls (frameless Antigravity chrome) ---
  ipcMain.handle('window:minimize', () => {
    getMainWindow()?.minimize()
  })
  ipcMain.handle('window:maximizeToggle', () => {
    const win = getMainWindow()
    if (!win) return false
    if (win.isMaximized()) {
      win.unmaximize()
      return false
    }
    win.maximize()
    return true
  })
  ipcMain.handle('window:isMaximized', () => {
    return getMainWindow()?.isMaximized() ?? false
  })
  ipcMain.handle('window:close', () => {
    getMainWindow()?.close()
  })

  // --- Python runtime status ---
  ipcMain.handle('python:status', async () => {
    const current = python.getStatus()
    if (current.ready) return current
    try {
      return await python.start()
    } catch (err) {
      return {
        ready: false,
        pythonPath: current.pythonPath,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  // --- Settings & Storage Migration ---
  ipcMain.handle('settings:get', () => storage.getSettings())

  ipcMain.handle('settings:update', (_ev, patch: Partial<AppSettings>) => {
    const updated = storage.updateSettings(patch)
    if (patch.mcpServers !== undefined) {
      void mcpManager.syncServers(updated.mcpServers || [])
    }
    return updated
  })

  ipcMain.handle('settings:migrateStorage', async (_ev, newRoot: string) => {
    const updated = storage.migrateStorageRoot(newRoot)
    usageStore.reload()
    return updated
  })

  // --- Dialogs & Shell ---
  ipcMain.handle('dialog:pickFolders', async (_ev, multi = true) => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: multi ? ['openDirectory', 'multiSelections'] : ['openDirectory']
    })
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('dialog:pickArtFiles', async (_ev, defaultPath?: string) => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      defaultPath,
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Supported Art & Office Files',
          extensions: [
            'psd',
            'png',
            'jpg',
            'jpeg',
            'bmp',
            'webp',
            'gif',
            'doc',
            'docx',
            'xls',
            'xlsx',
            'ppt',
            'pptx'
          ]
        },
        { name: 'Photoshop Document', extensions: ['psd'] },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif'] },
        { name: 'Office Documents', extensions: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'] }
      ]
    })
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('dialog:pickPsdFile', async (_ev, defaultPath?: string) => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: 'Photoshop Document (*.psd)', extensions: ['psd'] }]
    })
    return res.canceled ? null : res.filePaths[0] || null
  })

  ipcMain.handle('dialog:pickMcpbFile', async () => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ['openFile'],
      filters: [
        { name: 'MCP Bundle (*.mcpb, *.dxt, *.zip)', extensions: ['mcpb', 'dxt', 'zip'] }
      ]
    })
    return res.canceled ? null : res.filePaths[0] || null
  })

  // --- Public Vendor Logo Fetcher & Local Cache (Item #9) ---
  ipcMain.handle('logo:getVendorUrl', async (_ev, vendor: ModelVendor) => {
    return await fetchVendorLogoPath(vendor, storage.getCacheDir())
  })

  // --- MCP Integration Manager (Item #5) ---
  ipcMain.handle('mcp:importMcpb', async (_ev, mcpbPath: string) => {
    return importMcpbBundle(mcpbPath, storage.getStorageRoot())
  })

  ipcMain.handle('mcp:listStates', () => {
    return mcpManager.getStates(storage.getSettings().mcpServers || [])
  })

  ipcMain.handle('mcp:testServer', async (_ev, serverConfig: McpServerConfig) => {
    return await mcpManager.testServer(serverConfig)
  })

  ipcMain.handle('mcp:syncServers', async (_ev, serverConfigs: McpServerConfig[]) => {
    return await mcpManager.syncServers(serverConfigs)
  })

  ipcMain.handle('mcp:detectShells', () => {
    return detectAvailableShells()
  })

  // --- Ask Tool, SubAgents & Context Compaction (Items #8, #9, #17, #19) ---
  ipcMain.handle(
    'agent:answerAsk',
    (_ev, payload: { askId: string; answer: string; skipped: boolean }) => {
      return resolveUserAsk(payload.askId, payload.answer, payload.skipped)
    }
  )

  ipcMain.handle(
    'agent:stopSubAgent',
    (_ev, payload: { sessionId: string; targetAgentId: string; reason?: string }) => {
      return subAgentManager.stopSubAgent(
        payload.sessionId,
        payload.targetAgentId,
        'user',
        payload.reason
      )
    }
  )

  ipcMain.handle(
    'agent:compactContext',
    async (
      _ev,
      payload: {
        sessionId: string
        agentId?: string
        providerId?: string
        model: string
        items: TimelineItem[]
      }
    ) => {
      const settings = storage.getSettings()
      const endpoint = resolveEffectiveTextConfig(settings, payload.providerId)
      const traceAgentId = payload.agentId || payload.sessionId
      const startAt = Date.now()
      const outcome = await runContextCompaction({
        endpoint,
        model: payload.model,
        items: payload.items
      })
      const endAt = Date.now()
      if (outcome) {
        subAgentManager.appendTraceEvent(payload.sessionId, {
          id: `tr_cmp_${endAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: traceAgentId,
          phase: 'compacting',
          startAt,
          endAt: Math.max(startAt + 50, endAt),
          label: `Compact (${outcome.compactedCount} msgs)`,
          detail: outcome.summary.slice(0, 300)
        })
        subAgentManager.appendTraceEvent(payload.sessionId, {
          id: `tr_cmp_pt_${endAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'point',
          agentId: traceAgentId,
          pointType: 'context_inject',
          timestamp: endAt,
          label: `Compacted checkpoint (~${outcome.estimatedSavedTokens} tok saved)`
        })
      }
      return outcome
    }
  )

  ipcMain.handle('shell:revealPath', (_ev, targetPath: string) => {
    if (targetPath && fs.existsSync(targetPath)) {
      shell.showItemInFolder(targetPath)
    }
  })

  // --- Workspaces ---
  ipcMain.handle('workspace:list', () => storage.listWorkspaces())

  ipcMain.handle(
    'workspace:create',
    (_ev, input: { name?: string; folders: string[]; primaryFolder: string }) => {
      return storage.createWorkspace(input)
    }
  )

  ipcMain.handle(
    'workspace:update',
    (_ev, id: string, patch: { name?: string; folders?: string[]; primaryFolder?: string }) => {
      return storage.updateWorkspace(id, patch)
    }
  )

  ipcMain.handle('workspace:delete', (_ev, id: string) => {
    storage.deleteWorkspace(id)
    return true
  })

  ipcMain.handle('workspace:scanFiles', (_ev, workspaceId: string) => {
    return storage.scanWorkspaceFiles(workspaceId)
  })

  // --- Sessions (Flows & Chats) ---
  ipcMain.handle('session:list', () => storage.listSessions())

  ipcMain.handle(
    'session:create',
    (_ev, input: { workspaceId: string; kind: 'flow' | 'chat'; title?: string }) => {
      return storage.createSession(input)
    }
  )

  ipcMain.handle('session:save', (_ev, session: Session) => {
    return storage.saveSession(session)
  })

  ipcMain.handle('session:delete', (_ev, id: string) => {
    storage.deleteSession(id)
    return true
  })

  // --- OpenAI & Multi-Provider Models ---
  ipcMain.handle(
    'openai:fetchModels',
    async (_ev, config: ApiEndpointConfig, fallbackBaseUrl?: string) => {
      const { all } = await fetchOpenAIModels(config, fallbackBaseUrl)
      return {
        all,
        textModels: filterTextModels(all),
        imageModels: filterImageModels(all)
      }
    }
  )

  // --- OpenAI Streaming Text Request (Responses API / Chat Completions API) ---
  ipcMain.handle(
    'openai:sendText',
    async (
      _ev,
      payload: {
        requestId: string
        workspaceId: string
        sessionId: string
        agentId?: string
        itemId: string
        providerId?: string
        model: string
        reasoningEffort?: string
        controlMode?: ControlMode
        imageProviderId?: string
        imageModel?: string
        primaryPsdPath?: string
        imageDefaults?: {
          size: string
          quality: ImageGenerationParams['quality']
          background: ImageGenerationParams['background']
          n: number
        }
        activeGoal?: IterationGoal | null
        history: TimelineItem[]
      }
    ) => {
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
      const onTrace = (tr: import('@shared/types').TraceEvent) =>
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

      // Item #19: Automatic Context Compaction when estimated occupancy >= configured threshold (default 90%)
      let effectiveHistory = payload.history
      const contextLimit = getModelContextLimit(payload.model, settings.modelProfiles)
      const estTokens = estimateTimelineTokens(effectiveHistory)
      if (shouldAutoCompact(estTokens, contextLimit, settings)) {
        const cmpStart = Date.now()
        try {
          const cmpOutcome = await runContextCompaction({
            endpoint: resolveEffectiveTextConfig(settings, payload.providerId),
            model: payload.model,
            items: effectiveHistory,
            signal: controller.signal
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
            const splitIdx = effectiveHistory.findIndex((i) => i.id === cmpOutcome.beforeItemId)
            effectiveHistory =
              splitIdx >= 0
                ? [cmpItem, ...effectiveHistory.slice(splitIdx)]
                : [...effectiveHistory, cmpItem]

            emit({
              requestId: payload.requestId,
              sessionId: payload.sessionId,
              agentId: activeAgentId,
              itemId: payload.itemId,
              type: 'compaction_done',
              compaction: { itemId: cmpItemId, ...cmpOutcome }
            })
            onTrace({
              id: `tr_acmp_${cmpEnd}_${Math.random().toString(36).slice(2, 5)}`,
              kind: 'span',
              agentId: activeAgentId,
              phase: 'compacting',
              startAt: cmpStart,
              endAt: Math.max(cmpStart + 50, cmpEnd),
              label: `Auto-Compact (${cmpOutcome.compactedCount} msgs)`
            })
            onTrace({
              id: `tr_acmp_pt_${cmpEnd}_${Math.random().toString(36).slice(2, 5)}`,
              kind: 'point',
              agentId: activeAgentId,
              pointType: 'context_inject',
              timestamp: cmpEnd,
              label: `Compacted (~${cmpOutcome.estimatedSavedTokens} tok saved)`
            })
          }
        } catch {
          // Non-fatal: continue with Stage 1 pruning if auto-compaction fails
        }
      }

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
        primaryPsdPath: payload.primaryPsdPath,
        currentGoal: payload.activeGoal ?? null,
        generatedDir,
        signal: controller.signal,
        storage,
        usageStore,
        python,
        mcpManager,
        subAgentManager,
        notifyUser: (title, body) => notifyUser(title, body, false),
        onTrace,
        emitText: emit,
        generatedCountThisTurn: 0
      }

      try {
        const outcome = await runTextStreamWithRetry({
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
          activeGoal: payload.activeGoal ?? null,
          mcpTools,
          history: effectiveHistory,
          generatedDir,
          signal: controller.signal,
          emit,
          onTrace,
          executeTool:
            controlMode === 'read_only'
              ? undefined
              : (callId, name, rawArgs) => executeSafeAgentTool(callId, name, rawArgs, toolCtx)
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

        // Item #17: System notification on task completion (when app is in background/unfocused)
        notifyUser(
          settings.locale === 'zh_CN' ? 'Aritsia 任务完成' : 'Aritsia Task Completed',
          (outcome.text || payload.model).replace(/\s+/g, ' ').slice(0, 100),
          true
        )

        return { ok: true, outcome }
      } catch (err) {
        const aborted = isAbortError(err)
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

  // --- Multi-Provider Image Generation Request ---
  ipcMain.handle(
    'openai:generateImage',
    async (
      _ev,
      payload: {
        requestId: string
        workspaceId: string
        sessionId: string
        itemId: string
        providerId?: string
        params: ImageGenerationParams
      }
    ) => {
      const settings = storage.getSettings()
      const ws = storage.getWorkspace(payload.workspaceId)
      const generatedDir = ws ? storage.getWorkspaceGeneratedDir(ws) : storage.getCacheDir()

      const controller = new AbortController()
      activeAbortControllers.set(payload.requestId, controller)
      subAgentManager.markAgentRunning(payload.sessionId)
      const startedAt = Date.now()
      const emit = (ev: ImageGenEvent) => sendToRenderer('openai:imageEvent', ev)

      try {
        const normalizedAttachments: AttachmentItem[] = []
        for (const att of payload.params.attachments || []) {
          // Item #4: Raw PSD attachments only apply locally and are NEVER sent to remote models
          if (isLocalOnlyAttachment(att)) continue
          const targetPath =
            att.selection?.submissionMode === 'inpaint_mask'
              ? att.path
              : att.selection?.extractedPath || att.path
          const ext = path.extname(targetPath || '').toLowerCase()
          if (targetPath && (ext === '.bmp' || ext === '.gif')) {
            const convOut = path.join(
              storage.getCacheDir(),
              `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`
            )
            await python.call('convert_to_png', {
              source_path: targetPath,
              output_path: convOut
            })
            normalizedAttachments.push({ ...att, path: convOut })
          } else {
            normalizedAttachments.push(att)
          }
        }

        const images = await runImageGenerationWithRetry({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          settings,
          providerId: payload.providerId,
          params: { ...payload.params, attachments: normalizedAttachments },
          generatedDir,
          signal: controller.signal,
          emit
        })

        for (const img of images) {
          try {
            const meta = await python.call<ImageInspectResult>('inspect_image', {
              file_path: img.path
            })
            img.width = meta.width
            img.height = meta.height
          } catch {
            // optional metadata
          }
        }

        usageStore.record({
          kind: 'image',
          workspaceId: payload.workspaceId,
          sessionId: payload.sessionId,
          model: payload.params.model,
          success: true,
          imageCount: images.length,
          durationMs: Date.now() - startedAt
        })

        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          type: 'done',
          images
        })

        notifyUser(
          settings.locale === 'zh_CN' ? 'Aritsia 图像生成完成' : 'Aritsia Image Ready',
          `${images.length} image(s) · ${payload.params.model}`,
          true
        )

        return { ok: true, images }
      } catch (err) {
        const aborted = isAbortError(err)
        const errMsg = err instanceof Error ? err.message : String(err)
        if (!aborted) {
          usageStore.record({
            kind: 'image',
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            model: payload.params.model,
            success: false,
            imageCount: 0,
            durationMs: Date.now() - startedAt,
            error: errMsg
          })
          notifyUser(
            settings.locale === 'zh_CN' ? 'Aritsia 生图失败' : 'Aritsia Image Generation Failed',
            errMsg.slice(0, 140),
            false
          )
        }
        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          type: 'error',
          error: aborted ? 'ABORTED' : errMsg
        })
        return { ok: false, error: aborted ? 'ABORTED' : errMsg }
      } finally {
        activeAbortControllers.delete(payload.requestId)
        subAgentManager.unmarkAgentRunning(payload.sessionId)
      }
    }
  )

  ipcMain.handle('openai:abort', (_ev, requestId: string) => {
    const ctrl = activeAbortControllers.get(requestId)
    if (ctrl) {
      ctrl.abort()
      activeAbortControllers.delete(requestId)
      return true
    }
    return false
  })

  // --- Python Art / PSD / PNG / GIF / Selection Operations ---
  ipcMain.handle(
    'art:inspectFile',
    async (_ev, filePath: string): Promise<AttachmentItem> => {
      const absPath = path.resolve(filePath)
      const ext = path.extname(absPath).toLowerCase()
      const name = path.basename(absPath)
      const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

      if (ext === '.psd') {
        const psdInfo = await python.call<PsdInspectResult>('inspect_psd', {
          psd_path: absPath,
          thumb_dir: storage.getCacheDir()
        })
        return {
          id,
          kind: 'psd',
          name,
          path: psdInfo.previewPath || absPath,
          sourcePath: absPath,
          mimeType: 'image/vnd.adobe.photoshop',
          width: psdInfo.width,
          height: psdInfo.height,
          psdInfo,
          selectedLayerIds: [],
          psdApplyStyles: storage.getSettings().applyPsdStylesByDefault
        }
      }

      if (isOfficeDocFile(absPath)) {
        const officeInfo = await python.call<OfficeDocInfo>('inspect_office_doc', {
          file_path: absPath,
          thumb_dir: storage.getCacheDir(),
          render_preview: true
        })
        return {
          id,
          kind: 'office',
          name,
          path: officeInfo.previewPath || absPath,
          sourcePath: absPath,
          mimeType: guessOfficeMimeType(absPath),
          officeInfo
        }
      }

      const imgInfo = await python.call<ImageInspectResult>('inspect_image', {
        file_path: absPath
      })
      const mimeMap: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.bmp': 'image/bmp'
      }

      return {
        id,
        kind: 'image',
        name,
        path: absPath,
        sourcePath: absPath,
        mimeType: mimeMap[ext] || 'image/png',
        width: imgInfo.width,
        height: imgInfo.height,
        hasAlpha: imgInfo.hasAlpha,
        hasTransparentPixels: imgInfo.hasTransparentPixels,
        is8BitPng: imgInfo.is8BitPng,
        isAnimatedGif: imgInfo.isAnimated,
        frameCount: imgInfo.frameCount
      }
    }
  )

  ipcMain.handle(
    'art:exportPsdLayers',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        psdPath: string
        layerIds: string[]
        applyStyles: boolean
        keepCanvasSize: boolean
      }
    ): Promise<AttachmentItem[]> => {
      // Item #5: Store extracted PSD layer/group cache in LocalLow cache dir (NOT workspace folder),
      // and use the cached PNG as the attachment's primary path & sourcePath.
      const outDir = storage.getPsdLayerCacheDir(payload.sessionId)

      const exported = await python.call<
        Array<{
          layerId: string
          layerName: string
          isGroup: boolean
          applyStyles: boolean
          outputPath: string
          width: number
          height: number
        }>
      >('export_psd_layers', {
        psd_path: payload.psdPath,
        layer_ids: payload.layerIds,
        output_dir: outDir,
        apply_styles: payload.applyStyles,
        keep_canvas_size: payload.keepCanvasSize
      })

      return exported.map((e) => ({
        id: `att_psd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'psd_layer',
        name: `${e.layerName}.png`,
        path: e.outputPath,
        sourcePath: e.outputPath,
        originPsdPath: payload.psdPath,
        mimeType: 'image/png',
        width: e.width,
        height: e.height,
        hasAlpha: true,
        psdLayerId: e.layerId,
        psdLayerName: e.layerName,
        psdApplyStyles: e.applyStyles
      }))
    }
  )

  ipcMain.handle(
    'art:disassembleGif',
    async (
      _ev,
      payload: { workspaceId: string; sessionId: string; gifPath: string }
    ): Promise<GifDisassembleResult> => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const sess = storage.getSession(payload.sessionId)
      const baseDir =
        ws && sess ? storage.getSessionAssetsDir(ws, sess) : storage.getCacheDir()
      const outDir = path.join(baseDir, `gif_${Date.now()}`)
      return await python.call<GifDisassembleResult>('disassemble_gif', {
        gif_path: payload.gifPath,
        output_dir: outDir
      })
    }
  )

  ipcMain.handle(
    'art:reassembleGif',
    async (
      _ev,
      payload: { workspaceId: string; framePaths: string[]; durations: number[]; loop?: number }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const win = getMainWindow()
      const res = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(ws?.primaryFolder || storage.getStorageRoot(), `edited_${Date.now()}.gif`),
        filters: [{ name: 'Animated GIF (*.gif)', extensions: ['gif'] }]
      })
      if (res.canceled || !res.filePath) return null
      return await python.call('reassemble_gif', {
        frame_paths: payload.framePaths,
        durations: payload.durations,
        output_path: res.filePath,
        loop: payload.loop ?? 0
      })
    }
  )

  ipcMain.handle(
    'art:extractSelection',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        sourceImagePath: string
        maskPngBase64: string
        cropToSelection: boolean
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const sess = storage.getSession(payload.sessionId)
      const outDir =
        ws && sess ? storage.getSessionAssetsDir(ws, sess) : storage.getCacheDir()
      return await python.call('extract_selection', {
        source_image_path: payload.sourceImagePath,
        mask_png_base64: payload.maskPngBase64,
        output_dir: outDir,
        crop_to_selection: payload.cropToSelection
      })
    }
  )

  // --- Merge & Export (Save-As PSD, Overwrite PSD, Export PNG — defaulting Explorer to Workspace Primary Folder!) ---
  ipcMain.handle(
    'art:mergeToPsd',
    async (
      _ev,
      payload: {
        workspaceId: string
        sourcePsdPath: string
        imagePath: string
        mode: 'save_as' | 'overwrite'
        layerName: string
        placement: 'fit_canvas' | 'selection_bbox' | 'center' | 'original'
        offsetX?: number
        offsetY?: number
        targetWidth?: number
        targetHeight?: number
        opacity?: number
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      let targetPsdPath = payload.sourcePsdPath

      if (payload.mode === 'save_as') {
        const win = getMainWindow()
        const srcStem = path.basename(payload.sourcePsdPath, path.extname(payload.sourcePsdPath))
        const defaultDir = ws?.primaryFolder || path.dirname(payload.sourcePsdPath)
        const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
          defaultPath: path.join(defaultDir, `${srcStem}_aritsia.psd`),
          filters: [{ name: 'Photoshop Document (*.psd)', extensions: ['psd'] }]
        })
        if (saveRes.canceled || !saveRes.filePath) {
          return { canceled: true }
        }
        targetPsdPath = saveRes.filePath
      }

      const result = await python.call<Record<string, unknown>>('merge_image_into_psd', {
        source_psd_path: payload.sourcePsdPath,
        image_path: payload.imagePath,
        target_psd_path: targetPsdPath,
        mode: payload.mode,
        layer_name: payload.layerName,
        placement: payload.placement,
        offset_x: payload.offsetX ?? 0,
        offset_y: payload.offsetY ?? 0,
        target_width: payload.targetWidth ?? null,
        target_height: payload.targetHeight ?? null,
        opacity: payload.opacity ?? 255
      })

      return { canceled: false, ...result }
    }
  )

  ipcMain.handle(
    'art:exportPng',
    async (
      _ev,
      payload: { workspaceId: string; imagePath: string; suggestedName?: string }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const win = getMainWindow()
      const defaultDir = ws?.primaryFolder || storage.getStorageRoot()
      const defaultName = payload.suggestedName || `aritsia_${Date.now()}.png`

      // Explorer defaults to Workspace Primary Folder per spec!
      const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(defaultDir, defaultName),
        filters: [{ name: 'PNG Image (*.png)', extensions: ['png'] }]
      })
      if (saveRes.canceled || !saveRes.filePath) {
        return { canceled: true }
      }

      fs.mkdirSync(path.dirname(saveRes.filePath), { recursive: true })
      fs.copyFileSync(payload.imagePath, saveRes.filePath)
      return { canceled: false, outputPath: saveRes.filePath }
    }
  )

  ipcMain.handle(
    'art:renderOfficeScreenshots',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        filePath: string
        maxPages?: number
        includeLongScreenshot?: boolean
      }
    ): Promise<OfficeRenderResult> => {
      const outDir = path.join(storage.getCacheDir(), 'office_renders', payload.sessionId || 'draft')
      return await python.call<OfficeRenderResult>('render_office_screenshots', {
        file_path: payload.filePath,
        output_dir: outDir,
        max_pages: payload.maxPages ?? 30,
        include_long_screenshot: payload.includeLongScreenshot ?? true
      })
    }
  )

  ipcMain.handle(
    'art:exportDataUrlPng',
    async (
      _ev,
      payload: { workspaceId: string; dataUrl: string; suggestedName?: string }
    ): Promise<{ canceled: boolean; outputPath?: string }> => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const win = getMainWindow()
      const defaultDir = ws?.primaryFolder || storage.getStorageRoot()
      const defaultName = payload.suggestedName || `aritsia_doc_${Date.now()}.png`

      const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(defaultDir, defaultName),
        filters: [{ name: 'PNG Image (*.png)', extensions: ['png'] }]
      })
      if (saveRes.canceled || !saveRes.filePath) {
        return { canceled: true }
      }

      const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
      fs.mkdirSync(path.dirname(saveRes.filePath), { recursive: true })
      fs.writeFileSync(saveRes.filePath, Buffer.from(rawB64, 'base64'))
      return { canceled: false, outputPath: saveRes.filePath }
    }
  )

  ipcMain.handle(
    'art:stageDataUrlPng',
    async (
      _ev,
      payload: { sessionId: string; dataUrl: string; suggestedName?: string }
    ): Promise<{ path: string }> => {
      const safeSession = (payload.sessionId || 'draft').replace(/[^a-zA-Z0-9_-]/g, '_')
      const safeName = (payload.suggestedName || `office_capture_${Date.now()}.png`)
        .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_')
        .replace(/\.png$/i, '')
      const outDir = path.join(storage.getCacheDir(), 'office_captures', safeSession)
      fs.mkdirSync(outDir, { recursive: true })
      const outPath = path.join(outDir, `${safeName}_${Date.now()}.png`)
      const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
      fs.writeFileSync(outPath, Buffer.from(rawB64, 'base64'))
      return { path: outPath }
    }
  )

  // --- Usage Statistics ---
  ipcMain.handle('stats:getOverview', (_ev, range: StatsRange) => {
    return usageStore.getOverview(range)
  })
}
