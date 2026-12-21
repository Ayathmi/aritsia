import { create } from 'zustand'
import { ComposerDrafts, emptyComposer, startChat, type ComposerDraft, type ModelChoice } from './composer-drafts'
import type {
  AppSettings,
  AssistantContentBlock,
  AttachmentItem,
  ComposerMode,
  ControlMode,
  GeneratedImageItem,
  ImageGenEvent,
  ImageGenerationParams,
  Locale,
  PythonRuntimeStatus,
  Session,
  TextStreamEvent,
  TimelineItem,
  Workspace
} from '@shared/types'
import { t } from '@shared/i18n'
import { recoverInterruptedSession } from '@shared/session-recovery'
import {
  createInitialQueueState,
  enqueueImageResult,
  insertCompactionCheckpoint,
  onTextPhaseTransition,
  type TimelineQueueState
} from '@shared/timelineQueue'
import { isAndroidPhoneLayout } from '../utils/android-layout'

export type MainViewMode = 'workspace' | 'stats' | 'settings' | 'trace' | 'workflow_editor'

export interface ActiveImageTask {
  requestId: string
  sessionId: string
  itemId: string
  params: ImageGenerationParams
  originPromptItemId?: string
  sourcePsdPath?: string
  partialImagePath?: string
  partialImageIndex?: number
  retryAttempt?: number
  retryDelayMs?: number
  startedAt: number
}

export interface ActiveTextTask {
  requestId: string
  sessionId: string
  itemId: string
  liveTokensPerSecond: number
  retryAttempt?: number
  retryDelayMs?: number
}

interface AppState extends ComposerDraft {
  initialized: boolean
  settings: AppSettings | null
  pythonStatus: PythonRuntimeStatus | null
  workspaces: Workspace[]
  sessions: Session[]
  activeWorkspaceId: string | null
  activeSessionId: string | null
  /** Item #8: Currently inspected SubAgent ID per root session (null = Root Session) */
  activeAgentBySession: Record<string, string | null>
  mainView: MainViewMode
  previousMainView: 'workspace' | 'stats'
  editingWorkflowId: string | null
  compactingSessions: Record<string, boolean>

  workflowReturnPending: boolean
  consumeWorkflowReturn: () => void
  setAdvancedImageOptions: (open: boolean) => void

  // Concurrency, streaming & timeline insertion queues per session
  timelineQueues: Record<string, TimelineQueueState>
  activeTextTasks: Record<string, ActiveTextTask>
  activeImageTasks: Record<string, ActiveImageTask>

  // UI Modals & toasts
  workspaceModalOpen: boolean
  editingWorkspace: Workspace | null
  settingsModalOpen: boolean
  toastMessage: string | null

  // Actions
  bootstrap: () => Promise<void>
  updateSettings: (patch: Partial<AppSettings>, options?: { verifySecrets?: boolean }) => Promise<AppSettings>
  setLocale: (locale: Locale) => Promise<void>
  migrateStorage: (newRoot: string) => Promise<AppSettings>
  refreshPythonStatus: () => Promise<void>

  // Workspaces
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

  // Sessions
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

  // Views & Full-Screen Settings / Trace
  setMainView: (view: MainViewMode) => void
  openSettingsView: () => void
  closeSettingsView: () => void
  openTraceView: () => void
  closeTraceView: () => void
  openWorkflowEditor: (workflowId?: string | null) => void
  closeWorkflowEditor: () => void
  setSettingsModalOpen: (open: boolean) => void
  showToast: (msg: string) => void

  // SubAgents, Ask Tool & Context Compaction (Items #8, #9, #17, #19)
  setActiveSubAgent: (sessionId: string, subAgentId: string | null) => void
  stopSubAgent: (sessionId: string, subAgentId: string) => Promise<void>
  answerAskQuestion: (askId: string, answer: string, skipped: boolean) => Promise<void>
  compactSessionContext: (sessionId: string) => Promise<void>

  // Composer actions
  setComposerMode: (mode: ComposerMode) => void
  setControlMode: (mode: ControlMode) => Promise<void>
  endIterationGoal: (sessionId: string) => Promise<void>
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
    n?: number
    negativePrompt?: string
    seed?: number | undefined
  }) => void
  togglePinMessage: (sessionId: string, itemId: string) => Promise<void>

  // AI Operations
  sendTextMessage: (overrideText?: string, overrideAttachments?: AttachmentItem[]) => Promise<void>
  sendImageGeneration: (override?: {
    prompt?: string
    attachments?: AttachmentItem[]
    originPromptItemId?: string
    sourcePsdPath?: string
  }) => Promise<void>
  retryImageResult: (item: TimelineItem, targetStep: 'f' | 'd') => Promise<void>
  abortSessionTasks: (sessionId: string) => Promise<void>

  // Event handlers from Electron Main
  handleTextEvent: (ev: TextStreamEvent) => void
  handleImageEvent: (ev: ImageGenEvent) => void
  markActiveTasksInterrupted: () => Promise<void>
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
const streamSaveTimers = new Map<string, ReturnType<typeof setTimeout>>()

function clearStreamingSaveTimer(sessionId: string): void {
  const timer = streamSaveTimers.get(sessionId)
  if (timer) {
    clearTimeout(timer)
    streamSaveTimers.delete(sessionId)
  }
}

function findPrimaryPsd(attachments: AttachmentItem[], existing?: string): string | undefined {
  for (const att of attachments) {
    if (att.originPsdPath && /\.ps[db]$/i.test(att.originPsdPath)) {
      return att.originPsdPath
    }
    if (att.kind === 'psd' || /\.ps[db]$/i.test(att.sourcePath)) {
      return att.sourcePath
    }
  }
  return existing
}

function summarizeTitle(prompt: string, attachments: AttachmentItem[], _kind?: 'flow' | 'chat'): string {
  const cleaned = prompt.trim().replace(/\s+/g, ' ')
  if (cleaned) return cleaned.slice(0, 32)
  if (attachments.length > 0) return attachments[0].name.slice(0, 32)
  return 'Session'
}

function captureOriginalSourceAttachments(
  existing: AttachmentItem[] | undefined,
  incoming: AttachmentItem[]
): AttachmentItem[] | undefined {
  if (existing && existing.length > 0) return existing
  if (incoming.length === 0) return existing
  return incoming.map((att) => ({
    ...att,
    selection: undefined,
    selectionMaskDataUrl: undefined,
    selectionDraftOptions: undefined
  }))
}

/**
 * Helper to update chronologically interleaved assistant blocks (Item #1: multiple reasoning
 * blocks interleaved with text output, tool calls, and interactive ask cards).
 */
function mutateAssistantItem(item: TimelineItem, ev: TextStreamEvent): TimelineItem {
  const blocks: AssistantContentBlock[] = item.blocks ? [...item.blocks] : []
  const closeActiveReasoning = () => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]
      if (b.type === 'reasoning' && b.active) {
        blocks[i] = { ...b, active: false }
      }
    }
  }

  if (ev.type === 'start') {
    return {
      ...item,
      isStreaming: true,
      retryAttempt: undefined,
      retryDelayMs: undefined,
      error: undefined
    }
  }

  if (ev.type === 'reasoning_start') {
    const last = blocks[blocks.length - 1]
    if (!last || last.type !== 'reasoning' || !last.active) {
      blocks.push({
        id: `blk_r_${Date.now()}_${blocks.length}`,
        type: 'reasoning',
        text: '',
        active: true
      })
    }
    return { ...item, isReasoningActive: true, blocks }
  }

  if (ev.type === 'reasoning_delta') {
    const delta = ev.delta || ''
    const last = blocks[blocks.length - 1]
    if (last && last.type === 'reasoning' && last.active) {
      blocks[blocks.length - 1] = { ...last, text: last.text + delta }
    } else {
      blocks.push({
        id: `blk_r_${Date.now()}_${blocks.length}`,
        type: 'reasoning',
        text: delta,
        active: true
      })
    }
    return {
      ...item,
      reasoning: (item.reasoning || '') + delta,
      isReasoningActive: true,
      blocks
    }
  }

  if (ev.type === 'reasoning_done') {
    closeActiveReasoning()
    return { ...item, isReasoningActive: false, blocks }
  }

  if (ev.type === 'text_delta') {
    const delta = ev.delta || ''
    closeActiveReasoning()
    const last = blocks[blocks.length - 1]
    if (last && last.type === 'text') {
      blocks[blocks.length - 1] = { ...last, text: last.text + delta }
    } else {
      blocks.push({
        id: `blk_t_${Date.now()}_${blocks.length}`,
        type: 'text',
        text: delta
      })
    }
    return {
      ...item,
      content: item.content + delta,
      isReasoningActive: false,
      blocks
    }
  }

  if ((ev.type === 'tool_start' || ev.type === 'tool_done') && ev.toolCall) {
    closeActiveReasoning()
    const existing = item.toolCalls || []
    const tIdx = existing.findIndex((tc) => tc.id === ev.toolCall!.id)
    const nextCalls =
      tIdx >= 0
        ? existing.map((tc, i) => (i === tIdx ? ev.toolCall! : tc))
        : [...existing, ev.toolCall!]

    const bIdx = blocks.findIndex((b) => b.type === 'tool' && b.toolCall.id === ev.toolCall!.id)
    if (bIdx >= 0) {
      blocks[bIdx] = { id: blocks[bIdx].id, type: 'tool', toolCall: ev.toolCall }
    } else {
      blocks.push({
        id: `blk_tc_${ev.toolCall.id}`,
        type: 'tool',
        toolCall: ev.toolCall
      })
    }
    return { ...item, isReasoningActive: false, toolCalls: nextCalls, blocks }
  }

  if ((ev.type === 'ask_prompt' || ev.type === 'ask_resolved') && ev.ask) {
    closeActiveReasoning()
    const bIdx = blocks.findIndex((b) => b.type === 'ask' && b.ask.askId === ev.ask!.askId)
    if (bIdx >= 0) {
      blocks[bIdx] = { id: blocks[bIdx].id, type: 'ask', ask: ev.ask }
    } else {
      blocks.push({
        id: `blk_ask_${ev.ask.askId}`,
        type: 'ask',
        ask: ev.ask
      })
    }
    return { ...item, isReasoningActive: false, blocks }
  }

  return item
}

function updateItemsForAgent(
  session: Session,
  agentId: string | undefined,
  mapper: (items: TimelineItem[]) => TimelineItem[]
): Session {
  if (!agentId || agentId === session.id) {
    return { ...session, items: mapper(session.items) }
  }
  const subs = session.subAgents || []
  return {
    ...session,
    subAgents: subs.map((sub) =>
      sub.id === agentId ? { ...sub, items: mapper(sub.items), updatedAt: Date.now() } : sub
    )
  }
}

const drafts = new ComposerDrafts()
type StatePatch = Partial<AppState> | ((state: AppState) => Partial<AppState>)
let settingsWrites: Promise<unknown> = Promise.resolve()

function sessionForSend(state: AppState, settings: AppSettings) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId)
  if (session) return session
  const workspace = state.workspaces.find((ws) => ws.id === state.activeWorkspaceId)
  if (workspace) return startChat(workspace, settings, state.draftModels, state.draftControlMode)
  state.openWorkspaceModal()
}

async function listConversations() {
  const sessions = await window.aritsia.session.list()
  return sessions.filter((session) => session.started || session.items.length > 0)
}

function withMessage(sessions: Session[], session: Session) {
  return sessions.some((item) => item.id === session.id)
    ? sessions.map((item) => item.id === session.id ? session : item)
    : [session, ...sessions]
}

const createAppState = (set: (patch: StatePatch) => void, get: () => AppState): AppState => ({
  initialized: false,
  settings: null,
  pythonStatus: null,
  workspaces: [],
  sessions: [],
  activeWorkspaceId: null,
  activeSessionId: null,
  activeAgentBySession: {},
  mainView: 'workspace',
  previousMainView: 'workspace',
  editingWorkflowId: null,
  compactingSessions: {},

  workflowReturnPending: false,
  consumeWorkflowReturn: () => set({ workflowReturnPending: false }),
  setAdvancedImageOptions: (open) => set({ advancedImageOptions: open }),
  ...emptyComposer(),

  timelineQueues: {},
  activeTextTasks: {},
  activeImageTasks: {},

  workspaceModalOpen: false,
  editingWorkspace: null,
  settingsModalOpen: false,
  toastMessage: null,

  bootstrap: async () => {
    const [settings, workspaces, rawSessions, pythonStatus] = await Promise.all([
      window.aritsia.settings.get(),
      window.aritsia.workspace.list(),
      listConversations(),
      window.aritsia.python.status()
    ])

    // Recover any sessions whose thinking/output/tool/image task was cut off when the app closed
    const now = Date.now()
    const dirtySessions: Session[] = []
    const sessions = rawSessions.map((s) => {
      const { session: recovered, changed } = recoverInterruptedSession(s, now)
      if (changed) dirtySessions.push(recovered)
      return recovered
    })
    if (dirtySessions.length > 0) {
      await Promise.all(
        dirtySessions.map((s) => window.aritsia.session.save(s).catch(() => s))
      )
    }

    drafts.open(settings.storageRoot)
    const savedDraft = drafts.restoreWorkspace(workspaces)
    const activeWorkspaceId = savedDraft?.id ?? workspaces[0]?.id ?? null
    const firstSession = !savedDraft && activeWorkspaceId
      ? sessions.find((s) => s.workspaceId === activeWorkspaceId) ?? null
      : null

    set({
      initialized: true,
      settings,
      pythonStatus,
      workspaces,
      sessions,
      activeWorkspaceId,
      activeSessionId: firstSession?.id ?? null
    })
  },

  updateSettings: (patch, options) => {
    const write = settingsWrites.then(async () => {
      const settings = await window.aritsia.settings.update(patch, options)
      set({ settings })
      return settings
    })
    settingsWrites = write.catch(() => {})
    return write
  },

  setLocale: async (locale) => {
    await get().updateSettings({ locale })
  },

  migrateStorage: async (newRoot) => {
    const updated = await window.aritsia.settings.migrateStorage(newRoot)
    const [workspaces, sessions] = await Promise.all([
      window.aritsia.workspace.list(),
      listConversations()
    ])
    drafts.open(updated.storageRoot, true)
    set({ settings: updated, workspaces, sessions })
    return updated
  },

  refreshPythonStatus: async () => {
    const status = await window.aritsia.python.status()
    set({ pythonStatus: status })
  },

  openWorkspaceModal: (ws = null) => set({ workspaceModalOpen: true, editingWorkspace: ws }),
  closeWorkspaceModal: () => set({ workspaceModalOpen: false, editingWorkspace: null }),

  createWorkspace: async (input) => {
    const ws = await window.aritsia.workspace.create(input)
    set((st) => ({
      workspaces: [...st.workspaces, ws],
      activeWorkspaceId: ws.id,
      activeSessionId: null,
      mainView: 'workspace',
      workspaceModalOpen: false,
      editingWorkspace: null
    }))
    return ws
  },

  updateWorkspace: async (id, patch) => {
    const ws = await window.aritsia.workspace.update(id, patch)
    const sessions = await listConversations()
    set((st) => ({
      workspaces: st.workspaces.map((w) => (w.id === id ? ws : w)),
      sessions,
      workspaceModalOpen: false,
      editingWorkspace: null
    }))
    return ws
  },

  deleteWorkspace: async (id) => {
    await window.aritsia.workspace.delete(id)
    get().sessions.filter((sess) => sess.workspaceId === id).forEach((sess) => drafts.forget(sess.id))
    set((st) => {
      const remainingWs = st.workspaces.filter((w) => w.id !== id)
      const remainingSess = st.sessions.filter((s) => s.workspaceId !== id)
      const nextWsId =
        st.activeWorkspaceId === id ? remainingWs[0]?.id ?? null : st.activeWorkspaceId
      const nextSessId =
        st.activeSessionId && remainingSess.some((s) => s.id === st.activeSessionId)
          ? st.activeSessionId
          : null
      return {
        workspaces: remainingWs,
        sessions: remainingSess,
        activeWorkspaceId: nextWsId,
        activeSessionId: nextSessId
      }
    })
  },

  selectWorkspace: (workspaceId) => {
    const st = get()
    const currSess = st.sessions.find((s) => s.id === st.activeSessionId)
    if (currSess && !currSess.started && currSess.workspaceId !== workspaceId) {
      void st.switchSessionWorkspaceIfUnstarted(currSess.id, workspaceId)
      return
    }
    set({
      activeWorkspaceId: workspaceId,
      mainView: 'workspace',
      activeSessionId: currSess && currSess.workspaceId === workspaceId ? currSess.id : null
    })
  },

  openWorkspaceHome: (workspaceId) => {
    set({
      activeWorkspaceId: workspaceId,
      activeSessionId: null,
      mainView: 'workspace'
    })
  },

  openDraft: (workspaceId) => {
    const state = get()
    const target = workspaceId || drafts.draftWorkspace(state.workspaces)?.id || state.activeWorkspaceId || state.workspaces[0]?.id
    if (target) state.openWorkspaceHome(target)
    else state.openWorkspaceModal()
  },

  selectSession: (sessionId) => {
    const st = get()
    const target = st.sessions.find((s) => s.id === sessionId)
    if (!target) return

    // Viewing a completed session clears its white unread dot
    let updatedSessions = st.sessions
    if (target.unreadDone) {
      const cleared: Session = { ...target, unreadDone: false }
      updatedSessions = st.sessions.map((s) => (s.id === sessionId ? cleared : s))
      void window.aritsia.session.save(cleared)
    }

    set({
      sessions: updatedSessions,
      activeWorkspaceId: target.workspaceId,
      activeSessionId: sessionId,
      mainView: 'workspace'
    })
  },

  renameSession: async (sessionId, newTitle) => {
    const trimmed = newTitle.trim()
    if (!trimmed) return
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess || sess.title === trimmed) return
    const updated: Session = { ...sess, title: trimmed }
    set({ sessions: st.sessions.map((s) => s.id === sessionId ? updated : s) })
    await window.aritsia.session.save(updated)
  },

  deleteSession: async (sessionId) => {
    await window.aritsia.session.delete(sessionId)
    drafts.forget(sessionId)
    set((st) => ({
      sessions: st.sessions.filter((s) => s.id !== sessionId),
      activeSessionId: st.activeSessionId === sessionId ? null : st.activeSessionId
    }))
  },

  switchSessionWorkspaceIfUnstarted: async (sessionId, newWorkspaceId) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess || sess.started || sess.workspaceId === newWorkspaceId) return
    const saved = await window.aritsia.session.save({
      ...sess,
      workspaceId: newWorkspaceId
    })
    set((prev) => ({
      activeWorkspaceId: newWorkspaceId,
      sessions: prev.sessions.map((s) => (s.id === sessionId ? saved : s))
    }))
  },

  setSessionModels: async (sessionId, patch) => {
    const state = get()
    if (!sessionId) {
      set({ draftModels: { ...state.draftModels, ...patch } })
      return
    }
    const session = state.sessions.find((item) => item.id === sessionId)
    if (!session) return
    const subId = state.activeAgentBySession[sessionId]
    const updated = subId ? {
      ...session,
      subAgents: session.subAgents?.map((agent) => agent.id === subId ? { ...agent, ...patch } : agent)
    } : { ...session, ...patch }
    set({ sessions: state.sessions.map((s) => s.id === sessionId ? updated : s) })
    await window.aritsia.session.save(updated)
  },

  setSessionStatus: async (sessionId, status) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess) return
    const updated: Session = {
      ...sess,
      status,
      stage: status === 'completed' ? 'h' : sess.stage,
      hasError: status === 'error' ? true : false
    }
    const saved = await window.aritsia.session.save(updated)
    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === sessionId ? saved : s))
    }))
  },

  recordMergeOnItem: async (sessionId, itemId, entry) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess) return
    const updatedItems = sess.items.map((it) =>
      it.id === itemId
        ? {
            ...it,
            mergedHistory: [...(it.mergedHistory || []), { ...entry, timestamp: Date.now() }]
          }
        : it
    )
    const updated: Session = {
      ...sess,
      stage: 'h',
      status: sess.kind === 'flow' ? 'completed' : sess.status,
      items: updatedItems
    }
    const saved = await window.aritsia.session.save(updated)
    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === sessionId ? saved : s))
    }))
  },

  setMainView: (view) =>
    set((st) => ({
      mainView: view,
      settingsModalOpen: view === 'settings',
      previousMainView:
        view === 'settings' || view === 'trace' || view === 'workflow_editor'
          ? st.mainView === 'stats'
            ? 'stats'
            : 'workspace'
          : view
    })),

  openSettingsView: () =>
    set((st) => ({
      previousMainView: st.mainView === 'stats' ? 'stats' : 'workspace',
      mainView: 'settings',
      settingsModalOpen: true
    })),

  closeSettingsView: () =>
    set((st) => ({
      mainView: st.previousMainView || 'workspace',
      settingsModalOpen: false
    })),

  openTraceView: () =>
    set((st) => ({
      previousMainView: st.mainView === 'stats' ? 'stats' : 'workspace',
      mainView: 'trace',
      settingsModalOpen: false
    })),

  closeTraceView: () =>
    set((st) => ({
      mainView: st.previousMainView || 'workspace'
    })),

  openWorkflowEditor: (workflowId = null) => {
    if (isAndroidPhoneLayout()) return
    set({
      mainView: 'workflow_editor',
      editingWorkflowId: workflowId
    })
  },

  closeWorkflowEditor: () =>
    set({
      mainView: 'settings',
      workflowReturnPending: true,
      editingWorkflowId: null
    }),

  forkSessionAtItem: async (sessionId, itemId, agentId) => {
    const st = get()
    const source = st.sessions.find((s) => s.id === sessionId)
    if (!source) return null
    const agent = agentId ? source.subAgents?.find((sub) => sub.id === agentId) : undefined
    if (agentId && !agent) return null
    const items = agent?.items ?? source.items
    const cutIdx = items.findIndex((it) => it.id === itemId)
    if (cutIdx < 0) return null
    const slicedItems = structuredClone(items.slice(0, cutIdx + 1))
    const locale = st.settings?.locale ?? 'zh_CN'
    const forkTitle = `${agent?.title ?? source.title} (Fork)`
    const created = await window.aritsia.session.create({
      workspaceId: source.workspaceId,
      kind: agent ? 'chat' : source.kind,
      title: forkTitle
    })
    const forked: Session = {
      ...created,
      started: slicedItems.length > 0,
      selectedTextProviderId: agent?.selectedTextProviderId ?? source.selectedTextProviderId,
      selectedTextModel: agent?.selectedTextModel ?? source.selectedTextModel,
      selectedImageProviderId: agent?.selectedImageProviderId ?? source.selectedImageProviderId,
      selectedImageModel: agent?.selectedImageModel ?? source.selectedImageModel,
      selectedReasoningEffort: agent?.selectedReasoningEffort ?? source.selectedReasoningEffort,
      controlMode: agent ? 'read_only' : source.controlMode,
      primaryPsdPath: source.primaryPsdPath,
      originalSourceAttachments: source.originalSourceAttachments
        ? structuredClone(source.originalSourceAttachments)
        : undefined,
      items: slicedItems,
      updatedAt: Date.now()
    }
    const saved = await window.aritsia.session.save(recoverInterruptedSession(forked).session)
    set((prev) => ({
      sessions: [saved, ...prev.sessions.filter((s) => s.id !== saved.id)],
      activeSessionId: saved.id,
      mainView: 'workspace'
    }))
    st.showToast(locale === 'zh_CN' ? `已从此处分支出新对话：${forkTitle}` : `Forked conversation: ${forkTitle}`)
    return saved
  },

  setSettingsModalOpen: (open) => {
    if (open) get().openSettingsView()
    else get().closeSettingsView()
  },

  setActiveSubAgent: (sessionId, subAgentId) =>
    set((prev) => ({
      activeAgentBySession: { ...prev.activeAgentBySession, [sessionId]: subAgentId }
    })),

  stopSubAgent: async (sessionId, subAgentId) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    const targetSub = sess?.subAgents?.find((x) => x.id === subAgentId)
    await window.aritsia.agent.stopSubAgent({ sessionId, targetAgentId: subAgentId })
    // Merge persisted SubAgents, Trace events, and any new parent stop-notice items without clobbering live Root streaming
    const allSessions = await window.aritsia.session.list()
    const diskSess = allSessions.find((s) => s.id === sessionId)
    if (diskSess) {
      set((prev) => ({
        sessions: prev.sessions.map((s) => {
          if (s.id !== sessionId) return s
          const liveIds = new Set(s.items.map((it) => it.id))
          const newSystemNotices = diskSess.items.filter(
            (it) => it.role === 'system' && !liveIds.has(it.id)
          )
          return {
            ...s,
            items: newSystemNotices.length > 0 ? [...s.items, ...newSystemNotices] : s.items,
            subAgents: diskSess.subAgents,
            traceEvents: diskSess.traceEvents
          }
        })
      }))
    }
    const locale = st.settings?.locale ?? 'zh_CN'
    st.showToast(t(locale, 'subAgentStoppedNotice', { title: targetSub?.title || subAgentId }))
  },

  answerAskQuestion: async (askId, answer, skipped) => {
    await window.aritsia.agent.answerAsk({ askId, answer, skipped })
  },

  compactSessionContext: async (sessionId) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess || !st.settings) return
    const activeSubId = st.activeAgentBySession[sessionId] || null
    const targetSub = activeSubId ? sess.subAgents?.find((x) => x.id === activeSubId) : null
    const targetItems = targetSub ? targetSub.items : sess.items
    const model =
      (targetSub?.selectedTextModel || sess.selectedTextModel || st.settings.defaultTextModel)
    const providerId =
      targetSub?.selectedTextProviderId ||
      sess.selectedTextProviderId ||
      st.settings.defaultTextProviderId

    set((prev) => ({
      compactingSessions: { ...prev.compactingSessions, [sessionId]: true }
    }))
    try {
      const outcome = await window.aritsia.agent.compactContext({
        sessionId,
        agentId: targetSub?.id || sessionId,
        providerId,
        model,
        items: targetItems
      })
      if (outcome) {
        const cmpItem: TimelineItem = {
          id: `msg_cmp_${Date.now()}`,
          role: 'system',
          mode: 'text',
          createdAt: Date.now(),
          content: outcome.summary,
          compactionSummary: outcome
        }
        const latestSess = get().sessions.find((s) => s.id === sessionId) || sess
        const updatedSess = updateItemsForAgent(latestSess, targetSub?.id, (items) =>
          insertCompactionCheckpoint(items, cmpItem)
        )
        const saved = await window.aritsia.session.save(updatedSess)
        set((prev) => ({
          sessions: prev.sessions.map((s) => (s.id === sessionId ? saved : s))
        }))
        st.showToast(t(st.settings.locale, 'compactionDoneToast', { count: outcome.compactedCount }))
      }
    } catch (error) {
      st.showToast(error instanceof Error ? error.message : String(error))
    } finally {
      set((prev) => ({
        compactingSessions: { ...prev.compactingSessions, [sessionId]: false }
      }))
    }
  },

  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer)
    set({ toastMessage: msg })
    toastTimer = setTimeout(() => set({ toastMessage: null }), 3200)
  },

  setComposerMode: (mode) => set({ composerMode: mode }),

  setControlMode: async (mode) => {
    const st = get()
    const activeSess = st.sessions.find((s) => s.id === st.activeSessionId)
    if (activeSess) {
      const updated = { ...activeSess, controlMode: mode }
      set({ sessions: st.sessions.map((s) => s.id === updated.id ? updated : s) })
      await window.aritsia.session.save(updated)
    } else {
      set({ draftControlMode: mode })
    }
  },

  endIterationGoal: async (sessionId) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess || !sess.iterationGoal) return
    const endedGoal = {
      ...sess.iterationGoal,
      status: 'ended' as const,
      updatedAt: Date.now()
    }
    const updated: Session = { ...sess, iterationGoal: endedGoal }
    const saved = await window.aritsia.session.save(updated)
    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === sessionId ? saved : s))
    }))
    const locale = st.settings?.locale ?? 'zh_CN'
    st.showToast(t(locale, 'endIterationToast'))
  },

  referenceOriginalImages: (sessionId) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess) return
    let originals = sess.originalSourceAttachments || []
    if (originals.length === 0) {
      for (const it of sess.items) {
        if (it.role === 'user' && it.attachments && it.attachments.length > 0) {
          originals = it.attachments.map((att) => ({
            ...att,
            selection: undefined,
            selectionMaskDataUrl: undefined,
            selectionDraftOptions: undefined
          }))
          break
        }
      }
    }
    const locale = st.settings?.locale ?? 'zh_CN'
    if (originals.length === 0) {
      st.showToast(t(locale, 'noOriginalImageToast'))
      return
    }
    const existingPaths = new Set(st.composerAttachments.map((a) => a.path))
    const toAdd = originals
      .filter((a) => !existingPaths.has(a.path))
      .map((a) => ({ ...a, id: `att_orig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` }))
    if (toAdd.length > 0) {
      set((prev) => ({
        composerAttachments: [...prev.composerAttachments, ...toAdd]
      }))
    }
    st.showToast(t(locale, 'originalImageAttachedToast'))
  },

  setComposerPrompt: (text) => set({ composerPrompt: text }),

  extractPromptToComposer: (selectedText) => {
    const cleaned = selectedText.trim()
    if (!cleaned) return
    // Per spec: extracts selected text into composer input (image prompt mode), does NOT send!
    set({
      composerMode: 'image',
      composerPrompt: cleaned
    })
  },

  addAttachments: (items) =>
    set((st) => ({
      composerAttachments: [...st.composerAttachments, ...items]
    })),

  updateAttachment: (id, patch) =>
    set((st) => ({
      composerAttachments: st.composerAttachments.map((a) =>
        a.id === id ? { ...a, ...patch } : a
      )
    })),

  removeAttachment: (id) =>
    set((st) => ({
      composerAttachments: st.composerAttachments.filter((a) => a.id !== id)
    })),

  clearAttachments: () => set({ composerAttachments: [] }),

  setImageOptions: (patch) =>
    set((st) => ({
      imageSize: patch.size ?? st.imageSize,
      imageQuality: patch.quality ?? st.imageQuality,
      imageBackground: patch.background ?? st.imageBackground,
      imageCount: patch.n ?? st.imageCount,
      imageNegativePrompt:
        patch.negativePrompt !== undefined ? patch.negativePrompt : st.imageNegativePrompt,
      imageSeed: 'seed' in patch ? patch.seed : st.imageSeed
    })),

  togglePinMessage: async (sessionId, itemId) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess) return
    const next: Session = {
      ...sess,
      items: sess.items.map((it) => (it.id === itemId ? { ...it, pinned: !it.pinned } : it)),
      updatedAt: Date.now()
    }
    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === sessionId ? next : s))
    }))
    await window.aritsia.session.save(next)
  },

  sendTextMessage: async (overrideText, overrideAttachments) => {
    const st = get()
    if (!st.settings) return

    const session = sessionForSend(st, st.settings)
    if (!session) return

    const promptText = (overrideText ?? st.composerPrompt).trim()
    const attachments = overrideAttachments ?? st.composerAttachments
    if (!promptText && attachments.length === 0) return

    const activeSubId = st.activeAgentBySession[session.id] || null
    const activeSub = activeSubId
      ? (session.subAgents || []).find((sub) => sub.id === activeSubId) || null
      : null
    if (get().activeTextTasks[activeSub?.id ?? session.id] || activeSub?.status === 'running') return

    // Item #8: Instant SubAgents are strictly model-only and cannot receive direct user messages
    if (activeSub && activeSub.mode === 'instant') {
      st.showToast(t(st.settings.locale, 'subAgentInstantLocked'))
      return
    }

    const model =
      activeSub?.selectedTextModel || session.selectedTextModel || st.settings.defaultTextModel
    const textProviderId =
      activeSub?.selectedTextProviderId ||
      session.selectedTextProviderId ||
      st.settings.defaultTextProviderId
    const imageProviderId = session.selectedImageProviderId || st.settings.defaultImageProviderId
    if (textProviderId && !st.settings.providers.some((p) => p.id === textProviderId)) {
      st.showToast(st.settings.locale === 'zh_CN' ? '原供应商已移除，请重新选择文本模型' : 'Provider removed. Select a text model again.')
      return
    }
    if (!model) {
      st.showToast(
        st.settings.locale === 'zh_CN'
          ? '请先在设置或底部栏选择一个文本模型'
          : 'Please select a text model first'
      )
      return
    }

    const now = Date.now()
    const userItem: TimelineItem = {
      id: `msg_u_${now}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      mode: 'text',
      createdAt: now,
      content: promptText,
      attachments: attachments.length > 0 ? [...attachments] : undefined
    }

    const assistantItemId = `msg_a_${now + 1}_${Math.random().toString(36).slice(2, 6)}`
    const assistantPlaceholder: TimelineItem = {
      id: assistantItemId,
      role: 'assistant',
      mode: 'text',
      createdAt: now + 1,
      model,
      content: '',
      reasoning: '',
      blocks: [],
      isStreaming: true
    }

    const effectiveControlMode: ControlMode =
      session.controlMode || st.settings.controlMode || 'read_only'
    const supportsGoalMode =
      effectiveControlMode === 'accelerate' || effectiveControlMode === 'unrestricted'
    const nextGoal =
      !activeSub &&
      supportsGoalMode &&
      session.iterationGoal &&
      session.iterationGoal.status === 'awaiting_review'
        ? { ...session.iterationGoal, status: 'active' as const, updatedAt: now }
        : session.iterationGoal

    let updatedSession: Session
    let historyToSend: TimelineItem[]

    if (activeSub) {
      historyToSend = [...activeSub.items, userItem]
      updatedSession = {
        ...session,
        subAgents: (session.subAgents || []).map((sub) =>
          sub.id === activeSub.id
            ? {
                ...sub,
                status: 'running' as const,
                activationCount: sub.activationCount + 1,
                updatedAt: now,
                items: [...sub.items, userItem, assistantPlaceholder]
              }
            : sub
        )
      }
    } else {
      historyToSend = [...session.items, userItem]
      updatedSession = {
        ...session,
        started: true,
        hasError: false,
        controlMode: effectiveControlMode,
        iterationGoal: nextGoal,
        status: session.status === 'error' ? 'active' : session.status,
        title: !session.started ? summarizeTitle(promptText, attachments, session.kind) : session.title,
        primaryPsdPath: findPrimaryPsd(attachments, session.primaryPsdPath),
        originalSourceAttachments: captureOriginalSourceAttachments(
          session.originalSourceAttachments,
          attachments
        ),
        items: [...session.items, userItem, assistantPlaceholder]
      }
    }

    const requestId = `req_txt_${now}_${Math.random().toString(36).slice(2, 6)}`
    const taskKey = activeSub ? activeSub.id : session.id

    set((prev) => ({
      sessions: withMessage(prev.sessions, updatedSession),
      activeSessionId: session.id,
      composerPrompt: overrideText !== undefined ? prev.composerPrompt : '',
      composerAttachments: overrideAttachments !== undefined ? prev.composerAttachments : [],
      activeTextTasks: {
        ...prev.activeTextTasks,
        [taskKey]: {
          requestId,
          sessionId: session.id,
          itemId: assistantItemId,
          liveTokensPerSecond: 0
        }
      },
      timelineQueues: {
        ...prev.timelineQueues,
        [session.id]: {
          ...(prev.timelineQueues[session.id] || createInitialQueueState()),
          phase: 'outputting'
        }
      }
    }))

    await window.aritsia.session.save(updatedSession)

    if (!activeSub && !session.started) {
      const firstRequest = promptText || attachments.map((item) => item.name).join(', ')
      void window.aritsia.openai.generateTitle({ model, providerId: textProviderId, prompt: firstRequest })
        .then(async (title) => {
          const latest = get().sessions.find((s) => s.id === session.id)
          if (latest?.title === updatedSession.title && latest.items[0]?.id === userItem.id) {
            await get().renameSession(session.id, title)
          }
        })
        .catch((error) => console.warn('Could not summarize the conversation title', error))
    }
    const resolvedEffort = activeSub?.selectedReasoningEffort ??
      updatedSession.selectedReasoningEffort ?? st.settings.reasoningEffort

    void window.aritsia.openai.sendText({
      requestId,
      workspaceId: updatedSession.workspaceId,
      sessionId: updatedSession.id,
      agentId: activeSub ? activeSub.id : updatedSession.id,
      itemId: assistantItemId,
      providerId: textProviderId,
      model,
      reasoningEffort: resolvedEffort,
      controlMode: effectiveControlMode,
      imageProviderId,
      imageModel: updatedSession.selectedImageModel || st.settings.defaultImageModel,
      primaryPsdPath: updatedSession.primaryPsdPath,
      imageDefaults: {
        size: st.imageSize,
        quality: st.imageQuality,
        background: st.imageBackground,
        n: st.imageCount
      },
      activeGoal:
        !activeSub && supportsGoalMode && nextGoal && nextGoal.status !== 'ended'
          ? nextGoal
          : null,
      history: historyToSend
    })
  },

  sendImageGeneration: async (override) => {
    const st = get()
    if (!st.settings) return

    const session = sessionForSend(st, st.settings)
    if (!session) return
    if (get().activeImageTasks[session.id]) return

    const promptText = (override?.prompt ?? st.composerPrompt).trim()
    const attachments = override?.attachments ?? st.composerAttachments
    if (!promptText) {
      st.showToast(
        st.settings.locale === 'zh_CN' ? '请输入图像生成提示词' : 'Please enter an image prompt'
      )
      return
    }

    const model = session.selectedImageModel || st.settings.defaultImageModel
    const imageProviderId = session.selectedImageProviderId || st.settings.defaultImageProviderId
    if (imageProviderId && !st.settings.providers.some((p) => p.id === imageProviderId)) {
      st.showToast(st.settings.locale === 'zh_CN' ? '原供应商已移除，请重新选择生图模型' : 'Provider removed. Select an image model again.')
      return
    }
    if (!model) {
      st.showToast(
        st.settings.locale === 'zh_CN'
          ? '请先在设置或底部栏选择一个图像生成模型'
          : 'Please select an image generation model first'
      )
      return
    }

    // Find latest user text message ID as origin prompt for "Re-analyze (Step d)" retry
    let originPromptItemId = override?.originPromptItemId
    if (!originPromptItemId) {
      for (let i = session.items.length - 1; i >= 0; i--) {
        if (session.items[i].role === 'user' && session.items[i].mode === 'text') {
          originPromptItemId = session.items[i].id
          break
        }
      }
    }

    const sourcePsdPath = override?.sourcePsdPath || findPrimaryPsd(attachments, session.primaryPsdPath)
    const now = Date.now()
    const requestId = `req_img_${now}_${Math.random().toString(36).slice(2, 6)}`
    const itemId = `msg_img_${now}_${Math.random().toString(36).slice(2, 6)}`

    const genParams: ImageGenerationParams = {
      model,
      prompt: promptText,
      negativePrompt: st.imageNegativePrompt.trim() || undefined,
      seed: st.imageSeed,
      size: st.imageSize,
      quality: st.imageQuality,
      background: st.imageBackground,
      n: st.imageCount,
      attachments: [...attachments]
    }

    const imagePlaceholder: TimelineItem = {
      id: itemId,
      role: 'image_result',
      mode: 'image',
      createdAt: now,
      model,
      content: promptText,
      attachments: [...attachments],
      imageParams: genParams,
      originPromptItemId,
      sourcePsdPath,
      isStreaming: true
    }

    const updatedSession: Session = {
      ...session,
      started: true,
      hasError: false,
      status: session.status === 'error' ? 'active' : session.status,
      title: !session.started ? summarizeTitle(promptText, attachments, session.kind) : session.title,
      primaryPsdPath: sourcePsdPath,
      originalSourceAttachments: captureOriginalSourceAttachments(
        session.originalSourceAttachments,
        attachments
      ),
      items: [...session.items, imagePlaceholder]
    }

    set((prev) => ({
      sessions: withMessage(prev.sessions, updatedSession),
      activeSessionId: session.id,
      composerPrompt: override?.prompt !== undefined ? prev.composerPrompt : '',
      activeImageTasks: {
        ...prev.activeImageTasks,
        [session.id]: {
          requestId,
          sessionId: session.id,
          itemId,
          params: genParams,
          originPromptItemId,
          sourcePsdPath,
          startedAt: now
        }
      }
    }))

    await window.aritsia.session.save(updatedSession)

    void window.aritsia.openai.generateImage({
      requestId,
      workspaceId: updatedSession.workspaceId,
      sessionId: updatedSession.id,
      itemId,
      providerId: imageProviderId,
      params: genParams
    })
  },

  retryImageResult: async (item, targetStep) => {
    const st = get()
    const session = st.sessions.find((s) => s.id === st.activeSessionId)
    if (!session) return

    if (targetStep === 'f') {
      // Default highlighted retry -> jump to step f (re-run image generation directly)
      if (!item.imageParams) return
      await st.sendImageGeneration({
        prompt: item.imageParams.prompt,
        attachments: item.imageParams.attachments,
        originPromptItemId: item.originPromptItemId,
        sourcePsdPath: item.sourcePsdPath || session.primaryPsdPath
      })
    } else {
      // Non-highlighted retry -> jump back to step d (re-analyze request with text model!)
      const origin = item.originPromptItemId
        ? session.items.find((x) => x.id === item.originPromptItemId)
        : undefined
      const locale = st.settings?.locale || 'zh_CN'
      const baseInstruction =
        locale === 'zh_CN'
          ? `我对上一张生成结果不太满意（原提示词：${item.imageParams?.prompt || item.content}）。请重新分析原需求和参考图，指出可能的问题并给出改进后的图像生成提示词。`
          : `I'm not fully satisfied with the previous generated result (prompt: "${item.imageParams?.prompt || item.content}"). Please re-analyze the original request and reference images, identify improvements, and draft a refined image prompt.`
      const retryAttachments: AttachmentItem[] = [...(origin?.attachments || [])]
      if (item.images && item.images[0]) {
        retryAttachments.push({
          id: `att_prev_${Date.now()}`,
          kind: 'image',
          name: 'previous_result.png',
          path: item.images[0].path,
          sourcePath: item.images[0].path,
          mimeType: 'image/png',
          width: item.images[0].width,
          height: item.images[0].height
        })
      }
      set({ composerMode: 'text' })
      await st.sendTextMessage(baseInstruction, retryAttachments)
    }
  },

  abortSessionTasks: async (sessionId) => {
    const st = get()
    const activeSubId = st.activeAgentBySession[sessionId] || null
    if (activeSubId) {
      await st.stopSubAgent(sessionId, activeSubId)
      return
    }
    const txt = st.activeTextTasks[sessionId]
    const img = st.activeImageTasks[sessionId]
    if (txt) await window.aritsia.openai.abort(txt.requestId)
    if (img) await window.aritsia.openai.abort(img.requestId)
  },

  handleTextEvent: (ev) => {
    const st = get()
    const session = st.sessions.find((s) => s.id === ev.sessionId)
    if (!session) return

    const isSubEvent = Boolean(ev.agentId && ev.agentId !== ev.sessionId)
    const taskKey = isSubEvent ? ev.agentId! : ev.sessionId
    const prevQueue = st.timelineQueues[ev.sessionId] || createInitialQueueState()

    // Trace event append (Item #9)
    if (ev.type === 'trace_event' && ev.traceEvent) {
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId
            ? { ...s, traceEvents: [...(s.traceEvents || []), ev.traceEvent!] }
            : s
        )
      }))
      return
    }

    // SubAgent lifecycle upsert (Item #8)
    if (ev.type === 'subagent_updated' && ev.subAgent) {
      const incoming = ev.subAgent
      set((prev) => ({
        sessions: prev.sessions.map((s) => {
          if (s.id !== ev.sessionId) return s
          const subs = s.subAgents || []
          const exists = subs.some((x) => x.id === incoming.id)
          const nextSubs = exists
            ? subs.map((x) => {
                if (x.id !== incoming.id) return x
                // Preserve live streamed blocks on running item if incoming doesn't carry newer blocks
                const mergedItems = incoming.items.map((incItem) => {
                  const localItem = x.items.find((li) => li.id === incItem.id)
                  if (localItem?.blocks && localItem.blocks.length > 0 && !incItem.blocks) {
                    return { ...incItem, blocks: localItem.blocks, toolCalls: localItem.toolCalls || incItem.toolCalls }
                  }
                  return incItem
                })
                return { ...incoming, items: mergedItems }
              })
            : [...subs, incoming]
          return { ...s, subAgents: nextSubs }
        })
      }))
      return
    }

    const activeTask = st.activeTextTasks[taskKey]
    if (activeTask) {
      if (activeTask.requestId !== ev.requestId || activeTask.itemId !== ev.itemId) return
    } else if (
      !isSubEvent ||
      !session.subAgents?.some((sub) => sub.id === ev.agentId && sub.items.some(
        (item) => item.id === ev.itemId && item.isStreaming
      ))
    ) {
      return
    }

    // Auto context compaction checkpoint (Item #19)
    if (ev.type === 'compaction_done' && ev.compaction) {
      const cmp = ev.compaction
      const cmpItem: TimelineItem = {
        id: cmp.itemId,
        role: 'system',
        mode: 'text',
        createdAt: Date.now(),
        content: cmp.summary,
        compactionSummary: {
          beforeItemId: cmp.beforeItemId,
          compactedCount: cmp.compactedCount,
          estimatedSavedTokens: cmp.estimatedSavedTokens,
          summary: cmp.summary
        }
      }
      const nextSess = updateItemsForAgent(session, ev.agentId, (items) => insertCompactionCheckpoint(items, cmpItem))
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? nextSess : s))
      }))
      const locale = st.settings?.locale ?? 'zh_CN'
      st.showToast(t(locale, 'compactionDoneToast', { count: cmp.compactedCount }))
      return
    }

    // Per-step usage & speed update (Item #10: includes thinking steps, abort, and network error)
    if (ev.type === 'usage' && ev.usage) {
      const nextUsage = ev.usage
      const nextSpeed = ev.tokensPerSecond ?? nextUsage.tokensPerSecond
      set((prev) => ({
        sessions: prev.sessions.map((s) => {
          if (s.id !== ev.sessionId) return s
          if (isSubEvent) {
            return {
              ...s,
              subAgents: (s.subAgents || []).map((sub) =>
                sub.id === ev.agentId
                  ? {
                      ...sub,
                      contextUsedTokens:
                        nextUsage.totalTokens > 0
                          ? nextUsage.totalTokens
                          : sub.contextUsedTokens,
                      items: sub.items.map((it) =>
                        it.id === ev.itemId ? { ...it, usage: nextUsage } : it
                      )
                    }
                  : sub
              )
            }
          }
          return {
            ...s,
            contextUsedTokens:
              nextUsage.totalTokens > 0 ? nextUsage.totalTokens : s.contextUsedTokens,
            items: s.items.map((it) => (it.id === ev.itemId ? { ...it, usage: nextUsage } : it))
          }
        }),
        ...(nextSpeed !== undefined && prev.activeTextTasks[taskKey]
          ? {
              activeTextTasks: {
                ...prev.activeTextTasks,
                [taskKey]: {
                  ...prev.activeTextTasks[taskKey],
                  liveTokensPerSecond: nextSpeed
                }
              }
            }
          : {})
      }))
      return
    }

    if (
      ev.type === 'start' ||
      ev.type === 'reasoning_start' ||
      ev.type === 'reasoning_delta' ||
      ev.type === 'text_delta' ||
      ev.type === 'tool_start' ||
      ev.type === 'tool_done' ||
      ev.type === 'ask_prompt' ||
      ev.type === 'ask_resolved'
    ) {
      const nextSess = updateItemsForAgent(session, ev.agentId, (items) =>
        items.map((it) => (it.id === ev.itemId ? mutateAssistantItem(it, ev) : it))
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? nextSess : s)),
        ...(ev.type === 'start' && !isSubEvent
          ? {
              timelineQueues: {
                ...prev.timelineQueues,
                [ev.sessionId]: { ...prevQueue, phase: 'outputting' }
              }
            }
          : ev.type === 'reasoning_start' && !isSubEvent
            ? {
                timelineQueues: {
                  ...prev.timelineQueues,
                  [ev.sessionId]: { ...prevQueue, phase: 'reasoning' }
                }
              }
            : {}),
        ...(ev.tokensPerSecond !== undefined && prev.activeTextTasks[taskKey]
          ? {
              activeTextTasks: {
                ...prev.activeTextTasks,
                [taskKey]: {
                  ...prev.activeTextTasks[taskKey],
                  liveTokensPerSecond: ev.tokensPerSecond
                }
              }
            }
          : {})
      }))
      // Persist streaming progress periodically (and immediately on tool/ask boundaries) so app crashes preserve exact interruption point
      if (ev.type === 'tool_start' || ev.type === 'tool_done' || ev.type === 'ask_prompt') {
        clearStreamingSaveTimer(ev.sessionId)
        void window.aritsia.session.save(nextSess)
      } else if (!streamSaveTimers.has(ev.sessionId)) {
        const sid = ev.sessionId
        streamSaveTimers.set(
          sid,
          setTimeout(() => {
            streamSaveTimers.delete(sid)
            const latest = get().sessions.find((s) => s.id === sid)
            if (latest) void window.aritsia.session.save(latest)
          }, 1200)
        )
      }
      return
    }

    if (ev.type === 'reasoning_done') {
      if (isSubEvent) {
        const nextSess = updateItemsForAgent(session, ev.agentId, (items) =>
          items.map((it) => (it.id === ev.itemId ? mutateAssistantItem(it, ev) : it))
        )
        set((prev) => ({
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? nextSess : s))
        }))
        return
      }
      const marked = session.items.map((it) =>
        it.id === ev.itemId ? mutateAssistantItem(it, ev) : it
      )
      const { items: nextItems, queue: nextQueue } = onTextPhaseTransition(
        marked,
        prevQueue,
        'outputting',
        'reasoning_done'
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: nextItems } : s
        ),
        timelineQueues: {
          ...prev.timelineQueues,
          [ev.sessionId]: nextQueue
        }
      }))
      return
    }

    if (ev.type === 'fill_image_prompt' && ev.filledPrompt) {
      // Tier 1 ("帮我填写"): Switch composer to Image Mode & fill pure prompt WITHOUT sending!
      const fp = ev.filledPrompt
      const isViewingAgent = st.activeSessionId === ev.sessionId &&
        (st.activeAgentBySession[ev.sessionId] || null) === (isSubEvent ? ev.agentId : null)
      if (isViewingAgent) {
        // Carry over latest user attachments into composer if none currently staged
        let nextAttachments = st.composerAttachments
        if (nextAttachments.length === 0 && fp.attachmentPaths && fp.attachmentPaths.length > 0) {
          for (let i = session.items.length - 1; i >= 0; i--) {
            const it = session.items[i]
            if (it.role === 'user' && it.attachments && it.attachments.length > 0) {
              nextAttachments = [...it.attachments]
              break
            }
          }
        }
        set({
          composerMode: 'image',
          composerPrompt: fp.prompt,
          composerAttachments: nextAttachments,
          imageSize: fp.size || st.imageSize,
          imageQuality: fp.quality || st.imageQuality,
          imageBackground: fp.background || st.imageBackground,
          imageCount: fp.n ?? st.imageCount
        })
        const locale = st.settings?.locale ?? 'zh_CN'
        st.showToast(t(locale, 'promptFilledToast'))
      }
      return
    }

    if (ev.type === 'goal_updated' && ev.goal) {
      const updatedSess: Session = {
        ...session,
        iterationGoal: ev.goal
      }
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? updatedSess : s))
      }))
      void window.aritsia.session.save(updatedSess)
      return
    }

    if (ev.type === 'agent_image_generated' && ev.generatedResult) {
      // Tier 2 ("自动生成") & Tier 3 ("加速模式"): Enqueue generated image into unified timeline
      const gr = ev.generatedResult
      let originPromptItemId: string | undefined
      for (let i = session.items.length - 1; i >= 0; i--) {
        if (session.items[i].role === 'user' && session.items[i].mode === 'text') {
          originPromptItemId = session.items[i].id
          break
        }
      }
      const imageItem: TimelineItem = {
        id: gr.itemId,
        role: 'image_result',
        mode: 'image',
        createdAt: Date.now(),
        model: gr.model,
        content: gr.params.prompt,
        attachments: gr.params.attachments,
        images: gr.images,
        imageParams: gr.params,
        iterationRound: gr.iterationRound,
        originPromptItemId,
        sourcePsdPath: session.primaryPsdPath,
        mergedHistory: gr.autoMergedPsdPath
          ? [
              {
                mode: 'save_as',
                outputPath: gr.autoMergedPsdPath,
                timestamp: Date.now()
              }
            ]
          : undefined
      }

      const { items: nextItems, queue: nextQueue } = enqueueImageResult(
        session.items,
        prevQueue,
        imageItem
      )

      const updatedSess = updateItemsForAgent({ ...session, items: nextItems }, ev.agentId, (items) =>
        items.map((it) =>
          it.id === ev.itemId
            ? { ...it, partialImagePath: undefined, partialImageIndex: undefined }
            : it
        )
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? updatedSess : s)),
        timelineQueues: {
          ...prev.timelineQueues,
          [ev.sessionId]: nextQueue
        }
      }))
      if (gr.autoMergedPsdPath) {
        const locale = st.settings?.locale ?? 'zh_CN'
        st.showToast(t(locale, 'autoMergedPsdToast'))
      }
      void window.aritsia.session.save(updatedSess)
      return
    }

    if (ev.type === 'partial_image' && ev.imagePath) {
      const updatedSession = updateItemsForAgent(session, ev.agentId, (items) =>
        items.map((it) =>
          it.id === ev.itemId
            ? {
                ...it,
                partialImagePath: ev.imagePath,
                partialImageIndex: ev.partialIndex ?? (it.partialImageIndex || 0) + 1
              }
            : it
        )
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? updatedSession : s))
      }))
      return
    }

    if (ev.type === 'inline_image' && ev.imagePath) {
      const inlineImg: GeneratedImageItem = {
        id: ev.imageId || `inline_${Date.now()}`,
        path: ev.imagePath,
        revisedPrompt: ev.revisedPrompt
      }
      const updatedSession = updateItemsForAgent(session, ev.agentId, (items) =>
        items.map((it) =>
          it.id === ev.itemId
            ? {
                ...it,
                partialImagePath: undefined,
                partialImageIndex: undefined,
                images: [...(it.images || []), inlineImg]
              }
            : it
        )
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? updatedSession : s))
      }))
      return
    }

    if (ev.type === 'retry') {
      const updatedSession = updateItemsForAgent(session, ev.agentId, (items) =>
        items.map((it) =>
          it.id === ev.itemId
            ? { ...it, retryAttempt: ev.retryAttempt, retryDelayMs: ev.retryDelayMs, error: ev.error }
            : it
        )
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? updatedSession : s)),
        activeTextTasks: activeTask
          ? {
              ...prev.activeTextTasks,
              [taskKey]: {
                ...activeTask,
                retryAttempt: ev.retryAttempt,
                retryDelayMs: ev.retryDelayMs
              }
            }
          : prev.activeTextTasks
      }))
      return
    }

    if (ev.type === 'done') {
      if (isSubEvent) {
        const finalizedSess: Session = {
          ...session,
          subAgents: (session.subAgents || []).map((sub) =>
            sub.id === ev.agentId
              ? {
                  ...sub,
                  status: sub.status === 'stopped' ? 'stopped' : 'completed',
                  contextUsedTokens: ev.usage?.totalTokens || sub.contextUsedTokens,
                  updatedAt: Date.now(),
                  items: sub.items.map((it) =>
                    it.id === ev.itemId
                      ? {
                          ...it,
                          isStreaming: false,
                          isReasoningActive: false,
                          blocks: it.blocks?.map((b) =>
                            b.type === 'reasoning' ? { ...b, active: false } : b
                          ),
                          usage: ev.usage ?? it.usage
                        }
                      : it
                  )
                }
              : sub
          )
        }
        set((prev) => {
          const nextTasks = { ...prev.activeTextTasks }
          delete nextTasks[taskKey]
          return {
            sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? finalizedSess : s)),
            activeTextTasks: nextTasks
          }
        })
        clearStreamingSaveTimer(ev.sessionId)
        void window.aritsia.session.save(finalizedSess)
        return
      }

      const finalizedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? {
              ...it,
              isStreaming: false,
              isReasoningActive: false,
              partialImagePath: undefined,
              partialImageIndex: undefined,
              blocks: it.blocks?.map((b) =>
                b.type === 'reasoning' ? { ...b, active: false } : b
              ),
              retryAttempt: undefined,
              retryDelayMs: undefined,
              error: undefined,
              usage: ev.usage ?? it.usage
            }
          : it
      )
      // Flush any image results waiting for text output completion!
      const { items: flushedItems, queue: nextQueue } = onTextPhaseTransition(
        finalizedItems,
        prevQueue,
        'idle',
        'text_done'
      )
      const isViewing = st.activeSessionId === ev.sessionId && st.mainView === 'workspace'
      const nextContextUsed = ev.usage?.totalTokens
        ? ev.usage.totalTokens
        : session.contextUsedTokens

      const savedSession: Session = {
        ...session,
        stage: session.kind === 'flow' && session.stage === 'd' ? 'e' : session.stage,
        lastResponseId: ev.responseId ?? session.lastResponseId,
        contextUsedTokens: nextContextUsed,
        unreadDone: isViewing ? false : true,
        hasError: false,
        items: flushedItems
      }

      set((prev) => {
        const nextTasks = { ...prev.activeTextTasks }
        delete nextTasks[ev.sessionId]
        return {
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? savedSession : s)),
          activeTextTasks: nextTasks,
          timelineQueues: {
            ...prev.timelineQueues,
            [ev.sessionId]: nextQueue
          }
        }
      })
      clearStreamingSaveTimer(ev.sessionId)
      void window.aritsia.session.save(savedSession)
      return
    }

    if (ev.type === 'error') {
      const aborted = ev.error === 'ABORTED'
      if (isSubEvent) {
        const finalizedSess: Session = {
          ...session,
          subAgents: (session.subAgents || []).map((sub) =>
            sub.id === ev.agentId
              ? {
                  ...sub,
                  status: aborted ? 'stopped' : 'error',
                  contextUsedTokens: ev.usage?.totalTokens || sub.contextUsedTokens,
                  updatedAt: Date.now(),
                  items: sub.items.map((it) =>
                    it.id === ev.itemId
                      ? {
                          ...it,
                          isStreaming: false,
                          isReasoningActive: false,
                          blocks: it.blocks?.map((b) =>
                            b.type === 'reasoning' ? { ...b, active: false } : b
                          ),
                          usage: ev.usage ?? it.usage,
                          error: aborted ? undefined : ev.error
                        }
                      : it
                  )
                }
              : sub
          )
        }
        set((prev) => {
          const nextTasks = { ...prev.activeTextTasks }
          delete nextTasks[taskKey]
          return {
            sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? finalizedSess : s)),
            activeTextTasks: nextTasks
          }
        })
        clearStreamingSaveTimer(ev.sessionId)
        void window.aritsia.session.save(finalizedSess)
        return
      }

      const finalizedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? {
              ...it,
              isStreaming: false,
              isReasoningActive: false,
              partialImagePath: undefined,
              partialImageIndex: undefined,
              blocks: it.blocks?.map((b) =>
                b.type === 'reasoning' ? { ...b, active: false } : b
              ),
              usage: ev.usage ?? it.usage,
              retryAttempt: undefined,
              retryDelayMs: undefined,
              error: aborted ? undefined : ev.error
            }
          : it
      )
      const { items: flushedItems, queue: nextQueue } = onTextPhaseTransition(
        finalizedItems,
        prevQueue,
        'idle',
        'text_done'
      )
      const savedSession: Session = {
        ...session,
        contextUsedTokens: ev.usage?.totalTokens || session.contextUsedTokens,
        hasError: aborted ? session.hasError : true,
        status: aborted ? session.status : 'error',
        items: flushedItems
      }
      set((prev) => {
        const nextTasks = { ...prev.activeTextTasks }
        delete nextTasks[ev.sessionId]
        return {
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? savedSession : s)),
          activeTextTasks: nextTasks,
          timelineQueues: {
            ...prev.timelineQueues,
            [ev.sessionId]: nextQueue
          }
        }
      })
      clearStreamingSaveTimer(ev.sessionId)
      void window.aritsia.session.save(savedSession)
    }
  },

  handleImageEvent: (ev) => {
    const st = get()
    const session = st.sessions.find((s) => s.id === ev.sessionId)
    const activeTask = st.activeImageTasks[ev.sessionId]
    if (!session || activeTask?.requestId !== ev.requestId || activeTask.itemId !== ev.itemId) return

    if (ev.type === 'partial_image' && ev.imagePath) {
      set((prev) => ({
        activeImageTasks: {
          ...prev.activeImageTasks,
          [ev.sessionId]: {
            ...activeTask,
            partialImagePath: ev.imagePath,
            partialImageIndex: ev.partialIndex ?? (activeTask.partialImageIndex || 0) + 1
          }
        }
      }))
      return
    }

    if (ev.type === 'retry') {
      set((prev) => ({
        activeImageTasks: {
          ...prev.activeImageTasks,
          [ev.sessionId]: {
            ...activeTask,
            retryAttempt: ev.retryAttempt,
            retryDelayMs: ev.retryDelayMs
          }
        }
      }))
      return
    }

    if (ev.type === 'done' && ev.images) {
      const imageItem: TimelineItem = {
        id: ev.itemId,
        role: 'image_result',
        mode: 'image',
        createdAt: Date.now(),
        model: activeTask?.params.model,
        content: activeTask?.params.prompt || '',
        attachments: activeTask?.params.attachments,
        images: ev.images,
        imageParams: activeTask?.params,
        originPromptItemId: activeTask?.originPromptItemId,
        sourcePsdPath: activeTask?.sourcePsdPath || session.primaryPsdPath
      }

      const prevQueue = st.timelineQueues[ev.sessionId] || createInitialQueueState()
      const withoutPlaceholder = session.items.filter((it) => it.id !== ev.itemId)
      const { items: nextItems, queue: nextQueue } = enqueueImageResult(
        withoutPlaceholder,
        prevQueue,
        imageItem
      )

      const isViewing = st.activeSessionId === ev.sessionId && st.mainView === 'workspace'
      const savedSession: Session = {
        ...session,
        stage: session.kind === 'flow' ? 'g' : session.stage,
        unreadDone: isViewing ? false : true,
        hasError: false,
        items: nextItems
      }

      set((prev) => {
        const nextImgTasks = { ...prev.activeImageTasks }
        delete nextImgTasks[ev.sessionId]
        return {
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? savedSession : s)),
          activeImageTasks: nextImgTasks,
          timelineQueues: {
            ...prev.timelineQueues,
            [ev.sessionId]: nextQueue
          }
        }
      })
      void window.aritsia.session.save(savedSession)
      return
    }

    if (ev.type === 'error') {
      const aborted = ev.error === 'ABORTED'
      const errItem: TimelineItem | null = aborted
        ? null
        : {
            id: ev.itemId,
            role: 'image_result',
            mode: 'image',
            createdAt: Date.now(),
            model: activeTask?.params.model,
            content: activeTask?.params.prompt || '',
            imageParams: activeTask?.params,
            originPromptItemId: activeTask?.originPromptItemId,
            sourcePsdPath: activeTask?.sourcePsdPath || session.primaryPsdPath,
            error: ev.error
          }

      const withoutPlaceholder = session.items.filter((it) => it.id !== ev.itemId)
      const savedSession: Session = {
        ...session,
        hasError: aborted ? session.hasError : true,
        status: aborted ? session.status : 'error',
        items: errItem ? [...withoutPlaceholder, errItem] : withoutPlaceholder
      }

      set((prev) => {
        const nextImgTasks = { ...prev.activeImageTasks }
        delete nextImgTasks[ev.sessionId]
        return {
          sessions: prev.sessions.map((s) => (s.id === ev.sessionId ? savedSession : s)),
          activeImageTasks: nextImgTasks
        }
      })
      void window.aritsia.session.save(savedSession)
    }
  },

  markActiveTasksInterrupted: async () => {
    const st = get()
    const affectedSessionIds = new Set<string>()
    for (const task of Object.values(st.activeTextTasks)) {
      affectedSessionIds.add(task.sessionId)
    }
    for (const task of Object.values(st.activeImageTasks)) {
      affectedSessionIds.add(task.sessionId)
    }
    if (affectedSessionIds.size === 0) return

    const now = Date.now()
    const toSave: Session[] = []
    for (const sess of st.sessions) {
      if (!affectedSessionIds.has(sess.id)) continue
      clearStreamingSaveTimer(sess.id)
      const { session: recovered, changed } = recoverInterruptedSession(sess, now)
      if (changed) toSave.push(recovered)
    }
    if (toSave.length > 0) {
      await Promise.all(toSave.map((s) => window.aritsia.session.save(s).catch(() => s)))
    }
  }
})

export const useAppStore = create<AppState>((commit, get) => createAppState((patch) => {
  commit((previous) => {
    const delta = typeof patch === 'function' ? patch(previous) : patch
    if (!previous.initialized && !delta.initialized) return delta
    const next = { ...previous, ...delta }
    const draft = drafts.transition(previous, next, !previous.initialized, 'composerPrompt' in delta)
    return { ...delta, ...draft }
  })
}, get))
