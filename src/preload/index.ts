import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  ApiEndpointConfig,
  AppSettings,
  AttachmentItem,
  ControlMode,
  GifDisassembleResult,
  ImageGenEvent,
  ImageGenerationDefaults,
  IterationGoal,
  McpServerConfig,
  McpServerRuntimeState,
  McpTerminalShell,
  ModelCatalog,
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
  toFileUrl: (absPath, variant) => {
    if (!absPath) return ''
    return `aritsia-file://local?path=${encodeURIComponent(absPath)}${variant === 'thumbnail' ? '&thumbnail=1' : ''}`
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
    update: (patch: Partial<AppSettings>, options?: { verifySecrets?: boolean }): Promise<AppSettings> =>
      ipcRenderer.invoke('settings:update', patch, options),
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

  mcp: {
    inspectMcpb: (mcpbPath: string) => ipcRenderer.invoke('mcp:inspectMcpb', mcpbPath),
    importMcpb: (mcpbPath: string): Promise<McpServerConfig> =>
      ipcRenderer.invoke('mcp:importMcpb', mcpbPath),
    listStates: (): Promise<McpServerRuntimeState[]> => ipcRenderer.invoke('mcp:listStates'),
    testServer: (config: McpServerConfig): Promise<McpServerRuntimeState> =>
      ipcRenderer.invoke('mcp:testServer', config),
    syncServers: (configs: McpServerConfig[]): Promise<McpServerRuntimeState[]> =>
      ipcRenderer.invoke('mcp:syncServers', configs),
    stopServer: (serverId: string): Promise<boolean> =>
      ipcRenderer.invoke('mcp:stopServer', serverId),
    detectShells: (): Promise<McpTerminalShell[]> => ipcRenderer.invoke('mcp:detectShells')
  },

  security: {
    recordModeApproval: (decision) => ipcRenderer.invoke('security:recordModeApproval', decision),
    getSecretStatus: () => ipcRenderer.invoke('security:getSecretStatus'),
    onSecretStatusChanged: (callback: () => void) => {
      const listener = () => callback()
      ipcRenderer.on('security:secretStatusChanged', listener)
      return () => { ipcRenderer.removeListener('security:secretStatusChanged', listener) }
    },
    deleteProviderSecret: (providerId: string) =>
      ipcRenderer.invoke('security:deleteProviderSecret', providerId),
    listAuditLogs: (limit?: number) => ipcRenderer.invoke('security:listAuditLogs', limit),
    verifyAuditChain: () => ipcRenderer.invoke('security:verifyAuditChain'),
    clearAuditLogs: () => ipcRenderer.invoke('security:clearAuditLogs'),
    exportAuditReport: (redactPaths?: boolean) =>
      ipcRenderer.invoke('security:exportAuditReport', redactPaths),
    listNetworkAudit: (limit?: number) => ipcRenderer.invoke('security:listNetworkAudit', limit),
    clearNetworkAudit: () => ipcRenderer.invoke('security:clearNetworkAudit'),
    exportSafeConfig: () => ipcRenderer.invoke('security:exportSafeConfig'),
    importSafeConfig: () => ipcRenderer.invoke('security:importSafeConfig')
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
      patch: Partial<Omit<Workspace, 'id' | 'createdAt'>>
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
    getProviderUsage: provider => ipcRenderer.invoke('openai:getProviderUsage', provider),
    testProviderModel: (provider, probe) => ipcRenderer.invoke('openai:testProviderModel', provider, probe),
    generateTitle: (input) => ipcRenderer.invoke('openai:generateTitle', input),
    fetchModels: (
      config: ApiEndpointConfig & { imageApiType?: string },
      fallbackBaseUrl?: string
    ): Promise<ModelCatalog> =>
      ipcRenderer.invoke('openai:fetchModels', config, fallbackBaseUrl),

    checkProviderHealth: (
      config: ApiEndpointConfig & { imageApiType?: string },
      fallbackBaseUrl?: string,
      expectedModel?: string
    ) => ipcRenderer.invoke('openai:checkProviderHealth', config, fallbackBaseUrl, expectedModel),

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
      imageDefaults?: ImageGenerationDefaults
      activeGoal?: IterationGoal | null
      history: TimelineItem[]
    }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('openai:sendText', payload),

    generateImage: (payload) => ipcRenderer.invoke('openai:generateImage', payload),

    pauseTask: (requestId) => ipcRenderer.invoke('openai:pauseTask', requestId),
    saveTaskPlan: (requestId, taskId, plan) => ipcRenderer.invoke('openai:saveTaskPlan', requestId, taskId, plan),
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

    reassembleGif: (payload) => ipcRenderer.invoke('art:reassembleGif', payload),

    analyzeGifContinuity: (payload) => ipcRenderer.invoke('art:analyzeGifContinuity', payload),

    extractSelection: (payload) => ipcRenderer.invoke('art:extractSelection', payload),

    prepareOutpaint: (payload) => ipcRenderer.invoke('art:prepareOutpaint', payload),

    renderPsdLayerThumb: (payload) => ipcRenderer.invoke('art:renderPsdLayerThumb', payload),

    listPsdBackups: (payload) => ipcRenderer.invoke('art:listPsdBackups', payload),

    restorePsdBackup: (payload) => ipcRenderer.invoke('art:restorePsdBackup', payload),

    mergeToPsd: (payload) => ipcRenderer.invoke('art:mergeToPsd', payload),

    exportLayeredSvg: (payload) => ipcRenderer.invoke('art:exportLayeredSvg', payload),
    exportPng: (payload) => ipcRenderer.invoke('art:exportPng', payload),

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

    copyImageDataUrl: (payload: { dataUrl: string }) =>
      ipcRenderer.invoke('art:copyImageDataUrl', payload),

    stageDataUrlPng: (payload: {
      sessionId: string
      dataUrl: string
      suggestedName?: string
    }): Promise<{ path: string }> =>
      ipcRenderer.invoke('art:stageDataUrlPng', payload)
  },

  history: {
    list: (filter) => ipcRenderer.invoke('history:list', filter),
    add: (record) => ipcRenderer.invoke('history:add', record),
    updateTags: (id, tags) => ipcRenderer.invoke('history:updateTags', id, tags),
    delete: (id) => ipcRenderer.invoke('history:delete', id),
    archiveBatch: (payload) => ipcRenderer.invoke('history:archiveBatch', payload)
  },

  cache: {
    getStats: () => ipcRenderer.invoke('cache:getStats'),
    clear: (includeBackups?: boolean) => ipcRenderer.invoke('cache:clear', includeBackups),
    prune: (maxCacheMb?: number) => ipcRenderer.invoke('cache:prune', maxCacheMb)
  },

  staging: {
    list: (sessionId?: string) => ipcRenderer.invoke('staging:list', sessionId),
    commit: (id: string) => ipcRenderer.invoke('staging:commit', id),
    discard: (id: string) => ipcRenderer.invoke('staging:discard', id),
    discardAll: (sessionId?: string) => ipcRenderer.invoke('staging:discardAll', sessionId)
  },

  checkpoint: {
    list: (sessionId?: string) => ipcRenderer.invoke('checkpoint:list', sessionId),
    exportTrace: (payload: { sessionId: string; format: 'json' | 'html' }) =>
      ipcRenderer.invoke('checkpoint:exportTrace', payload)
  },

  queue: {
    list: () => ipcRenderer.invoke('queue:list'),
    pause: () => ipcRenderer.invoke('queue:pause'),
    resume: () => ipcRenderer.invoke('queue:resume'),
    cancel: (taskId: string) => ipcRenderer.invoke('queue:cancel', taskId)
  },

  stats: {
    getOverview: (range: StatsRange): Promise<StatsOverview> =>
      ipcRenderer.invoke('stats:getOverview', range)
  }
}

export type { AritsiaBridge }

contextBridge.exposeInMainWorld('aritsia', aritsiaApi)
