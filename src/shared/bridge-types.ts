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
  OfficeDocInfo,
  OfficeEditPayload,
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
} from './types'
import type { ModelVendor } from './models'

export type AritsiaPlatform = 'win32' | 'darwin' | 'linux' | 'android' | string

export interface AritsiaBridge {
  platform: AritsiaPlatform
  getPathForFile: (file: File) => string
  toFileUrl: (absPath: string) => string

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
  }

  python: {
    status: () => Promise<PythonRuntimeStatus>
  }

  settings: {
    get: () => Promise<AppSettings>
    update: (patch: Partial<AppSettings>) => Promise<AppSettings>
    migrateStorage: (newRoot: string) => Promise<AppSettings>
  }

  dialog: {
    pickFolders: (multi?: boolean) => Promise<string[]>
    pickArtFiles: (defaultPath?: string) => Promise<string[]>
    pickPsdFile: (defaultPath?: string) => Promise<string | null>
    pickMcpbFile: () => Promise<string | null>
  }

  logo: {
    getVendorUrl: (vendor: ModelVendor) => Promise<string | null>
  }

  mcp: {
    importMcpb: (mcpbPath: string) => Promise<McpServerConfig>
    listStates: () => Promise<McpServerRuntimeState[]>
    testServer: (config: McpServerConfig) => Promise<McpServerRuntimeState>
    syncServers: (configs: McpServerConfig[]) => Promise<McpServerRuntimeState[]>
    detectShells: () => Promise<McpTerminalShell[]>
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
      patch: { name?: string; folders?: string[]; primaryFolder?: string }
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
    fetchModels: (
      config: ApiEndpointConfig,
      fallbackBaseUrl?: string
    ) => Promise<{ all: string[]; textModels: string[]; imageModels: string[] }>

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
    }) => Promise<{ ok: boolean; error?: string }>

    generateImage: (payload: {
      requestId: string
      workspaceId: string
      sessionId: string
      itemId: string
      providerId?: string
      params: ImageGenerationParams
    }) => Promise<{ ok: boolean; error?: string }>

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
    }) => Promise<{ outputPath: string; frameCount: number } | null>

    extractSelection: (payload: {
      workspaceId: string
      sessionId: string
      sourceImagePath: string
      maskPngBase64: string
      cropToSelection: boolean
    }) => Promise<{
      extractedPath: string
      inpaintMaskPath: string
      width: number
      height: number
      sourceWidth: number
      sourceHeight: number
      bbox: { left: number; top: number; right: number; bottom: number; width: number; height: number }
    }>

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
    }) => Promise<{ canceled: boolean; outputPath?: string; layerName?: string }>

    exportPng: (payload: {
      workspaceId: string
      imagePath: string
      suggestedName?: string
    }) => Promise<{ canceled: boolean; outputPath?: string }>

    renderOfficeScreenshots: (payload: {
      workspaceId: string
      sessionId: string
      filePath: string
      maxPages?: number
      includeLongScreenshot?: boolean
    }) => Promise<OfficeRenderResult>

    editOfficeDoc: (payload: {
      workspaceId: string
      filePath: string
      edits: OfficeEditPayload
      mode: 'save' | 'save_as'
    }) => Promise<{
      canceled: boolean
      outputPath?: string
      upgradedFromLegacy?: boolean
      info?: OfficeDocInfo
    }>
  }

  stats: {
    getOverview: (range: StatsRange) => Promise<StatsOverview>
  }
}
