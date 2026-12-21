import { generateChatTitle } from '../core/chat-title'
import { workspaceInstructions } from '@shared/agent-instructions'
import { BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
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
import type { GenerateImageRequest } from '@shared/bridge-types'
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
import {
  detectAvailableShells,
  McpClientManager,
  importMcpbBundle,
  inspectMcpbArchive
} from './mcp-manager'
import { AuditLogManager } from './audit-log'
import { GenerationHistoryStore } from './history-store'
import { CacheManager } from './cache-manager'
import { StagingManager } from './staging-manager'
import { CheckpointManager, buildRedactedTraceExport } from './checkpoint-manager'
import { TaskQueueManager } from './task-queue'
import { stripSecretsForExport } from './secret-store'
import { assertAuthorizedSender, assertNonEmptyString } from './ipc-guard'
import { officeMaxPages } from '../core/office-tools'
import { renderPdfOfficeScreenshots } from './pdf-screenshots'
import { resolveEffectiveImageConfig } from './openai-service'
import { SubAgentManager } from './subagent-manager'
import {
  estimateTimelineTokens,
  getActiveContextSlice,
  isAbortError,
  isLocalOnlyAttachment,
  resolveUserAsk,
  shouldAutoCompact
} from '../core/pure-engine'
import { runContextCompaction } from '../core/compaction'
import { insertCompactionCheckpoint } from '@shared/timelineQueue'
import { fetchVendorLogoPath } from './vendor-logos'
import {
  checkProviderHealth,
  fetchOpenAIModels,
  resolveEffectiveTextConfig,
  runImageGenerationWithRetry,
  runTextStreamWithRetry
} from './openai-service'
import { executeSafeAgentTool, type AgentToolContext } from './agent-executor'
import { canFailoverTextTurn } from '../core/text-turn'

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
  notifyUser: (title: string, body: string, onlyWhenUnfocused?: boolean) => void,
  auditLog?: AuditLogManager
): void {
  const audit = auditLog || new AuditLogManager(() => storage.getAuditLogPath())
  const historyStore = new GenerationHistoryStore(storage.getStorageRoot())
  const cacheManager = new CacheManager(() => storage.getCacheDir())
  const stagingManager = new StagingManager(() => path.join(storage.getCacheDir(), 'staging'))
  const checkpointManager = new CheckpointManager(storage.getStorageRoot())
  const taskQueue = new TaskQueueManager(storage.getSettings().maxConcurrentTasks || 3)

  // F18: Automatic startup cache quota pruning (non-blocking)
  try {
    const maxCacheMb = storage.getSettings().maxCacheMb || 1024
    cacheManager.pruneToQuota(maxCacheMb, false)
  } catch {
    // non-fatal
  }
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

  ipcMain.handle('settings:update', (event, patch: Partial<AppSettings>, options?: { verifySecrets?: boolean }) => {
    try {
      const updated = storage.updateSettings(patch, options)
      if (patch.mcpServers !== undefined) {
        void mcpManager.syncServers(updated.mcpServers || [])
      }
      if (typeof patch.maxConcurrentTasks === 'number') {
        taskQueue.setMaxConcurrency(patch.maxConcurrentTasks)
      }
      return updated
    } finally {
      event.sender.send('security:secretStatusChanged')
    }
  })

  ipcMain.handle('settings:migrateStorage', async (_ev, newRoot: string) => {
    const updated = storage.migrateStorageRoot(newRoot)
    usageStore.reload()
    historyStore.setStorageRoot(storage.getStorageRoot())
    checkpointManager.setStorageRoot(storage.getStorageRoot())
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
            'psb',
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
            'pptx',
            'pdf'
          ]
        },
        { name: 'Photoshop Document (*.psd, *.psb)', extensions: ['psd', 'psb'] },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif'] },
        { name: 'Office & PDF Documents', extensions: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf'] }
      ]
    })
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('dialog:pickPsdFile', async (_ev, defaultPath?: string) => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: 'Photoshop Document (*.psd, *.psb)', extensions: ['psd', 'psb'] }]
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

  // --- MCP Integration Manager (Item #5 & S07/S08) ---
  ipcMain.handle('mcp:inspectMcpb', async (ev, mcpbPath: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(mcpbPath, 'mcpbPath')
    return inspectMcpbArchive(mcpbPath)
  })

  ipcMain.handle('mcp:importMcpb', async (ev, mcpbPath: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(mcpbPath, 'mcpbPath')
    const cfg = importMcpbBundle(mcpbPath, storage.getStorageRoot())
    audit.append({
      category: 'mcp_event',
      action: 'import_mcpb',
      target: cfg.name,
      summary: `Imported .mcpb (${cfg.name}, sha256=${cfg.packageSha256?.slice(0, 12) || ''})`,
      outcome: 'confirmed'
    })
    return cfg
  })

  ipcMain.handle('mcp:stopServer', (ev, serverId: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(serverId, 'serverId')
    return mcpManager.stopServer(serverId)
  })

  // --- Security, Secrets, Audit Log & Non-Sensitive Config Export/Import (S01 / S13 / F12) ---
  ipcMain.handle('security:getSecretStatus', (ev) => {
    assertAuthorizedSender(ev)
    return storage.getSecretProtectionStatus()
  })

  ipcMain.handle('security:deleteProviderSecret', (ev, providerId: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(providerId, 'providerId')
    storage.deleteProviderSecret(providerId)
    audit.append({
      category: 'secret_access',
      action: 'delete_provider_secret',
      target: providerId,
      summary: `Deleted stored secret for provider ${providerId}`,
      outcome: 'allowed'
    })
    return true
  })

  ipcMain.handle('security:listAuditLogs', (ev, limit = 200) => {
    assertAuthorizedSender(ev)
    return audit.list(typeof limit === 'number' ? limit : 200)
  })

  ipcMain.handle('security:verifyAuditChain', (ev) => {
    assertAuthorizedSender(ev)
    return audit.verifyChain()
  })

  ipcMain.handle('security:clearAuditLogs', (ev) => {
    assertAuthorizedSender(ev)
    audit.clear()
    return true
  })

  ipcMain.handle('security:exportAuditReport', async (ev, redactPaths = true) => {
    assertAuthorizedSender(ev)
    const report = audit.exportRedactedText(Boolean(redactPaths))
    const win = getMainWindow()
    const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: path.join(storage.getStorageRoot(), `aritsia_audit_${Date.now()}.json`),
      filters: [{ name: 'JSON Audit Report (*.json)', extensions: ['json'] }]
    })
    if (saveRes.canceled || !saveRes.filePath) {
      return { canceled: true, privacyFindings: report.privacyFindings }
    }
    fs.writeFileSync(saveRes.filePath, report.content, 'utf-8')
    return {
      canceled: false,
      outputPath: saveRes.filePath,
      privacyFindings: report.privacyFindings
    }
  })

  ipcMain.handle('security:listNetworkAudit', (ev, limit = 100) => {
    assertAuthorizedSender(ev)
    return audit.listNetwork(typeof limit === 'number' ? limit : 100)
  })

  ipcMain.handle('security:clearNetworkAudit', (ev) => {
    assertAuthorizedSender(ev)
    audit.clearNetwork()
    return true
  })

  ipcMain.handle('security:exportSafeConfig', async (ev) => {
    assertAuthorizedSender(ev)
    const stripped = stripSecretsForExport(storage.getSettings())
    const win = getMainWindow()
    const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: path.join(storage.getStorageRoot(), `aritsia_config_${Date.now()}.json`),
      filters: [{ name: 'Aritsia Config (*.json)', extensions: ['json'] }]
    })
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true }
    fs.writeFileSync(saveRes.filePath, JSON.stringify(stripped, null, 2), 'utf-8')
    return { canceled: false, outputPath: saveRes.filePath }
  })

  ipcMain.handle('security:importSafeConfig', async (ev) => {
    assertAuthorizedSender(ev)
    const win = getMainWindow()
    const pick = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ['openFile'],
      filters: [{ name: 'Aritsia Config (*.json)', extensions: ['json'] }]
    })
    if (pick.canceled || !pick.filePaths[0]) return { canceled: true }
    const raw = JSON.parse(fs.readFileSync(pick.filePaths[0], 'utf-8')) as Record<string, unknown>
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.providers)) {
      throw new Error('Invalid config schema: expected a JSON file with a "providers" array.')
    }
    const existing = storage.getSettings()
    const existingById = new Map((existing.providers || []).map((p) => [p.id, p]))
    const importedProviders = (raw.providers as Array<Record<string, unknown>>)
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => {
        const prev = existingById.get(String(p.id))
        return {
          id: String(p.id),
          name: String(p.name),
          // Preserve existing local API key if same provider ID already exists; never overwrite with blank
          apiKey: prev?.apiKey || '',
          useCustomBaseUrl: Boolean(p.useCustomBaseUrl),
          customBaseUrl: typeof p.customBaseUrl === 'string' ? p.customBaseUrl : '',
          textApiType: (p.textApiType === 'chat_completions' || p.textApiType === 'gemini'
            ? p.textApiType : 'responses') as AppSettings['textApi']['apiType'],
          imageApiType: (typeof p.imageApiType === 'string' ? p.imageApiType : 'images') as AppSettings['imageApi']['apiType'],
          enableTextModels: p.enableTextModels !== false,
          enableImageModels: p.enableImageModels !== false,
          models: Array.isArray(p.models) ? (p.models as AppSettings['providers'][number]['models']) : []
        }
      })
    const mergedMap = new Map(existingById)
    for (const ip of importedProviders) mergedMap.set(ip.id, ip)
    const updated = storage.updateSettings({
      providers: Array.from(mergedMap.values()),
      modelProfiles: {
        ...(existing.modelProfiles || {}),
        ...((raw.modelProfiles && typeof raw.modelProfiles === 'object'
          ? raw.modelProfiles
          : {}) as AppSettings['modelProfiles'])
      }
    })
    return { canceled: false, importedProviders: importedProviders.length, settings: updated }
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
        items: payload.items,
        strategy: settings.compactionStrategy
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
    (_ev, id: string, patch: Partial<Omit<import('@shared/types').Workspace, 'id' | 'createdAt'>>) => {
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

  // --- OpenAI & Multi-Provider Models & Health Check (F12) ---
  ipcMain.handle(
    'openai:fetchModels',
    async (_ev, config: ApiEndpointConfig & { imageApiType?: string }, fallbackBaseUrl?: string) => {
      const { all } = await fetchOpenAIModels(config, fallbackBaseUrl)
      return {
        all,
        textModels: filterTextModels(all),
        imageModels: filterImageModels(all)
      }
    }
  )

  ipcMain.handle(
    'openai:checkProviderHealth',
    async (
      _ev,
      config: ApiEndpointConfig & { imageApiType?: string },
      fallbackBaseUrl?: string,
      expectedModel?: string
    ) => {
      return await checkProviderHealth(config, fallbackBaseUrl, expectedModel)
    }
  )

  ipcMain.handle('openai:generateTitle', async (event, input: { providerId?: string; model: string; prompt: string }) => {
    assertAuthorizedSender(event)
    const settings = storage.getSettings()
    const endpoint = resolveEffectiveTextConfig(settings, input.providerId)
    const provider = settings.providers.find((p) => p.id === (input.providerId || settings.defaultTextProviderId))
    let status: 'ok' | 'error' = 'error'
    try {
      const title = await generateChatTitle(endpoint, input)
      status = 'ok'
      return title
    } finally {
      audit.recordNetwork({
        kind: 'text', model: input.model, status,
        endpointHost: new URL(endpoint.baseUrl).host,
        providerName: provider?.name || 'Default',
        estimatedBytes: Buffer.byteLength(input.prompt.slice(0, 2400)), attachmentKinds: []
      })
    }
  })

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

      try {
        let effectiveHistory = payload.history
        const contextLimit = getModelContextLimit(payload.model, settings.modelProfiles)
        if (shouldAutoCompact(estimateTimelineTokens(effectiveHistory), contextLimit, settings)) {
          const cmpStart = Date.now()
          const cmpOutcome = await runContextCompaction({
            endpoint: resolveEffectiveTextConfig(settings, payload.providerId),
            model: payload.model,
            items: effectiveHistory,
            strategy: settings.compactionStrategy,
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
            effectiveHistory = getActiveContextSlice(insertCompactionCheckpoint(effectiveHistory, cmpItem))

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
          saveOfficeDocumentToDevice: async (source, name) => {
            const options = {
              defaultPath: name,
              filters: [{ name: 'Office', extensions: [path.extname(name).slice(1)] }]
            }
            const window = getMainWindow()
            const result = window
              ? await dialog.showSaveDialog(window, options)
              : await dialog.showSaveDialog(options)
            if (result.canceled || !result.filePath) return false
            if (path.extname(result.filePath).toLowerCase() !== path.extname(name).toLowerCase()) {
              throw new Error('Choose the same file extension as the Office working copy.')
            }
            try {
              fs.copyFileSync(source, result.filePath, fs.constants.COPYFILE_EXCL)
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                throw new Error('Choose a new filename. The workspace export was kept.')
              }
              throw error
            }
            return true
          },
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

        let outcome: Awaited<ReturnType<typeof runTextStreamWithRetry>>
        try {
          outcome = await executeTextAttempt(payload.providerId, payload.model)
        } catch (primaryErr) {
          if (!canFailoverTextTurn(primaryErr)) throw primaryErr
          // Item 37: Walk ordered custom failover backup text model list sequentially
          const backups: Array<{ providerId?: string; model?: string }> = []
          if (Array.isArray(settings.taskRouting?.failoverTextList)) {
            backups.push(...settings.taskRouting!.failoverTextList!)
          }
          if (settings.taskRouting?.failoverText?.model) {
            backups.push(settings.taskRouting.failoverText)
          }
          let recovered: Awaited<ReturnType<typeof runTextStreamWithRetry>> | null = null
          let lastErr: unknown = primaryErr
          for (const b of backups) {
            const bm = (b.model || '').trim()
            if (!bm) continue
            if (b.providerId === payload.providerId && bm === payload.model) continue
            try {
              recovered = await executeTextAttempt(b.providerId, bm)
              break
            } catch (e) {
              if (!canFailoverTextTurn(e)) throw e
              lastErr = e
            }
          }
          if (!recovered) throw lastErr
          outcome = recovered
        }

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

  // --- Multi-Provider Image Generation Request ---
  ipcMain.handle(
    'openai:generateImage',
    async (_ev, payload: GenerateImageRequest) => {
      const settings = storage.getSettings()
      const ws = storage.getWorkspace(payload.workspaceId)
      const generatedDir = ws ? storage.getWorkspaceGeneratedDir(ws) : storage.getCacheDir()

      const controller = new AbortController()
      activeAbortControllers.set(payload.requestId, controller)
      subAgentManager.markAgentRunning(payload.sessionId)
      const startedAt = Date.now()
      let batchOutputDir: string | undefined
      let batchCommitted = false
      const emit = (ev: ImageGenEvent) => sendToRenderer('openai:imageEvent', ev)
      const onImageTrace = (tr: import('@shared/types').TraceEvent) =>
        subAgentManager.appendTraceEvent(payload.sessionId, tr)

      // Item 1: Record direct user-initiated image generation prompt in trajectory trace
      const attSummary =
        payload.params.attachments && payload.params.attachments.length > 0
          ? `\n[Attachments: ${payload.params.attachments.map((a) => a.name).join(', ')}]`
          : ''
      onImageTrace({
        id: `tr_img_usr_${startedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'point',
        agentId: payload.sessionId,
        pointType: 'user_input',
        timestamp: startedAt,
        label: `Image Prompt (${payload.params.model})`,
        detail: `${(payload.params.prompt || '').slice(0, 8000)}${attSummary}`.trim()
      })

      try {
        if (payload.purpose === 'batch') {
          batchOutputDir = fs.mkdtempSync(path.join(generatedDir, 'batch-'))
        }
        const normalizedAttachments: AttachmentItem[] = []
        for (const att of payload.params.attachments || []) {
          controller.signal.throwIfAborted()
          // Item #4: Raw PSD attachments only apply locally and are NEVER sent to remote models
          if (isLocalOnlyAttachment(att)) continue
          const targetPath =
            att.selection?.submissionMode === 'inpaint_mask'
              ? att.path
              : att.selection?.extractedPath || att.path
          const ext = path.extname(targetPath || '').toLowerCase()
          if (targetPath && (ext === '.bmp' || ext === '.gif')) {
            const convOut = path.join(
              batchOutputDir ?? storage.getCacheDir(),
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

        const imgCfg = resolveEffectiveImageConfig(settings, payload.providerId)
        const imgProviderName =
          (settings.providers || []).find((p) => p.id === (payload.providerId || settings.defaultImageProviderId))?.name ||
          'Default'
        let imgHost = 'api.openai.com'
        try {
          imgHost = new URL(imgCfg.baseUrl).host
        } catch {
          // fallback
        }
        const sentImgBytes = normalizedAttachments.reduce((acc, att) => {
          try {
            return acc + (att.path && fs.existsSync(att.path) ? fs.statSync(att.path).size : 0)
          } catch {
            return acc
          }
        }, Buffer.byteLength(payload.params.prompt || '', 'utf-8'))

        const images = await runImageGenerationWithRetry({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          settings,
          providerId: payload.providerId,
          params: { ...payload.params, attachments: normalizedAttachments },
          generatedDir: batchOutputDir ?? generatedDir,
          signal: controller.signal,
          emit
        })

        audit.recordNetwork({
          kind: 'image',
          providerName: imgProviderName,
          endpointHost: imgHost,
          model: payload.params.model,
          attachmentKinds: normalizedAttachments.map((a) => a.kind),
          estimatedBytes: sentImgBytes,
          status: 'ok'
        })

        for (const img of images) {
          if (batchOutputDir) controller.signal.throwIfAborted()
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

        if (batchOutputDir) controller.signal.throwIfAborted()

        usageStore.record({
          kind: 'image',
          workspaceId: payload.workspaceId,
          sessionId: payload.sessionId,
          model: payload.params.model,
          success: true,
          imageCount: images.length,
          durationMs: Date.now() - startedAt
        })

        // F05: Persist generation record for searchable history & A/B reproducibility
        try {
          const refPaths = normalizedAttachments
            .map((a) => a.selection?.extractedPath || a.path)
            .filter(Boolean)
          const maskAtt = normalizedAttachments.find((a) => a.selection?.inpaintMaskPath)
          historyStore.add({
            sessionId: payload.sessionId,
            workspaceId: payload.workspaceId,
            providerId: payload.providerId,
            model: payload.params.model,
            prompt: payload.params.prompt,
            negativePrompt: payload.params.negativePrompt,
            size: payload.params.size,
            quality: payload.params.quality,
            background: payload.params.background,
            seed: payload.params.seed,
            requestId: payload.requestId,
            maskPath: maskAtt?.selection?.inpaintMaskPath,
            parentImagePath: refPaths[0],
            referenceImagePaths: refPaths,
            outputPaths: images.map((i) => i.path),
            tags: []
          })
        } catch {
          // non-fatal
        }

        batchCommitted = Boolean(batchOutputDir)
        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          type: 'done',
          images
        })

        // Item 1: Record image generation execution span with preview thumbnails in trajectory trace
        const doneAt = Date.now()
        onImageTrace({
          id: `tr_img_span_${doneAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: payload.sessionId,
          phase: 'tool',
          startAt: startedAt,
          endAt: Math.max(startedAt + 80, doneAt),
          label: `Image Gen (${payload.params.model})`,
          detail: `Prompt: ${payload.params.prompt}\nSize: ${payload.params.size} · Quality: ${payload.params.quality} · Background: ${payload.params.background} · Count: ${images.length}`,
          finalResult: `Generated ${images.length} image(s)`,
          previewImages: images.map((i) => i.path)
        })

        notifyUser(
          settings.locale === 'zh_CN' ? 'Aritsia 图像生成完成' : 'Aritsia Image Ready',
          `${images.length} image(s) · ${payload.params.model}`,
          true
        )

        return { ok: true, images }
      } catch (err) {
        const aborted = controller.signal.aborted || isAbortError(err)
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
          onImageTrace({
            id: `tr_img_err_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            kind: 'point',
            agentId: payload.sessionId,
            pointType: 'error',
            timestamp: Date.now(),
            label: `Image Gen Failed (${payload.params.model})`,
            detail: errMsg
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
        if (batchOutputDir && !batchCommitted) {
          try {
            fs.rmSync(batchOutputDir, { recursive: true, force: true })
          } catch (err) {
            console.warn('Could not remove unfinished batch output', err)
          }
        }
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

      if (ext === '.psd' || ext === '.psb') {
        const psdInfo = await python.call<PsdInspectResult>('inspect_psd', {
          psd_path: absPath,
          thumb_dir: storage.getCacheDir(),
          lazy_preview: ext === '.psb'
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

      if (ext === '.pdf') {
        const stat = fs.existsSync(absPath) ? fs.statSync(absPath) : null
        const officeInfo: OfficeDocInfo = {
          path: absPath,
          name,
          format: 'pdf',
          category: 'pdf',
          legacy: false,
          pageCount: 1,
          summaryText: `PDF Document (${name}, ${stat ? Math.round(stat.size / 1024) : 0} KB) — Open in Document Studio to view pages, extract text, or capture screenshots.`,
          previewPath: null
        }
        return {
          id,
          kind: 'office',
          name,
          path: absPath,
          sourcePath: absPath,
          mimeType: 'application/pdf',
          officeInfo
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
      payload: {
        workspaceId: string
        framePaths: string[]
        durations: number[]
        loop?: number
        outputFormat?: 'gif' | 'webp'
        disposals?: number[]
        replaceMap?: Record<number, string>
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const win = getMainWindow()
      const fmt = payload.outputFormat === 'webp' ? 'webp' : 'gif'
      const res = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(
          ws?.primaryFolder || storage.getStorageRoot(),
          `edited_${Date.now()}.${fmt}`
        ),
        filters:
          fmt === 'webp'
            ? [{ name: 'Animated WebP (*.webp)', extensions: ['webp'] }]
            : [{ name: 'Animated GIF (*.gif)', extensions: ['gif'] }]
      })
      if (res.canceled || !res.filePath) return null
      return await python.call('reassemble_gif', {
        frame_paths: payload.framePaths,
        durations: payload.durations,
        output_path: res.filePath,
        loop: payload.loop ?? 0,
        output_format: fmt,
        disposals: payload.disposals ?? null,
        replace_map: payload.replaceMap ?? null
      })
    }
  )

  ipcMain.handle(
    'art:analyzeGifContinuity',
    async (_ev, payload: { framePaths: string[] }) => {
      return await python.call('analyze_gif_continuity', {
        frame_paths: payload.framePaths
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
        featherPx?: number
        expandPx?: number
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
        crop_to_selection: payload.cropToSelection,
        feather_px: payload.featherPx ?? 0,
        expand_px: payload.expandPx ?? 0
      })
    }
  )

  ipcMain.handle(
    'art:prepareOutpaint',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        sourceImagePath: string
        padLeft: number
        padTop: number
        padRight: number
        padBottom: number
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const sess = storage.getSession(payload.sessionId)
      const outDir =
        ws && sess ? storage.getSessionAssetsDir(ws, sess) : storage.getCacheDir()
      return await python.call('prepare_outpaint_canvas', {
        source_image_path: payload.sourceImagePath,
        pad_left: payload.padLeft,
        pad_top: payload.padTop,
        pad_right: payload.padRight,
        pad_bottom: payload.padBottom,
        output_dir: outDir
      })
    }
  )

  ipcMain.handle(
    'art:renderPsdLayerThumb',
    async (_ev, payload: { psdPath: string; layerId: string; maxSize?: number }) => {
      return await python.call('render_psd_layer_thumb', {
        psd_path: payload.psdPath,
        layer_id: payload.layerId,
        thumb_dir: storage.getCacheDir(),
        max_size: payload.maxSize ?? 320
      })
    }
  )

  ipcMain.handle('art:listPsdBackups', async (_ev, payload: { sourcePsdPath: string }) => {
    const backupDir = path.join(storage.getCacheDir(), 'psd_backups')
    return await python.call('list_psd_backups', {
      source_psd_path: payload.sourcePsdPath,
      backup_dir: backupDir
    })
  })

  ipcMain.handle(
    'art:restorePsdBackup',
    async (ev, payload: { backupPath: string; targetPsdPath: string }) => {
      assertAuthorizedSender(ev)
      const backupDir = path.join(storage.getCacheDir(), 'psd_backups')
      const res = await python.call<Record<string, unknown>>('restore_psd_backup', {
        backup_path: payload.backupPath,
        target_psd_path: payload.targetPsdPath,
        backup_dir: backupDir
      })
      audit.append({
        category: 'rollback',
        action: 'restore_psd_backup',
        target: payload.targetPsdPath,
        summary: `Restored PSD backup ${path.basename(payload.backupPath)} -> ${path.basename(payload.targetPsdPath)}`,
        outcome: 'confirmed'
      })
      return res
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
        targetGroupId?: string
        targetLayerId?: string
        insertPosition?: 'top' | 'above_layer' | 'below_layer' | 'replace_layer' | 'clipping_mask'
        blendMode?: string
        clipping?: boolean
        nameTemplate?: string
        roleName?: string
        partName?: string
        expectedMtimeMs?: number
        backupRetention?: number
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const settings = storage.getSettings()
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

      const backupDir = path.join(storage.getCacheDir(), 'psd_backups')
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
        opacity: payload.opacity ?? 255,
        target_group_id: payload.targetGroupId || null,
        target_layer_id: payload.targetLayerId || null,
        insert_position: payload.insertPosition || 'top',
        blend_mode: payload.blendMode || 'normal',
        clipping: Boolean(payload.clipping),
        name_template: payload.nameTemplate || null,
        role_name: payload.roleName || null,
        part_name: payload.partName || null,
        expected_mtime_ms: payload.expectedMtimeMs ?? null,
        backup_dir: backupDir,
        backup_retention: payload.backupRetention ?? settings.psdBackupRetention ?? 5
      })

      audit.append({
        category: 'psd_write',
        action: `merge_${payload.mode}`,
        target: targetPsdPath,
        summary: `Merged layer "${String(result.layerName || payload.layerName)}" (${payload.insertPosition || 'top'}) into ${path.basename(targetPsdPath)}`,
        outcome: 'allowed'
      })

      return { canceled: false, ...result }
    }
  )

  ipcMain.handle(
    'art:exportPng',
    async (
      _ev,
      payload: {
        workspaceId: string
        imagePath: string
        suggestedName?: string
        model?: string
        prompt?: string
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const settings = storage.getSettings()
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
      if (settings.embedAiProvenanceMetadata || settings.watermarkExportedImages) {
        const stagedPath = path.join(path.dirname(saveRes.filePath), `.aritsia-${randomUUID()}.png`)
        try {
          await python.call('apply_ai_provenance_png', {
            source_path: payload.imagePath,
            output_path: stagedPath,
            embed_metadata: Boolean(settings.embedAiProvenanceMetadata),
            model: payload.model || 'AI',
            prompt_summary: (payload.prompt || '').slice(0, 240),
            add_watermark: Boolean(settings.watermarkExportedImages),
            watermark_text: 'AI Generated · Aritsia'
          })
          fs.renameSync(stagedPath, saveRes.filePath)
        } finally {
          fs.rmSync(stagedPath, { force: true })
        }
      } else {
        fs.copyFileSync(payload.imagePath, saveRes.filePath)
      }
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
      const safeSession = (payload.sessionId || 'draft').replace(/[^a-z0-9_-]/gi, '_')
      const outDir = path.join(storage.getCacheDir(), 'office_renders', safeSession)
      if (payload.filePath.toLowerCase().endsWith('.pdf')) {
        return renderPdfOfficeScreenshots(payload.filePath, {
          outputDir: outDir,
          pageIndexes: Array.from({ length: officeMaxPages(payload.maxPages, 30) }, (_, index) => index + 1),
          longScreenshot: payload.includeLongScreenshot ?? true
        })
      }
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

  ipcMain.handle('art:copyImageDataUrl', (event, payload: { dataUrl: string }) => {
    assertAuthorizedSender(event)
    const dataUrl = assertNonEmptyString(payload?.dataUrl, 'dataUrl', 48 * 1024 * 1024)
    if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('Expected a PNG image')
    const image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) throw new Error('Invalid PNG image')
    clipboard.writeImage(image)
  })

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

  // --- Generation History & Batch Archiver (F05 / F06) ---
  ipcMain.handle('history:list', (_ev, filter) => historyStore.list(filter))

  ipcMain.handle('history:add', (_ev, record) => historyStore.add(record))

  ipcMain.handle('history:updateTags', (_ev, id: string, tags: string[]) =>
    historyStore.updateTags(id, tags)
  )

  ipcMain.handle('history:delete', (_ev, id: string) => historyStore.delete(id))

  ipcMain.handle(
    'history:archiveBatch',
    (
      ev,
      payload: {
        workspaceId: string
        project: string
        role: string
        version: string
        template?: string
        items: Array<{
          imagePath: string
          name?: string
          size?: string
          role?: string
          version?: string
        }>
      }
    ) => {
      assertAuthorizedSender(ev)
      const ws = storage.getWorkspace(payload.workspaceId)
      const primaryFolder = ws?.primaryFolder || storage.getStorageRoot()
      return historyStore.archiveBatchAssets({
        workspacePrimaryFolder: primaryFolder,
        project: payload.project,
        role: payload.role,
        version: payload.version,
        template: payload.template,
        items: payload.items
      })
    }
  )

  // --- Cache Lifecycle Manager (F18) ---
  ipcMain.handle('cache:getStats', (ev) => {
    assertAuthorizedSender(ev)
    return cacheManager.getStats()
  })

  ipcMain.handle('cache:clear', (ev, includeBackups = false) => {
    assertAuthorizedSender(ev)
    return cacheManager.clear(Boolean(includeBackups))
  })

  ipcMain.handle('cache:prune', (ev, maxCacheMb?: number) => {
    assertAuthorizedSender(ev)
    const limit = typeof maxCacheMb === 'number' ? maxCacheMb : storage.getSettings().maxCacheMb || 1024
    return cacheManager.pruneToQuota(limit, false)
  })

  // --- Two-Phase Workspace Write Staging (F15) ---
  ipcMain.handle('staging:list', (ev, sessionId?: string) => {
    assertAuthorizedSender(ev)
    return stagingManager.list(sessionId)
  })

  ipcMain.handle('staging:commit', (ev, id: string) => {
    assertAuthorizedSender(ev)
    const res = stagingManager.commit(id)
    if (res.ok && res.targetPath) {
      audit.append({
        category: 'tool_call',
        action: 'staging_commit',
        target: res.targetPath,
        summary: `Committed staged write to ${path.basename(res.targetPath)}`,
        outcome: 'confirmed'
      })
    }
    return res
  })

  ipcMain.handle('staging:discard', (ev, id: string) => {
    assertAuthorizedSender(ev)
    return stagingManager.discard(id)
  })

  ipcMain.handle('staging:discardAll', (ev, sessionId?: string) => {
    assertAuthorizedSender(ev)
    return stagingManager.discardAll(sessionId)
  })

  // --- Checkpoints & Redacted Trace Export (F16) ---
  ipcMain.handle('checkpoint:list', (ev, sessionId?: string) => {
    assertAuthorizedSender(ev)
    return checkpointManager.list(sessionId)
  })

  ipcMain.handle(
    'checkpoint:exportTrace',
    async (ev, payload: { sessionId: string; format: 'json' | 'html' }) => {
      assertAuthorizedSender(ev)
      const sess = storage.getSession(payload.sessionId)
      if (!sess) return { canceled: true }
      const content = buildRedactedTraceExport({
        sessionTitle: sess.title,
        sessionId: sess.id,
        events: sess.traceEvents || [],
        format: payload.format
      })
      const ext = payload.format === 'html' ? 'html' : 'json'
      const win = getMainWindow()
      const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(storage.getStorageRoot(), `aritsia_trace_${Date.now()}.${ext}`),
        filters: [
          {
            name: payload.format === 'html' ? 'HTML Report (*.html)' : 'JSON Trace (*.json)',
            extensions: [ext]
          }
        ]
      })
      if (saveRes.canceled || !saveRes.filePath) return { canceled: true }
      fs.writeFileSync(saveRes.filePath, content, 'utf-8')
      return { canceled: false, outputPath: saveRes.filePath }
    }
  )

  // --- Unified Task Queue Controls (F10) ---
  ipcMain.handle('queue:list', (ev) => {
    assertAuthorizedSender(ev)
    return { paused: taskQueue.isPaused(), tasks: taskQueue.listTasks() }
  })

  ipcMain.handle('queue:pause', (ev) => {
    assertAuthorizedSender(ev)
    taskQueue.pause()
    return true
  })

  ipcMain.handle('queue:resume', (ev) => {
    assertAuthorizedSender(ev)
    taskQueue.resume()
    return true
  })

  ipcMain.handle('queue:cancel', (ev, taskId: string) => {
    assertAuthorizedSender(ev)
    return taskQueue.cancel(taskId)
  })

  // --- Usage Statistics ---
  ipcMain.handle('stats:getOverview', (_ev, range: StatsRange) => {
    return usageStore.getOverview(range)
  })
}
