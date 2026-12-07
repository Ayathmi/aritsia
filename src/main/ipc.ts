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
  PsdInspectResult,
  Session,
  StatsRange,
  TextStreamEvent,
  TimelineItem
} from '@shared/types'
import { filterImageModels, filterTextModels, type ModelVendor } from '@shared/models'
import { StorageManager } from './storage'
import { UsageStore } from './usage-store'
import { PythonRuntimeManager } from './python-runtime'
import { McpClientManager, importMcpbBundle } from './mcp-manager'
import { fetchVendorLogoPath } from './vendor-logos'
import {
  fetchOpenAIModels,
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
  mcpManager: McpClientManager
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
          name: 'Supported Art Files',
          extensions: ['psd', 'png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif']
        },
        { name: 'Photoshop Document', extensions: ['psd'] },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif'] }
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
        itemId: string
        model: string
        reasoningEffort?: string
        controlMode?: ControlMode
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

      const controller = new AbortController()
      activeAbortControllers.set(payload.requestId, controller)

      const startedAt = Date.now()
      const emit = (ev: TextStreamEvent) => sendToRenderer('openai:textEvent', ev)
      const controlMode: ControlMode = payload.controlMode || settings.controlMode || 'read_only'
      const mcpTools = mcpManager.getAllDiscoveredTools()

      const toolCtx: AgentToolContext = {
        requestId: payload.requestId,
        workspaceId: payload.workspaceId,
        sessionId: payload.sessionId,
        itemId: payload.itemId,
        controlMode,
        imageModel: payload.imageModel || settings.defaultImageModel,
        imageDefaults: payload.imageDefaults || {
          size: 'auto',
          quality: 'auto',
          background: 'auto',
          n: 1
        },
        settings,
        history: payload.history,
        primaryPsdPath: payload.primaryPsdPath,
        currentGoal: payload.activeGoal ?? null,
        generatedDir,
        signal: controller.signal,
        storage,
        usageStore,
        python,
        mcpManager,
        emitText: emit,
        generatedCountThisTurn: 0
      }

      try {
        const outcome = await runTextStreamWithRetry({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          settings,
          model: payload.model,
          reasoningEffort: payload.reasoningEffort,
          controlMode,
          activeGoal: payload.activeGoal ?? null,
          mcpTools,
          history: payload.history,
          generatedDir,
          signal: controller.signal,
          emit,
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
          durationMs: Date.now() - startedAt
        })

        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          type: 'done',
          responseId: outcome.responseId,
          usage: outcome.usage,
          tokensPerSecond: outcome.usage.tokensPerSecond
        })

        return { ok: true, outcome }
      } catch (err) {
        const aborted = isAbortError(err)
        const errMsg = err instanceof Error ? err.message : String(err)
        if (!aborted) {
          usageStore.record({
            kind: 'text',
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            model: payload.model,
            success: false,
            durationMs: Date.now() - startedAt,
            error: errMsg
          })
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
      }
    }
  )

  // --- OpenAI Image Generation Request (Images API / Responses API Image Tool) ---
  ipcMain.handle(
    'openai:generateImage',
    async (
      _ev,
      payload: {
        requestId: string
        workspaceId: string
        sessionId: string
        itemId: string
        params: ImageGenerationParams
      }
    ) => {
      const settings = storage.getSettings()
      const ws = storage.getWorkspace(payload.workspaceId)
      const generatedDir = ws ? storage.getWorkspaceGeneratedDir(ws) : storage.getCacheDir()

      const controller = new AbortController()
      activeAbortControllers.set(payload.requestId, controller)
      const startedAt = Date.now()
      const emit = (ev: ImageGenEvent) => sendToRenderer('openai:imageEvent', ev)

      try {
        // Ensure BMP/GIF attachments are normalized to PNG so OpenAI Images API accepts them reliably
        const normalizedAttachments: AttachmentItem[] = []
        for (const att of payload.params.attachments || []) {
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
          params: { ...payload.params, attachments: normalizedAttachments },
          generatedDir,
          signal: controller.signal,
          emit
        })

        // Inspect image dimensions via Python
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
      const ws = storage.getWorkspace(payload.workspaceId)
      const sess = storage.getSession(payload.sessionId)
      const outDir =
        ws && sess ? storage.getSessionAssetsDir(ws, sess) : storage.getCacheDir()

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
        sourcePath: payload.psdPath,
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

  // --- Usage Statistics ---
  ipcMain.handle('stats:getOverview', (_ev, range: StatsRange) => {
    return usageStore.getOverview(range)
  })
}
