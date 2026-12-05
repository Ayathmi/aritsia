export type Locale = 'zh_CN' | 'en_US'

/**
 * 4-tier Agent Permission & Control Modes (ascending permissions top -> bottom):
 * 0: 'read_only'     - 只读: manual prompt extraction only, no tools exposed
 * 1: 'fill_prompt'   - 帮我填写: model can inspect workspace & prepare prompt in Image Mode without auto-sending
 * 2: 'auto_generate' - 自动生成: model can directly dispatch image generation without manual sending
 * 3: 'accelerate'    - 加速模式: model sets Goal, runs multi-round auto image generation with per-round user review until "结束迭代"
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
export type ImageApiType = 'images' | 'responses'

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
  reasoningEffort: string
  controlMode: ControlMode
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
  /** File path sent to AI (for PSD parent, this is previewPath; for extracted layers/selections, the extracted PNG) */
  path: string
  /** Original source file path (e.g. original .psd or .gif or base image before selection) */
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
  /** Persisted full-resolution selection mask PNG data URL so selection remains editable before submission */
  selectionMaskDataUrl?: string
  /** Persisted selection editor options */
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
  /** 'auto' or 'WxH' (e.g. '1024x1024', '1536x1024', '1024x1536', or custom 'WxH') */
  size: string
  quality: 'auto' | 'low' | 'medium' | 'high'
  background: 'auto' | 'transparent' | 'opaque'
  n: number
  inputFidelity?: 'low' | 'high'
  /** Attachments actually submitted (extracted selection temp file if selection made, else full image) */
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
  /** Link to the text prompt turn that led to this image generation (for Retry -> Step d) */
  originPromptItemId?: string
  /** Associated source PSD path if available in this flow for quick merge */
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
  /** Folder name under <storageRoot>/chat/<workspaceName>/<folderName> */
  folderName: string
  status: FlowStatus
  stage: FlowStage
  /** True once first message/task has been sent — permanently binds session to its workspace */
  started: boolean
  /** White dot indicator: completed while user is not viewing it */
  unreadDone: boolean
  /** Red dot indicator: error occurred */
  hasError: boolean
  /** Temporary per-session model overrides (apply on next send) */
  selectedTextModel: string
  selectedImageModel: string
  /** Temporary per-session reasoning effort override (apiValue from model profile) */
  selectedReasoningEffort?: string
  /** Active permission / control mode for this session */
  controlMode?: ControlMode
  /** Active iterative Goal state when in Accelerate Mode (Tier 3) */
  iterationGoal?: IterationGoal | null
  /** Responses API state continuation */
  lastResponseId?: string
  /** Latest known context usage (input + output of last turn or cumulative prompt context) */
  contextUsedTokens: number
  /** Primary source PSD linked to this Flow (for merge action) */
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
  // Text fields
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  tokensPerSecond?: number
  // Image fields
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
  imageSuccessRate: number // 0..100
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
  // Structured agent tool event payloads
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
