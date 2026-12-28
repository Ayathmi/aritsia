import type { RelayVendor } from './model-vendors'

export type Locale = 'zh_CN' | 'en_US'

/**
 * 5-tier Agent Permission & Control Modes (ascending permissions top -> bottom):
 * 0: 'read_only'     - 只读
 * 1: 'auto_generate' - 自动生成
 * 2: 'assisted_review' - 帮我审批
 * 'fill_prompt' remains a single-turn action and a compatible legacy permission.
 * 3: 'accelerate'    - 加速模式
 * 4: 'unrestricted'  - 解除限制（允许对工作区外的外部文件调用工具）
 */
export type ControlMode =
  | 'read_only'
  | 'fill_prompt'
  | 'auto_generate'
  | 'assisted_review'
  | 'accelerate'
  | 'unrestricted'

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
  interrupted?: boolean
  resultSummary?: string
  error?: string
  /** Item #3: Expandable detailed inspection fields */
  rawCommand?: string
  outputLog?: string
  exitCode?: number
  finalResult?: string
  previewImages?: string[]
  startedAt?: number
  endedAt?: number
}

export interface AskQuestionState {
  reviewDigest?: string
  askId: string
  /** Confirmations have exactly two actions, approve and deny, in that order. */
  kind?: 'confirmation'
  question: string
  options: string[]
  status: 'pending' | 'answered' | 'skipped'
  answer?: string
  selectedOption?: string
  createdAt: number
  answeredAt?: number
}

/** Item #1: Interleaved chronological assistant blocks (multiple reasoning segments, output, tool calls, ask prompts) */
export type AssistantContentBlock =
  | { id: string; type: 'reasoning'; text: string; active?: boolean }
  | { id: string; type: 'text'; text: string }
  | { id: string; type: 'tool'; toolCall: ToolCallRecord }
  | { id: string; type: 'ask'; ask: AskQuestionState }

/** Items #7, #12, #13, #14: Multi-provider & per-model enablement */
export interface ProviderModelEntry {
  id: string
  enabled: boolean
  kind: 'text' | 'image' | 'both'
}

export interface ModelCatalog {
  all: string[]
  textModels: string[]
  imageModels: string[]
  contextLengths?: Record<string, number>
}

export interface ProviderConfig {
  gateway?: import('./provider-check').Gateway
  usageMapping?: import('./provider-check').UsageMapping
  includeAccountCredits?: boolean
  id: string
  name: string
  apiKey: string
  useCustomBaseUrl: boolean
  customBaseUrl: string
  textApiType: TextApiType
  imageApiType: ImageApiType
  imageDelivery?: 'auto' | 'stream' | 'json'
  /** Item #4: Independently enable/disable text models and image models per provider (both default true) */
  enableTextModels?: boolean
  enableImageModels?: boolean
  models: ProviderModelEntry[]
}

export type McpTerminalShell = 'pwsh' | 'powershell' | 'cmd' | 'bash' | 'zsh' | 'sh'

/** Item #8: SubAgents hierarchy types */
export type SubAgentMode = 'continuable' | 'instant'
export type SubAgentStatus = 'idle' | 'running' | 'completed' | 'stopped' | 'error'

export interface SubAgentSession {
  answerVersions?: import('./answer-versions').AnswerVersions
  id: string
  rootSessionId: string
  parentId: string // Either rootSessionId or another SubAgentSession.id
  workspaceId: string
  title: string
  role: string
  mode: SubAgentMode
  status: SubAgentStatus
  activationCount: number
  selectedTextProviderId?: string
  selectedTextModel: string
  selectedImageProviderId?: string
  selectedImageModel: string
  selectedReasoningEffort?: string
  contextUsedTokens: number
  createdAt: number
  updatedAt: number
  items: TimelineItem[]
}

/** Item #9: DeepSeek Harness-inspired horizontal trajectory trace records */
export type TraceSpanPhase = 'thinking' | 'tool' | 'output' | 'compacting'
export type TracePointKind =
  | 'user_input'
  | 'context_inject'
  | 'ask_prompt'
  | 'ask_reply'
  | 'agent_start'
  | 'agent_stop'
  | 'error'
export type TraceEdgeKind = 'spawn' | 'message' | 'stop_notify' | 'result_return'

export type TraceEvent =
  | {
      id: string
      kind: 'span'
      agentId: string
      phase: TraceSpanPhase
      startAt: number
      endAt: number
      label: string
      detail?: string
      rawCommand?: string
      outputLog?: string
      exitCode?: number
      finalResult?: string
      previewImages?: string[]
    }
  | {
      id: string
      kind: 'point'
      agentId: string
      pointType: TracePointKind
      timestamp: number
      label: string
      detail?: string
    }
  | {
      id: string
      kind: 'edge'
      fromAgentId: string
      toAgentId: string
      edgeType: TraceEdgeKind
      timestamp: number
      label: string
      detail?: string
    }

export type TextApiType = 'responses' | 'chat_completions' | 'gemini'
export type ImageApiType =
  | 'images'
  | 'responses'
  | 'volcengine'
  | 'bailian'
  | 'scnet'
  | 'gemini'
  | 'comfyui'
  | 'sd_webui'

export interface SecretProtectionStatus {
  available: boolean
  backend: 'dpapi' | 'keychain' | 'libsecret' | 'android_keystore' | 'fallback_plaintext' | 'unavailable'
  failed?: boolean
  warning?: string
}

export interface ModelCapabilities {
  vision?: boolean
  imageGen?: boolean
  inpainting?: boolean
  mask?: boolean
  streaming?: boolean
  tools?: boolean
  reasoning?: boolean
  maxResolution?: string
}

export interface ModelPricing {
  /** USD per 1M input tokens */
  inputPerMillion?: number
  /** USD per 1M output tokens */
  outputPerMillion?: number
  /** USD per generated image */
  perImage?: number
  currency?: 'USD' | 'CNY'
}

export interface CompactionStrategy {
  keepRecentTurns: number
  preserveImages: boolean
  preserveCodeBlocks: boolean
  preservePinned: boolean
}

export interface BudgetLimits {
  maxTokensPerTask?: number
  maxImagesPerTask?: number
  maxToolCallsPerTask?: number
  maxCostPerSession?: number
}

export type McpTrustLevel = 'trusted' | 'restricted' | 'untrusted'

export interface RequestDetails {
  requestId?: string
  method?: string
  url?: string
  statusCode?: number
  durationMs?: number
  attempt?: number
  error?: string
  requestBody?: string
  responseBody?: string
}

export interface AuditLogEntry extends RequestDetails {
  id: string
  timestamp: number
  category:
    | 'tool_call'
    | 'approval_request'
    | 'unrestricted_access'
    | 'out_of_workspace_blocked'
    | 'secret_access'
    | 'jsx_exec'
    | 'psd_write'
    | 'mcp_event'
    | 'rollback'
    | 'mode_change'
  action: string
  target?: string
  summary: string
  outcome: 'allowed' | 'blocked' | 'confirmed' | 'referred' | 'error'
  detail?: string
  prevHash?: string
  hash?: string
}

export interface NetworkAuditEntry extends RequestDetails {
  id: string
  timestamp: number
  kind: 'text' | 'image' | 'probe' | 'models' | 'download'
  providerName: string
  endpointHost: string
  model: string
  attachmentKinds: string[]
  estimatedBytes: number
  originalPsdUploaded: false
  status: 'ok' | 'error'
}

export interface GenerationRecord {
  id: string
  sessionId: string
  workspaceId: string
  timestamp: number
  providerId?: string
  model: string
  prompt: string
  negativePrompt?: string
  size: string
  quality: string
  background: string
  geminiLayerMode?: GeminiLayerMode
  seed?: number
  requestId?: string
  maskPath?: string
  parentImagePath?: string
  referenceImageHashes: string[]
  outputPaths: string[]
  tags: string[]
}

export interface PromptTemplateItem {
  id: string
  name: string
  category: string
  prompt: string
  negativePrompt?: string
  defaultSize?: string
  defaultQuality?: ImageGenerationParams['quality']
  defaultBackground?: ImageGenerationParams['background']
}

export type WorkflowLogicGate = 'AND' | 'OR' | 'NOT' | 'XOR'

export type WorkflowConditionKind = 'output_success' | 'has_image' | 'image_count_enough'

export interface WorkflowConditionItem {
  id: string
  kind: WorkflowConditionKind
  minImageCount?: number
}

export type WorkflowNodeType = 'start' | 'step' | 'logic' | 'loop' | 'jump' | 'end'

export interface WorkflowNode {
  id: string
  type: WorkflowNodeType
  title: string
  x: number
  y: number
  parentId?: string
  /** For 'step': role label & per-step injected prompt */
  role?: string
  promptTemplate?: string
  /** For 'logic': Boolean gate & condition predicates */
  gate?: WorkflowLogicGate
  conditions?: WorkflowConditionItem[]
  trueTargetId?: string
  falseTargetId?: string
  /** For 'loop': max loop count & loop body/exit targets */
  maxIterations?: number
  loopBodyTargetId?: string
  loopExitTargetId?: string
  /** For 'jump' or linear 'start'/'step': next target node */
  nextNodeId?: string
}

/** A subgraph encapsulates nodes by parentId. Control flow always links the executable nodes. */
export interface WorkflowSubgraph extends Pick<WorkflowNode, 'id' | 'title' | 'x' | 'y' | 'parentId'> {
  type: 'subgraph'
}

export interface WorkflowEdge {
  id: string
  from: string
  to: string
  label?: string
}

export interface WorkflowTemplate {
  id: string
  name: string
  description: string
  category: string
  controlMode: ControlMode
  systemPrompt: string
  steps: Array<{
    id: string
    title: string
    role: string
    promptTemplate: string
    acceptanceCriteria?: string
  }>
  /** Item 7: Visual node graph supporting linear steps, logic gates, count loops, and jumps */
  nodes?: WorkflowNode[]
  subgraphs?: WorkflowSubgraph[]
  edges?: WorkflowEdge[]
  createdAt: number
  updatedAt: number
}

export interface ExecutionCheckpoint {
  id: string
  sessionId: string
  agentId?: string
  itemId: string
  stepIndex: number
  timestamp: number
  toolName: string
  idempotencyKey: string
  args: Record<string, unknown>
  status: 'completed' | 'failed' | 'rolled_back'
  resultSummary?: string
  backupPath?: string
  backupRefs?: string[]
  targetPath?: string
  irreversible?: boolean
}

export interface TaskRouteTarget {
  providerId?: string
  model?: string
}

export interface TaskRoutingConfig {
  ocrModel?: string
  visionModel?: string
  promptModel?: string
  artCritique?: TaskRouteTarget
  promptRewrite?: TaskRouteTarget
  draftImage?: TaskRouteTarget
  finalImage?: TaskRouteTarget
  docSummary?: TaskRouteTarget
  failoverText?: TaskRouteTarget
  failoverImage?: TaskRouteTarget
  /** Item 37: User-ordered custom failover lists for text & image models */
  failoverTextList?: TaskRouteTarget[]
  failoverImageList?: TaskRouteTarget[]
  fallbackTextProviderId?: string
  fallbackTextModel?: string
  fallbackImageProviderId?: string
  fallbackImageModel?: string
}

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
  contextLength?: number
  maxOutputTokens: number
  supportsReasoning: boolean
  reasoningLevels: ReasoningEffortLevel[]
  capabilities?: ModelCapabilities
  pricing?: ModelPricing
  rpmLimit?: number
  tpmLimit?: number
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
  /** Item #21: Per-server terminal shell preference (defaults to pwsh on Win, bash on macOS/Linux) */
  terminalShell?: McpTerminalShell
  userConfigSchema?: McpUserConfigField[]
  userConfigValues?: Record<string, string>
  /** S07/S08: MCP Trust Manager, per-tool allowlist, and subprocess sandbox limits */
  trustLevel?: McpTrustLevel
  allowedTools?: string[]
  envAllowlist?: string[]
  timeoutMs?: number
  maxOutputBytes?: number
  workingDir?: string
  packageSha256?: string
}

export interface McpToolInfo {
  serverId: string
  serverName: string
  name: string
  qualifiedName: string
  /** Scheduling hint only, never a permission grant. */
  readOnlyHint?: boolean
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
  approvalTimeoutSeconds?: number
  toolConcurrency?: number
  taskBatchSize?: number
  locale: Locale
  onboardingCompleted: boolean
  useSameApiKey: boolean
  textApi: TextApiConfig
  imageApi: ImageApiConfig
  /** Items #7 & #12: Multi-provider configurations & separate default providers for Text / Image */
  providers: ProviderConfig[]
  defaultTextProviderId: string
  defaultImageProviderId: string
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
  enableOfficeTools: boolean
  /** Item #19: Context compaction settings (default auto at 90% occupancy) */
  autoCompactionEnabled: boolean
  compactionThresholdPercent: number
  /** Items #16 & #17: System tray & native bubble notifications */
  minimizeToTray: boolean
  enableSystemNotifications: boolean
  expandMessageDetails?: boolean
  mcpServers: McpServerConfig[]
  cachedTextModels: string[]
  cachedImageModels: string[]
  modelProfiles: Record<string, ModelProfile>
  /** Phase 1-7 Security, Budget, Queue, Cache, Compaction, Dry Run & Compliance settings */
  themeMode?: 'system' | 'dark' | 'light'
  resetControlModeOnRestart?: boolean
  unrestrictedAllowedDirs?: string[]
  enableAssistedReview?: boolean
  reviewModel?: { providerId: string; model: string }
  dryRunHighRiskTools?: boolean
  twoPhaseWorkspaceWrites?: boolean
  psdBackupRetention?: number
  maxCacheMb?: number
  maxConcurrentTasks?: number
  /** Distinguishes intentionally saved limits from the legacy desktop defaults. */
  budgetLimitsVersion?: 1
  budgetLimits?: BudgetLimits
  compactionStrategy?: CompactionStrategy
  taskRouting?: TaskRoutingConfig
  promptTemplates?: PromptTemplateItem[]
  workflowTemplates?: WorkflowTemplate[]
  embedAiProvenanceMetadata?: boolean
  watermarkExportedImages?: boolean
  redactPathsInLogs?: boolean
}

export interface Workspace {
  id: string
  name: string
  folders: string[]
  primaryFolder: string
  /** F13: Workspace-level project presets & instructions inherited by SubAgents */
  systemPrompt?: string
  artStyleGuide?: string
  glossary?: string
  defaultTextProviderId?: string
  defaultTextModel?: string
  defaultImageProviderId?: string
  defaultImageModel?: string
  defaultImageSize?: string
  defaultImageBackground?: ImageGenerationParams['background']
  defaultControlMode?: ControlMode
  allowedMcpTools?: string[]
  budgetLimits?: BudgetLimits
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
  iccProfile?: string | null
  isPsb?: boolean
  mtimeMs?: number
  fileSize?: number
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
  disposal?: number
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

export type OfficeDocCategory = 'word' | 'excel' | 'powerpoint' | 'pdf'

export interface OfficeWordParagraph {
  index: number
  style: string
  text: string
}

export interface OfficeWordTable {
  index: number
  rows: string[][]
}

export interface OfficeWordData {
  paragraphs: OfficeWordParagraph[]
  tables: OfficeWordTable[]
}

export interface OfficeExcelCell {
  v: string
  bg?: string
  fg?: string
  bold?: boolean
  italic?: boolean
  align?: 'left' | 'center' | 'right'
  valign?: 'top' | 'middle' | 'bottom'
  wrap?: boolean
  fontSize?: number
  border?: { t?: string; r?: string; b?: string; l?: string }
}

export interface OfficeExcelMerge {
  r1: number
  c1: number
  r2: number
  c2: number
}

export interface OfficeExcelSheet {
  name: string
  rows: string[][]
  styledRows?: OfficeExcelCell[][]
  merges?: OfficeExcelMerge[]
  colWidths?: number[]
  rowHeights?: number[]
  maxRow?: number
  maxCol?: number
}

export interface OfficeExcelData {
  sheets: OfficeExcelSheet[]
}

export interface OfficePptSlide {
  index: number
  title: string
  texts: string[]
  tables?: string[][][]
  notes: string
}

export interface OfficePptData {
  slides: OfficePptSlide[]
  slideWidthEmu?: number
  slideHeightEmu?: number
}

export interface OfficeDocInfo {
  path: string
  name: string
  format: string
  category: OfficeDocCategory
  legacy: boolean
  pageCount: number
  summaryText: string
  previewPath: string | null
  word?: OfficeWordData | null
  excel?: OfficeExcelData | null
  powerpoint?: OfficePptData | null
}

export interface OfficeScreenshotPage {
  index: number
  label: string
  path: string
  width: number
  height: number
}

export interface OfficeRenderResult {
  path: string
  category: OfficeDocCategory
  pages: OfficeScreenshotPage[]
  longScreenshotPath: string | null
  longWidth: number
  longHeight: number
}

export interface AttachmentItem {
  id: string
  kind: 'image' | 'psd' | 'psd_layer' | 'gif_frame' | 'selection' | 'office' | 'markdown'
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
  /** Original .psd file path kept locally for Merge-to-PSD while path/sourcePath point to LocalLow cache PNG */
  originPsdPath?: string
  /** Parsed Office document metadata & read-only scene data for doc/docx/xls/xlsx/ppt/pptx */
  officeInfo?: OfficeDocInfo
  /** Markdown source captured at attachment time. Replies and edits reuse this snapshot. */
  markdownText?: string
  selection?: SelectionExtractInfo
  selectionMaskDataUrl?: string
  selectionDraftOptions?: {
    submissionMode: 'extract' | 'inpaint_mask'
    cropToSelection: boolean
  }
}

export interface ContextBreakdown {
  conversation: number
  tools: number
  other: number
}

export interface TokenUsageInfo {
  /** Latest model invocation. Totals below include all tool continuations. */
  contextTokens?: number
  /** Identify the actual route and active history, including model failover and manual compaction. */
  contextModel?: string
  contextProviderId?: string
  contextCheckpointId?: string
  /** Ordered within one assistant reply. Token totals can legitimately fall after a history trim. */
  contextSequence?: number
  /** Estimated shares of the most recent invocation, normalized to contextTokens. */
  contextBreakdown?: ContextBreakdown
  /** Replayed window when a provider reports only a fraction of the model-visible input. */
  replayedContext?: ContextBreakdown
  contextReduced?: boolean
  estimated?: boolean
  contextEstimated?: boolean
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
  tokensPerSecond?: number
  /** Active milliseconds spent emitting output/thinking tokens (excludes tool/idle wait) */
  activeOutputDurationMs?: number
}

export interface ImageReceipt {
  requestId: string
  attempt: number
  model: string
  relayVendor?: RelayVendor
  stage: 'preview' | 'final'
  event: string
  index: number
  receivedAt: number
  outcome?: 'retry' | 'failed' | 'aborted'
}

export interface GeneratedImageItem {
  receipt?: ImageReceipt
  id: string
  path: string
  revisedPrompt?: string
  width?: number
  height?: number
  /** Gemini raster layers in back-to-front order, with the background at index 0. */
  geminiLayer?: { groupId: string; index: number; count: number }
  /** The preview in path stays a bitmap. The original SVG is for file export only. */
  layeredSvgPath?: string
  layeredSvgMissing?: boolean
}

export type GeminiLayerMode = 'raster' | 'svg'

export interface ImageGenerationParams {
  model: string
  prompt: string
  geminiLayerMode?: GeminiLayerMode
  negativePrompt?: string
  seed?: number
  size: string
  quality: 'auto' | 'low' | 'medium' | 'high'
  background: 'auto' | 'transparent' | 'opaque'
  n: number
  inputFidelity?: 'low' | 'high'
  attachments: AttachmentItem[]
}

export type ImageGenerationDefaults = Pick<ImageGenerationParams, 'size' | 'quality' | 'background' | 'geminiLayerMode' | 'n'>

export type TimelineItemRole = 'user' | 'assistant' | 'image_result' | 'system'

export interface RetryProgress {
  attempt: number
  limit: number
  reason: string
}

export interface TimelineItem {
  id: string
  role: TimelineItemRole
  mode: ComposerMode
  createdAt: number
  model?: string
  relayVendor?: RelayVendor
  content: string
  /** The prompt was submitted via the composer to fill the image prompt. */
  fillPrompt?: boolean
  /** Agent-created image results have prompts too, but are not user messages. */
  imageOrigin?: 'user' | 'tool'
  reasoning?: string
  isReasoningActive?: boolean
  isStreaming?: boolean
  /** F14: Pinned messages are always preserved during context compaction */
  pinned?: boolean
  /** F16: Execution checkpoint associated with this message turn */
  checkpointId?: string
  /** True when the application closed/terminated while the model was thinking, outputting, or invoking tools */
  interrupted?: boolean
  interruptedAt?: number
  /** Item #1: Chronologically interleaved reasoning, output, tool call, and ask blocks */
  blocks?: AssistantContentBlock[]
  /** Item #19: Context compaction checkpoint metadata */
  compactionSummary?: {
    beforeItemId: string
    compactedCount: number
    estimatedSavedTokens: number
    summary: string
  }
  /** In-flight previews and completed files that have not reached the timeline yet. */
  liveImages?: GeneratedImageItem[]
  attachments?: AttachmentItem[]
  images?: GeneratedImageItem[]
  imageParams?: ImageGenerationParams
  toolCalls?: ToolCallRecord[]
  iterationRound?: number
  usage?: TokenUsageInfo
  error?: string
  retry?: RetryProgress
  originPromptItemId?: string
  sourcePsdPath?: string
  mergedHistory?: Array<{
    mode: 'save_as' | 'overwrite' | 'export_png'
    outputPath: string
    timestamp: number
  }>
}

export interface Session {
  answerVersions?: import('./answer-versions').AnswerVersions
  agentTasks?: import('./agent-task').AgentTask[]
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
  selectedTextProviderId?: string
  selectedTextModel: string
  selectedImageProviderId?: string
  selectedImageModel: string
  selectedReasoningEffort?: string
  controlMode?: ControlMode
  iterationGoal?: IterationGoal | null
  /** Original full unmasked source attachments preserved for quick re-reference during Accelerate Mode */
  originalSourceAttachments?: AttachmentItem[]
  /** Item #8: Hierarchical child SubAgents owned by this session */
  subAgents?: SubAgentSession[]
  /** Item #9: Append-only trajectory trace log across root + SubAgents */
  traceEvents?: TraceEvent[]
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
  /** Active milliseconds spent producing thinking/text output tokens */
  activeOutputDurationMs?: number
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
  task?: import('./agent-task').AgentTask
  requestId: string
  sessionId: string
  /** If set and !== sessionId, targets a specific SubAgentSession under sessionId */
  agentId?: string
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
    | 'ask_prompt'
    | 'task_update'
    | 'ask_resolved'
    | 'compaction_done'
    | 'subagent_updated'
    | 'trace_event'
    | 'fill_image_prompt'
    | 'agent_image_generated'
    | 'goal_updated'
    | 'retry'
    | 'usage'
    | 'done'
    | 'error'
  delta?: string
  imageId?: string
  /** Owning generate_image invocation within this assistant item, including partial deliveries. */
  imageToolCallId?: string
  imageReceipt?: ImageReceipt
  images?: GeneratedImageItem[]
  imagePath?: string
  partialIndex?: number
  revisedPrompt?: string
  responseId?: string
  usage?: TokenUsageInfo
  tokensPerSecond?: number
  retryAttempt?: number
  retryLimit?: number
  error?: string
  toolCall?: ToolCallRecord
  ask?: AskQuestionState
  compaction?: {
    itemId: string
    beforeItemId: string
    compactedCount: number
    estimatedSavedTokens: number
    summary: string
  }
  subAgent?: SubAgentSession
  traceEvent?: TraceEvent
  filledPrompt?: {
    prompt: string
    size?: string
    quality?: ImageGenerationParams['quality']
    background?: ImageGenerationParams['background']
    n?: number
    attachmentPaths?: string[]
  }
  generatedResult?: {
    error?: string
    interrupted?: boolean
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
  partialIndex?: number
  images?: GeneratedImageItem[]
  retryAttempt?: number
  retryLimit?: number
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
