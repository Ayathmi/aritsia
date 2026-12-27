import type { ProviderHealthCheckResult, ProviderUsage, ModelProbe, ProbeResult } from './provider-check'
import type {
  ApiEndpointConfig,
  ProviderConfig,
  AppSettings,
  AttachmentItem,
  AuditLogEntry,
  ControlMode,
  ExecutionCheckpoint,
  GeneratedImageItem,
  GenerationRecord,
  GifDisassembleResult,
  ImageGenEvent,
  ImageGenerationDefaults,
  ImageGenerationParams,
  IterationGoal,
  McpServerConfig,
  McpServerRuntimeState,
  McpTerminalShell,
  ModelCatalog,
  NetworkAuditEntry,
  OfficeRenderResult,
  PythonRuntimeStatus,
  SecretProtectionStatus,
  Session,
  StatsOverview,
  StatsRange,
  SubAgentSession,
  TextStreamEvent,
  TimelineItem,
  Workspace,
  WorkspaceFileEntry
} from './types'

export type AritsiaPlatform = 'win32' | 'darwin' | 'linux' | 'android' | string

export interface GenerateImageRequest {
  requestId: string
  workspaceId: string
  sessionId: string
  itemId: string
  providerId?: string
  purpose?: 'batch'
  batch?: { index: number; total: number; failed: number }
  params: ImageGenerationParams
}

export interface ModeApproval {
  from: ControlMode
  to: ControlMode
  approved: boolean
  durationMs: number
}

export interface AritsiaBridge {
  platform: AritsiaPlatform
  getPathForFile: (file: File) => string
  toFileUrl: (absPath: string, variant?: 'thumbnail') => string

  window: {
    minimize: () => Promise<void>
    maximizeToggle: () => Promise<boolean>
    isMaximized: () => Promise<boolean>
    close: () => Promise<void>
    onMaximizedChanged: (cb: (isMax: boolean) => void) => () => void
    onTrayNavigate: (
      cb: (
        target:
          | { kind: 'settings' }
          | { kind: 'agent'; sessionId: string; agentId: string | null }
      ) => void
    ) => () => void
    onSharedFiles: (cb: (paths: string[]) => void) => () => void
    onOpenJson?: (cb: (paths: string[]) => void) => () => void
  }

  python: {
    status: () => Promise<PythonRuntimeStatus>
  }

  settings: {
    get: () => Promise<AppSettings>
    update: (patch: Partial<AppSettings>, options?: { verifySecrets?: boolean }) => Promise<AppSettings>
    migrateStorage: (newRoot: string) => Promise<AppSettings>
  }

  dialog: {
    pickFolders: (multi?: boolean) => Promise<string[]>
    pickArtFiles: (defaultPath?: string) => Promise<string[]>
    pickImages?: () => Promise<string[]>
    pickPsdFile: (defaultPath?: string) => Promise<string | null>
    pickMcpbFile: () => Promise<string | null>
  }

  mcp: {
    inspectMcpb?: (mcpbPath: string) => Promise<{
      fileName: string
      sha256: string
      sizeBytes: number
      name: string
      displayName: string
      description: string
      command: string
      args: string[]
      envKeys: string[]
      dangerousWarning?: string
    }>
    importMcpb: (mcpbPath: string) => Promise<McpServerConfig>
    listStates: () => Promise<McpServerRuntimeState[]>
    testServer: (config: McpServerConfig) => Promise<McpServerRuntimeState>
    syncServers: (configs: McpServerConfig[]) => Promise<McpServerRuntimeState[]>
    stopServer?: (serverId: string) => Promise<boolean>
    detectShells: () => Promise<McpTerminalShell[]>
  }

  security: {
    recordModeApproval: (decision: ModeApproval) => Promise<void>
    getSecretStatus: () => Promise<SecretProtectionStatus>
    onSecretStatusChanged: (cb: () => void) => () => void
    deleteProviderSecret: (providerId: string) => Promise<boolean>
    listAuditLogs: (limit?: number) => Promise<AuditLogEntry[]>
    verifyAuditChain: () => Promise<{ valid: boolean; checkedCount: number; brokenAtId?: string }>
    clearAuditLogs: () => Promise<boolean>
    exportAuditReport: (redactPaths?: boolean) => Promise<{
      canceled: boolean
      outputPath?: string
      privacyFindings: Array<{ kind: string; count: number }>
    }>
    listNetworkAudit: (limit?: number) => Promise<NetworkAuditEntry[]>
    clearNetworkAudit: () => Promise<boolean>
    exportSafeConfig: () => Promise<{ canceled: boolean; outputPath?: string }>
    readOpenedJson?: (path: string) => Promise<string>
    releaseOpenedJson?: (path: string) => Promise<void>
    importSafeConfig: (openedPath?: string) => Promise<{
      canceled: boolean
      importedProviders?: number
      settings?: AppSettings
    }>
  }

  agent: {
    answerAsk: (payload: { askId: string; answer: string; skipped: boolean }) => Promise<boolean>
    stopSubAgent: (payload: {
      sessionId: string
      targetAgentId: string
      reason?: string
    }) => Promise<{ ok: boolean; error?: string; subAgent?: SubAgentSession }>
    compactContext: (payload: {
      sessionId: string
      agentId?: string
      providerId?: string
      model: string
      items: TimelineItem[]
    }) => Promise<{
      beforeItemId: string
      compactedCount: number
      estimatedSavedTokens: number
      summary: string
    } | null>
  }

  shell: {
    revealPath: (targetPath: string) => Promise<void>
  }

  workspace: {
    list: () => Promise<Workspace[]>
    create: (input: { name?: string; folders: string[]; primaryFolder: string }) => Promise<Workspace>
    update: (
      id: string,
      patch: Partial<Omit<Workspace, 'id' | 'createdAt'>>
    ) => Promise<Workspace>
    delete: (id: string) => Promise<boolean>
    scanFiles: (workspaceId: string) => Promise<WorkspaceFileEntry[]>
  }

  session: {
    list: () => Promise<Session[]>
    create: (input: { workspaceId: string; kind: 'flow' | 'chat'; title?: string }) => Promise<Session>
    save: (session: Session) => Promise<Session>
    delete: (id: string) => Promise<boolean>
  }

  openai: {
    generateTitle: (input: { model: string; providerId?: string; prompt: string }) => Promise<string>
    fetchModels: (
      config: ApiEndpointConfig & { imageApiType?: string },
      fallbackBaseUrl?: string
    ) => Promise<ModelCatalog>

    checkProviderHealth: (
      config: ApiEndpointConfig & { imageApiType?: string },
      fallbackBaseUrl?: string,
      expectedModel?: string
    ) => Promise<ProviderHealthCheckResult>
    getProviderUsage: (provider: ProviderConfig) => Promise<ProviderUsage>
    testProviderModel: (provider: ProviderConfig, probe: ModelProbe) => Promise<ProbeResult>

    sendText: (payload: {
      taskRun?: import('./agent-task').TaskResume
      taskPlan?: import('./agent-task').TaskPlan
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
    }) => Promise<{ ok: boolean; error?: string }>

    generateImage: (payload: GenerateImageRequest) => Promise<{
      ok: boolean
      images?: GeneratedImageItem[]
      error?: string
    }>

    pauseTask: (requestId: string) => Promise<boolean>
    saveTaskPlan: (requestId: string, taskId: string, plan: import('./agent-task').TaskPlan) => Promise<boolean>
    abort: (requestId: string) => Promise<boolean>
    onTextEvent: (cb: (ev: TextStreamEvent) => void) => () => void
    onImageEvent: (cb: (ev: ImageGenEvent) => void) => () => void
  }

  art: {
    inspectFile: (filePath: string) => Promise<AttachmentItem>

    exportPsdLayers: (payload: {
      workspaceId: string
      sessionId: string
      psdPath: string
      layerIds: string[]
      applyStyles: boolean
      keepCanvasSize: boolean
    }) => Promise<AttachmentItem[]>

    disassembleGif: (payload: {
      workspaceId: string
      sessionId: string
      gifPath: string
    }) => Promise<GifDisassembleResult>

    reassembleGif: (payload: {
      workspaceId: string
      framePaths: string[]
      durations: number[]
      loop?: number
      outputFormat?: 'gif' | 'webp'
      disposals?: number[]
      replaceMap?: Record<number, string>
    }) => Promise<{ outputPath: string; frameCount: number; format?: string } | null>

    analyzeGifContinuity?: (payload: { framePaths: string[] }) => Promise<{
      frameCount: number
      averageDiff: number
      anomalies: Array<{ fromIndex: number; toIndex: number; score: number }>
    }>

    extractSelection: (payload: {
      workspaceId: string
      sessionId: string
      sourceImagePath: string
      maskPngBase64: string
      cropToSelection: boolean
      featherPx?: number
      expandPx?: number
    }) => Promise<{
      extractedPath: string
      inpaintMaskPath: string
      width: number
      height: number
      sourceWidth: number
      sourceHeight: number
      bbox: { left: number; top: number; right: number; bottom: number; width: number; height: number }
    }>

    prepareOutpaint?: (payload: {
      workspaceId: string
      sessionId: string
      sourceImagePath: string
      padLeft: number
      padTop: number
      padRight: number
      padBottom: number
    }) => Promise<{
      canvasPath: string
      inpaintMaskPath: string
      width: number
      height: number
      sourceWidth: number
      sourceHeight: number
      bbox: { left: number; top: number; right: number; bottom: number; width: number; height: number }
    }>

    renderPsdLayerThumb?: (payload: {
      psdPath: string
      layerId: string
      maxSize?: number
    }) => Promise<{ layerId: string; previewPath: string; width: number; height: number }>

    listPsdBackups?: (payload: {
      sourcePsdPath: string
    }) => Promise<Array<{ path: string; name: string; mtimeMs: number; size: number }>>

    restorePsdBackup?: (payload: {
      backupPath: string
      targetPsdPath: string
    }) => Promise<{ ok: boolean; targetPath: string; preRestoreBackup?: string }>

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
    }) => Promise<{
      canceled: boolean
      outputPath?: string
      layerName?: string
      backupPath?: string | null
      mtimeMs?: number
    }>

    exportLayeredSvg: (payload: {
      workspaceId: string
      svgPath: string
    }) => Promise<{ canceled: boolean; outputPath?: string }>

    exportPng: (payload: {
      workspaceId: string
      imagePath: string
      suggestedName?: string
      model?: string
      prompt?: string
    }) => Promise<{ canceled: boolean; outputPath?: string }>

    renderOfficeScreenshots: (payload: {
      workspaceId: string
      sessionId: string
      filePath: string
      maxPages?: number
      includeLongScreenshot?: boolean
    }) => Promise<OfficeRenderResult>

    exportDataUrlPng: (payload: {
      workspaceId: string
      dataUrl: string
      suggestedName?: string
    }) => Promise<{ canceled: boolean; outputPath?: string }>

    shareImage?: (payload: { path: string }) => Promise<void>
    copyImageDataUrl?: (payload: { dataUrl: string }) => Promise<void>

    stageDataUrlPng: (payload: {
      sessionId: string
      dataUrl: string
      suggestedName?: string
    }) => Promise<{ path: string }>
  }

  history?: {
    list: (filter?: {
      query?: string
      workspaceId?: string
      sessionId?: string
      tag?: string
      model?: string
      limit?: number
    }) => Promise<GenerationRecord[]>
    add: (
      record: Omit<GenerationRecord, 'id' | 'timestamp' | 'referenceImageHashes'> & {
        referenceImagePaths?: string[]
        referenceImageHashes?: string[]
      }
    ) => Promise<GenerationRecord>
    updateTags: (id: string, tags: string[]) => Promise<GenerationRecord | null>
    delete: (id: string) => Promise<boolean>
    archiveBatch: (payload: {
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
    }) => Promise<{ targetRoot: string; archived: Array<{ sourcePath: string; targetPath: string }> }>
  }

  cache?: {
    getStats: () => Promise<{
      cacheDir: string
      totalBytes: number
      fileCount: number
      breakdown: {
        psdLayersBytes: number
        psdBackupsBytes: number
        officeRendersBytes: number
        otherBytes: number
      }
    }>
    clear: (includeBackups?: boolean) => Promise<{ removedFiles: number; freedBytes: number }>
    prune: (maxCacheMb?: number) => Promise<{ removedFiles: number; freedBytes: number }>
  }

  staging?: {
    list: (sessionId?: string) => Promise<
      Array<{
        id: string
        sessionId: string
        targetPath: string
        stagedPath: string
        action: 'create' | 'modify'
        summary: string
        previewDiff?: string
        createdAt: number
      }>
    >
    commit: (id: string) => Promise<{ ok: boolean; targetPath?: string; error?: string }>
    discard: (id: string) => Promise<boolean>
    discardAll: (sessionId?: string) => Promise<number>
  }

  checkpoint?: {
    list: (sessionId?: string) => Promise<ExecutionCheckpoint[]>
    exportTrace: (payload: {
      sessionId: string
      format: 'json' | 'html'
    }) => Promise<{ canceled: boolean; outputPath?: string }>
  }

  queue?: {
    list: () => Promise<{
      paused: boolean
      tasks: Array<{
        id: string
        label: string
        model: string
        priority: number
        status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled'
        createdAt: number
        startedAt?: number
        endedAt?: number
        error?: string
      }>
    }>
    pause: () => Promise<boolean>
    resume: () => Promise<boolean>
    cancel: (taskId: string) => Promise<boolean>
  }

  stats: {
    getOverview: (range: StatsRange) => Promise<StatsOverview>
  }
}
