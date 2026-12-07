export type Locale = 'zh_CN' | 'en_US'

/**
 * 4-tier Agent Permission & Control Modes (ascending permissions top -> bottom):
 * 0: 'read_only'     - 只读
 * 1: 'fill_prompt'   - 帮我填写
 * 2: 'auto_generate' - 自动生成
 * 3: 'accelerate'    - 加速模式
 */
export type ControlMode = 'read_only' | 'fill_prompt' | 'auto_generate' | 'accelerate'

export interface IterationGoal {
  title: string
  criteria: string[]
  status: 'active' | 'awaiting_review' | 'ended'
  currentRound: number
  updatedAt: number
}

export interface ToolCallRecord {
  id: string
  name: string
  argsSummary: string
  status: 'running' | 'completed' | 'error'
  resultSummary?: string
  error?: string
}

export type TextApiType = 'responses' | 'chat_completions'
export type ImageApiType = 'images' | 'responses' | 'volcengine' | 'bailian' | 'scnet'

export interface ApiEndpointConfig {
  apiKey: string
  useCustomBaseUrl: boolean
  customBaseUrl: string
}

export interface TextApiConfig extends ApiEndpointConfig {
  apiType: TextApiType
}

export interface ImageApiConfig extends ApiEndpointConfig {
  apiType: ImageApiType
}

export interface BrushStabilizerConfig {
  enabled: boolean
  strength: number // 0..100
}

export interface ReasoningEffortLevel {
  id: string
  label: string
  apiValue: string
}

export interface ModelProfile {
  modelId: string
  contextLength: number
  maxOutputTokens: number
  supportsReasoning: boolean
  reasoningLevels: ReasoningEffortLevel[]
}

export interface McpArgPair {
  id: string
  option: string // e.g. "--port" or "-y" (may be blank for positional arg)
  value: string  // e.g. "3000" or "@scope/pkg" (may be blank for boolean flag)
}

export interface McpEnvPair {
  id: string
  key: string
  value: string
}

export interface McpUserConfigField {
  key: string
  type: string
  title: string
  description?: string
  required?: boolean
  sensitive?: boolean
  defaultValue?: string
}

export interface McpServerConfig {
  id: string
  name: string
  displayName?: string
  description?: string
  enabled: boolean
  source: 'custom' | 'mcpb'
  bundleDir?: string
  command: string
  args: McpArgPair[]
  env: McpEnvPair[]
  userConfigSchema?: McpUserConfigField[]
  userConfigValues?: Record<string, string>
}

export interface McpToolInfo {
  serverId: string
  serverName: string
  name: string
  qualifiedName: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface McpServerRuntimeState {
  serverId: string
  connected: boolean
  tools: McpToolInfo[]
  error?: string
}

export interface AppSettings {
  locale: Locale
  onboardingCompleted: boolean
  useSameApiKey: boolean
  textApi: TextApiConfig
  imageApi: ImageApiConfig
  defaultTextModel: string
  defaultImageModel: string
  storageRoot: string
  stabilizer: BrushStabilizerConfig
  applyPsdStylesByDefault: boolean
  /** Empty string = no reasoning tier selected by default */
  reasoningEffort: string
  controlMode: ControlMode
  autoMergePsdInAutoMode: boolean
  enableAdobeTools: boolean
  mcpServers: McpServerConfig[]
  cachedTextModels: string[]
  cachedImageModels: string[]
  modelProfiles: Record<string, ModelProfile>
}

export interface Workspace {
  id: string
  name: string
  folders: string[]
  primaryFolder: string
  createdAt: number
  updatedAt: number
}

export type SessionKind = 'flow' | 'chat'
export type FlowStatus = 'active' | 'completed' | 'error'
export type FlowStage = 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h'
export type ComposerMode = 'text' | 'image'

export interface PsdBBox {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface PsdLayerNode {
  id: string
  name: string
  kind: string
  isGroup: boolean
  visible: boolean
  opacity: number
  blendMode: string
  hasEffects: boolean
  effects: string[]
  bbox: PsdBBox
  children: PsdLayerNode[]
}

export interface PsdInspectResult {
  path: string
  width: number
  height: number
  channels: number
  depth: number
  colorMode: string
  layerCount: number
  layers: PsdLayerNode[]
  previewPath: string | null
}

export interface ImageInspectResult {
  path: string
  name: string
  format: string
  width: number
  height: number
  mode: string
  fileSize: number
  hasAlpha: boolean
  hasTransparentPixels: boolean
  is8BitPng: boolean
  pngBitDepth: number | null
  pngColorType: number | null
  isAnimated: boolean
  frameCount: number
  frameDurations: number[]
}

export interface GifFrameInfo {
  index: number
  path: string
  duration: number
  width: number
  height: number
}

export interface GifDisassembleResult {
  sourcePath: string
  width: number
  height: number
  loop: number
  frameCount: number
  frames: GifFrameInfo[]
}

export interface SelectionExtractInfo {
  extractedPath: string
  inpaintMaskPath: string
  submissionMode: 'extract' | 'inpaint_mask'
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
  bbox: PsdBBox
}

export interface AttachmentItem {
  id: string
  kind: 'image' | 'psd' | 'psd_layer' | 'gif_frame' | 'selection'
  name: string
  path: string
  sourcePath: string
  mimeType: string
  width?: number
  height?: number
  hasAlpha?: boolean
  hasTransparentPixels?: boolean
  is8BitPng?: boolean
  isAnimatedGif?: boolean
  frameCount?: number
  gifFrameIndex?: number
  psdInfo?: PsdInspectResult
  selectedLayerIds?: string[]
  psdLayerId?: string
  psdLayerName?: string
  psdApplyStyles?: boolean
  selection?: SelectionExtractInfo
  selectionMaskDataUrl?: string
  selectionDraftOptions?: {
    submissionMode: 'extract' | 'inpaint_mask'
    cropToSelection: boolean
  }
}

export interface TokenUsageInfo {
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
  tokensPerSecond?: number
}

export interface GeneratedImageItem {
  id: string
  path: string
  revisedPrompt?: string
  width?: number
  height?: number
}

export interface ImageGenerationParams {
  model: string
  prompt: string
  size: string
  quality: 'auto' | 'low' | 'medium' | 'high'
  background: 'auto' | 'transparent' | 'opaque'
  n: number
  inputFidelity?: 'low' | 'high'
  attachments: AttachmentItem[]
}

export type TimelineItemRole = 'user' | 'assistant' | 'image_result' | 'system'

export interface TimelineItem {
  id: string
  role: TimelineItemRole
  mode: ComposerMode
  createdAt: number
  model?: string
  content: string
  reasoning?: string
  isReasoningActive?: boolean
  isStreaming?: boolean
  attachments?: AttachmentItem[]
  images?: GeneratedImageItem[]
  imageParams?: ImageGenerationParams
  toolCalls?: ToolCallRecord[]
  iterationRound?: number
  usage?: TokenUsageInfo
  error?: string
  retryAttempt?: number
  retryDelayMs?: number
  originPromptItemId?: string
  sourcePsdPath?: string
  mergedHistory?: Array<{
    mode: 'save_as' | 'overwrite' | 'export_png'
    outputPath: string
    timestamp: number
  }>
}

export interface Session {
  id: string
  workspaceId: string
  kind: SessionKind
  title: string
  folderName: string
  status: FlowStatus
  stage: FlowStage
  started: boolean
  unreadDone: boolean
  hasError: boolean
  selectedTextModel: string
  selectedImageModel: string
  selectedReasoningEffort?: string
  controlMode?: ControlMode
  iterationGoal?: IterationGoal | null
  /** Original full unmasked source attachments preserved for quick re-reference during Accelerate Mode */
  originalSourceAttachments?: AttachmentItem[]
  lastResponseId?: string
  contextUsedTokens: number
  primaryPsdPath?: string
  createdAt: number
  updatedAt: number
  items: TimelineItem[]
}

export interface UsageRecord {
  id: string
  timestamp: number
  kind: 'text' | 'image'
  workspaceId: string
  sessionId: string
  model: string
  success: boolean
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  tokensPerSecond?: number
  imageCount?: number
  durationMs?: number
  error?: string
}

export type StatsRange = '1h' | '1d' | '30d'

export interface StatsBucketPoint {
  timestamp: number
  label: string
  textTokens: number
  textOutputSpeed: number
  imageRequests: number
  imagesObtained: number
  imageSuccessRate: number
}

export interface StatsOverview {
  range: StatsRange
  totals: {
    cumulativeTokens: number
    cumulativeInputTokens: number
    cumulativeOutputTokens: number
    cumulativeReasoningTokens: number
    avgOutputSpeed: number
    latestOutputSpeed: number
    imageRequests: number
    totalImagesObtained: number
    imageSuccessRate: number
  }
  series: StatsBucketPoint[]
}

export interface WorkspaceFileEntry {
  name: string
  path: string
  relativePath: string
  rootFolder: string
  ext: string
  size: number
  mtimeMs: number
}

export interface TextStreamEvent {
  requestId: string
  sessionId: string
  itemId: string
  type:
    | 'start'
    | 'reasoning_start'
    | 'reasoning_delta'
    | 'reasoning_done'
    | 'text_delta'
    | 'partial_image'
    | 'inline_image'
    | 'tool_start'
    | 'tool_done'
    | 'fill_image_prompt'
    | 'agent_image_generated'
    | 'goal_updated'
    | 'retry'
    | 'usage'
    | 'done'
    | 'error'
  delta?: string
  imagePath?: string
  revisedPrompt?: string
  responseId?: string
  usage?: TokenUsageInfo
  tokensPerSecond?: number
  retryAttempt?: number
  retryDelayMs?: number
  error?: string
  toolCall?: ToolCallRecord
  filledPrompt?: {
    prompt: string
    size?: string
    quality?: ImageGenerationParams['quality']
    background?: ImageGenerationParams['background']
    n?: number
    attachmentPaths?: string[]
  }
  generatedResult?: {
    itemId: string
    model: string
    images: GeneratedImageItem[]
    params: ImageGenerationParams
    iterationRound?: number
    autoMergedPsdPath?: string
  }
  goal?: IterationGoal
}

export interface ImageGenEvent {
  requestId: string
  sessionId: string
  itemId: string
  type: 'start' | 'partial_image' | 'retry' | 'done' | 'error'
  imagePath?: string
  images?: GeneratedImageItem[]
  retryAttempt?: number
  retryDelayMs?: number
  error?: string
}

export interface PythonRuntimeStatus {
  ready: boolean
  pythonPath: string
  pythonVersion?: string
  pillowVersion?: string
  psdToolsVersion?: string
  error?: string
}
