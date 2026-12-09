import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  ApiEndpointConfig,
  AppSettings,
  AttachmentItem,
  ControlMode,
  GifDisassembleResult,
  ImageGenEvent,
  ImageGenerationParams,
  IterationGoal,
  McpServerConfig,
  McpServerRuntimeState,
  McpTerminalShell,
  OfficeRenderResult,
  PythonRuntimeStatus,
  Session,
  StatsOverview,
  StatsRange,
  SubAgentSession,
  TextStreamEvent,
  TimelineItem,
  Workspace,
  WorkspaceFileEntry
} from '@shared/types'
import type { ModelVendor } from '@shared/models'
import type { AritsiaBridge } from '@shared/bridge-types'

export const aritsiaApi: AritsiaBridge = {
  platform: process.platform as NodeJS.Platform | 'android',
  // File drag-and-drop path resolution for Electron 32+ (contextIsolation safe)
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return (file as File & { path?: string }).path || ''
    }
  },

  // Safe local asset URL builder for <img> & Canvas
  toFileUrl: (absPath: string): string => {
    if (!absPath) return ''
    return `aritsia-file://local?path=${encodeURIComponent(absPath)}`
  },

  // Window Controls
  window: {
    minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
    maximizeToggle: (): Promise<boolean> => ipcRenderer.invoke('window:maximizeToggle'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized'),
    close: (): Promise<void> => ipcRenderer.invoke('window:close'),
    onMaximizedChanged: (cb: (isMax: boolean) => void): (() => void) => {
      const listener = (_ev: Electron.IpcRendererEvent, isMax: boolean) => cb(isMax)
      ipcRenderer.on('window:maximizedChanged', listener)
      return () => ipcRenderer.removeListener('window:maximizedChanged', listener)
    },
    onTrayNavigate: (
      cb: (
        target:
          | { kind: 'settings' }
          | { kind: 'agent'; sessionId: string; agentId: string | null }
      ) => void
    ): (() => void) => {
      const listener = (
        _ev: Electron.IpcRendererEvent,
        target:
          | { kind: 'settings' }
          | { kind: 'agent'; sessionId: string; agentId: string | null }
      ) => cb(target)
      ipcRenderer.on('tray:navigate', listener)
      return () => ipcRenderer.removeListener('tray:navigate', listener)
    },
    onSharedFiles: (_cb: (paths: string[]) => void): (() => void) => {
      return () => {}
    }
  },

  python: {
    status: (): Promise<PythonRuntimeStatus> => ipcRenderer.invoke('python:status')
  },

  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
    update: (patch: Partial<AppSettings>): Promise<AppSettings> =>
      ipcRenderer.invoke('settings:update', patch),
    migrateStorage: (newRoot: string): Promise<AppSettings> =>
      ipcRenderer.invoke('settings:migrateStorage', newRoot)
  },

  dialog: {
    pickFolders: (multi = true): Promise<string[]> =>
      ipcRenderer.invoke('dialog:pickFolders', multi),
    pickArtFiles: (defaultPath?: string): Promise<string[]> =>
      ipcRenderer.invoke('dialog:pickArtFiles', defaultPath),
    pickPsdFile: (defaultPath?: string): Promise<string | null> =>
      ipcRenderer.invoke('dialog:pickPsdFile', defaultPath),
    pickMcpbFile: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickMcpbFile')
  },

  logo: {
    getVendorUrl: (vendor: ModelVendor): Promise<string | null> =>
      ipcRenderer.invoke('logo:getVendorUrl', vendor)
  },

  mcp: {
    importMcpb: (mcpbPath: string): Promise<McpServerConfig> =>
      ipcRenderer.invoke('mcp:importMcpb', mcpbPath),
    listStates: (): Promise<McpServerRuntimeState[]> => ipcRenderer.invoke('mcp:listStates'),
    testServer: (config: McpServerConfig): Promise<McpServerRuntimeState> =>
      ipcRenderer.invoke('mcp:testServer', config),
    syncServers: (configs: McpServerConfig[]): Promise<McpServerRuntimeState[]> =>
      ipcRenderer.invoke('mcp:syncServers', configs),
    detectShells: (): Promise<McpTerminalShell[]> => ipcRenderer.invoke('mcp:detectShells')
  },

  agent: {
    answerAsk: (payload: { askId: string; answer: string; skipped: boolean }): Promise<boolean> =>
      ipcRenderer.invoke('agent:answerAsk', payload),
    stopSubAgent: (payload: {
      sessionId: string
      targetAgentId: string
      reason?: string
    }): Promise<{ ok: boolean; error?: string; subAgent?: SubAgentSession }> =>
      ipcRenderer.invoke('agent:stopSubAgent', payload),
    compactContext: (payload: {
      sessionId: string
      agentId?: string
      providerId?: string
      model: string
      items: TimelineItem[]
    }): Promise<{
      beforeItemId: string
      compactedCount: number
      estimatedSavedTokens: number
      summary: string
    } | null> => ipcRenderer.invoke('agent:compactContext', payload)
  },

  shell: {
    revealPath: (targetPath: string): Promise<void> =>
      ipcRenderer.invoke('shell:revealPath', targetPath)
  },

  workspace: {
    list: (): Promise<Workspace[]> => ipcRenderer.invoke('workspace:list'),
    create: (input: { name?: string; folders: string[]; primaryFolder: string }): Promise<Workspace> =>
      ipcRenderer.invoke('workspace:create', input),
    update: (
      id: string,
      patch: { name?: string; folders?: string[]; primaryFolder?: string }
    ): Promise<Workspace> => ipcRenderer.invoke('workspace:update', id, patch),
    delete: (id: string): Promise<boolean> => ipcRenderer.invoke('workspace:delete', id),
    scanFiles: (workspaceId: string): Promise<WorkspaceFileEntry[]> =>
      ipcRenderer.invoke('workspace:scanFiles', workspaceId)
  },

  session: {
    list: (): Promise<Session[]> => ipcRenderer.invoke('session:list'),
    create: (input: { workspaceId: string; kind: 'flow' | 'chat'; title?: string }): Promise<Session> =>
      ipcRenderer.invoke('session:create', input),
    save: (session: Session): Promise<Session> => ipcRenderer.invoke('session:save', session),
    delete: (id: string): Promise<boolean> => ipcRenderer.invoke('session:delete', id)
  },

  openai: {
    fetchModels: (
      config: ApiEndpointConfig,
      fallbackBaseUrl?: string
    ): Promise<{ all: string[]; textModels: string[]; imageModels: string[] }> =>
      ipcRenderer.invoke('openai:fetchModels', config, fallbackBaseUrl),

    sendText: (payload: {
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
    }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('openai:sendText', payload),

    generateImage: (payload: {
      requestId: string
      workspaceId: string
      sessionId: string
      itemId: string
      providerId?: string
      params: ImageGenerationParams
    }): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('openai:generateImage', payload),

    abort: (requestId: string): Promise<boolean> => ipcRenderer.invoke('openai:abort', requestId),

    onTextEvent: (cb: (ev: TextStreamEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, ev: TextStreamEvent) => cb(ev)
      ipcRenderer.on('openai:textEvent', listener)
      return () => ipcRenderer.removeListener('openai:textEvent', listener)
    },

    onImageEvent: (cb: (ev: ImageGenEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, ev: ImageGenEvent) => cb(ev)
      ipcRenderer.on('openai:imageEvent', listener)
      return () => ipcRenderer.removeListener('openai:imageEvent', listener)
    }
  },

  art: {
    inspectFile: (filePath: string): Promise<AttachmentItem> =>
      ipcRenderer.invoke('art:inspectFile', filePath),

    exportPsdLayers: (payload: {
      workspaceId: string
      sessionId: string
      psdPath: string
      layerIds: string[]
      applyStyles: boolean
      keepCanvasSize: boolean
    }): Promise<AttachmentItem[]> => ipcRenderer.invoke('art:exportPsdLayers', payload),

    disassembleGif: (payload: {
      workspaceId: string
      sessionId: string
      gifPath: string
    }): Promise<GifDisassembleResult> => ipcRenderer.invoke('art:disassembleGif', payload),

    reassembleGif: (payload: {
      workspaceId: string
      framePaths: string[]
      durations: number[]
      loop?: number
    }): Promise<{ outputPath: string; frameCount: number } | null> =>
      ipcRenderer.invoke('art:reassembleGif', payload),

    extractSelection: (payload: {
      workspaceId: string
      sessionId: string
      sourceImagePath: string
      maskPngBase64: string
      cropToSelection: boolean
    }): Promise<{
      extractedPath: string
      inpaintMaskPath: string
      width: number
      height: number
      sourceWidth: number
      sourceHeight: number
      bbox: { left: number; top: number; right: number; bottom: number; width: number; height: number }
    }> => ipcRenderer.invoke('art:extractSelection', payload),

    mergeToPsd: (payload: {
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
    }): Promise<{ canceled: boolean; outputPath?: string; layerName?: string }> =>
      ipcRenderer.invoke('art:mergeToPsd', payload),

    exportPng: (payload: {
      workspaceId: string
      imagePath: string
      suggestedName?: string
    }): Promise<{ canceled: boolean; outputPath?: string }> =>
      ipcRenderer.invoke('art:exportPng', payload),

    renderOfficeScreenshots: (payload: {
      workspaceId: string
      sessionId: string
      filePath: string
      maxPages?: number
      includeLongScreenshot?: boolean
    }): Promise<OfficeRenderResult> =>
      ipcRenderer.invoke('art:renderOfficeScreenshots', payload),

    exportDataUrlPng: (payload: {
      workspaceId: string
      dataUrl: string
      suggestedName?: string
    }): Promise<{ canceled: boolean; outputPath?: string }> =>
      ipcRenderer.invoke('art:exportDataUrlPng', payload),

    stageDataUrlPng: (payload: {
      sessionId: string
      dataUrl: string
      suggestedName?: string
    }): Promise<{ path: string }> =>
      ipcRenderer.invoke('art:stageDataUrlPng', payload)
  },

  stats: {
    getOverview: (range: StatsRange): Promise<StatsOverview> =>
      ipcRenderer.invoke('stats:getOverview', range)
  }
}

export type { AritsiaBridge }

contextBridge.exposeInMainWorld('aritsia', aritsiaApi)
