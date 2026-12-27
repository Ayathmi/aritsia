import type { ComposerDraft, ModelChoice } from './composer-drafts'
import type { TimelineQueueState } from '@shared/timelineQueue'
import type {
  AppSettings,
  AttachmentItem,
  ComposerMode,
  ControlMode,
  GeneratedImageItem,
  ImageGenEvent,
  ImageGenerationParams,
  Locale,
  PythonRuntimeStatus,
  RetryProgress,
  Session,
  TextStreamEvent,
  TimelineItem,
  Workspace
} from '@shared/types'

export type MainViewMode = 'workspace' | 'stats' | 'settings' | 'trace' | 'workflow_editor' | 'tasks' | 'task_plan'

export interface ActiveImageTask {
  requestId: string
  sessionId: string
  itemId: string
  params: ImageGenerationParams
  originPromptItemId?: string
  sourcePsdPath?: string
  liveImages?: GeneratedImageItem[]
  retry?: RetryProgress
  startedAt: number
}

export interface ActiveTextTask {
  requestId: string
  sessionId: string
  itemId: string
  liveTokensPerSecond: number
}

export interface SettingsSlice {
  initialized: boolean
  settings: AppSettings | null
  pythonStatus: PythonRuntimeStatus | null
  bootstrap: () => Promise<void>
  updateSettings: (patch: Partial<AppSettings>, options?: { verifySecrets?: boolean }) => Promise<AppSettings>
  setLocale: (locale: Locale) => Promise<void>
  migrateStorage: (newRoot: string) => Promise<AppSettings>
  refreshPythonStatus: () => Promise<void>
}

export interface WorkspacesSlice {
  workspaces: Workspace[]
  activeWorkspaceId: string | null
  workspaceModalOpen: boolean
  editingWorkspace: Workspace | null
  openWorkspaceModal: (ws?: Workspace | null) => void
  closeWorkspaceModal: () => void
  createWorkspace: (input: {
    name?: string
    folders: string[]
    primaryFolder: string
  }) => Promise<Workspace>
  updateWorkspace: (
    id: string,
    patch: Partial<Omit<Workspace, 'id' | 'createdAt'>>
  ) => Promise<Workspace>
  deleteWorkspace: (id: string) => Promise<void>
  selectWorkspace: (workspaceId: string) => void
  openWorkspaceHome: (workspaceId: string) => void
}

export interface SessionsSlice {
  sessions: Session[]
  activeSessionId: string | null
  openDraft: (workspaceId?: string) => void
  selectSession: (sessionId: string) => void
  renameSession: (sessionId: string, newTitle: string) => Promise<void>
  forkSessionAtItem: (sessionId: string, itemId: string, agentId?: string) => Promise<Session | null>
  deleteSession: (sessionId: string) => Promise<void>
  switchSessionWorkspaceIfUnstarted: (sessionId: string, newWorkspaceId: string) => Promise<void>
  setSessionModels: (sessionId: string | null, patch: ModelChoice) => Promise<void>
  setSessionStatus: (sessionId: string, status: Session['status']) => Promise<void>
  recordMergeOnItem: (
    sessionId: string,
    itemId: string,
    entry: { mode: 'save_as' | 'overwrite' | 'export_png'; outputPath: string }
  ) => Promise<void>
  togglePinMessage: (sessionId: string, itemId: string) => Promise<void>
  selectAnswer: (sessionId: string, itemId: string, page: number) => Promise<void>
}

export interface NavigationSlice {
  mainView: MainViewMode
  previousMainView: 'workspace' | 'stats'
  editingWorkflowId: string | null
  workflowReturnPending: boolean
  consumeWorkflowReturn: () => void
  settingsModalOpen: boolean
  toastMessage: string | null
  setMainView: (view: MainViewMode) => void
  openSettingsView: () => void
  closeSettingsView: () => void
  openTraceView: () => void
  closeTraceView: () => void
  openWorkflowEditor: (workflowId?: string | null) => void
  closeWorkflowEditor: () => void
  setSettingsModalOpen: (open: boolean) => void
  showToast: (msg: string) => void
}

export interface AgentSlice {
  /** Item #8: Currently inspected SubAgent ID per root session (null = Root Session) */
  activeAgentBySession: Record<string, string | null>
  compactingSessions: Record<string, boolean>
  setActiveSubAgent: (sessionId: string, subAgentId: string | null) => void
  stopSubAgent: (sessionId: string, subAgentId: string) => Promise<void>
  answerAskQuestion: (askId: string, answer: string, skipped: boolean) => Promise<void>
  compactSessionContext: (sessionId: string) => Promise<void>
  endIterationGoal: (sessionId: string) => Promise<void>
}

export interface ComposerSlice extends ComposerDraft {
  setAdvancedImageOptions: (open: boolean) => void
  setComposerMode: (mode: ComposerMode) => void
  setControlMode: (mode: ControlMode) => Promise<void>
  referenceOriginalImages: (sessionId: string) => void
  setComposerPrompt: (text: string) => void
  extractPromptToComposer: (selectedText: string) => void
  addAttachments: (items: AttachmentItem[]) => void
  updateAttachment: (id: string, patch: Partial<AttachmentItem>) => void
  removeAttachment: (id: string) => void
  clearAttachments: () => void
  setImageOptions: (patch: {
    size?: ImageGenerationParams['size']
    quality?: ImageGenerationParams['quality']
    background?: ImageGenerationParams['background']
    geminiLayerMode?: ImageGenerationParams['geminiLayerMode']
    n?: number
    negativePrompt?: string
    seed?: number | undefined
  }) => void
}

export interface TextRequestSlice {
  activeTextTasks: Record<string, ActiveTextTask>
  queuedDecisions: string[]
  saveTaskPlan: (id: string, plan: import('@shared/agent-task').TaskPlan) => Promise<boolean>
  resumeTask: (id: string, decision?: import('@shared/agent-task').TaskDecision, acknowledgeUnknown?: string[]) => Promise<void>
  stopTask: (id: string) => Promise<void>
  flushTaskDecision: (id: string) => void
  sendTextMessage: (overrideText?: string, overrideAttachments?: AttachmentItem[], options?: {
    fillPrompt?: boolean
    editItemId?: string
    taskPlan?: import('@shared/agent-task').TaskPlan
    resume?: import('@shared/agent-task').TaskResume
  }) => Promise<void>
}

export interface ImageRequestSlice {
  activeImageTasks: Record<string, ActiveImageTask>
  sendImageGeneration: (override?: {
    editItemId?: string
    prompt?: string
    negativePrompt?: string
    geminiLayerMode?: ImageGenerationParams['geminiLayerMode']
    attachments?: AttachmentItem[]
    originPromptItemId?: string
    sourcePsdPath?: string
  }) => Promise<void>
  retryImageResult: (item: TimelineItem, targetStep: 'f' | 'd') => Promise<void>
}

export interface TaskLifecycleSlice {
  abortSessionTasks: (sessionId: string) => Promise<void>
  markActiveTasksInterrupted: () => Promise<void>
}

export interface TextEventsSlice {
  timelineQueues: Record<string, TimelineQueueState>
  handleTextEvent: (ev: TextStreamEvent) => void
}

export interface ImageEventsSlice {
  handleImageEvent: (ev: ImageGenEvent) => void
}

export interface AppState extends
  SettingsSlice, WorkspacesSlice, SessionsSlice, NavigationSlice, AgentSlice, ComposerSlice,
  TextRequestSlice, ImageRequestSlice, TaskLifecycleSlice, TextEventsSlice, ImageEventsSlice {}

export type GetAppState = () => AppState
export type SetAppState = (patch: Partial<AppState> | ((state: AppState) => Partial<AppState>)) => void
