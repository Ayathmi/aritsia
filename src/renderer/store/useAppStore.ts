import { create } from 'zustand'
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
  Session,
  TextStreamEvent,
  TimelineItem,
  Workspace
} from '@shared/types'
import { t } from '@shared/i18n'
import {
  createInitialQueueState,
  enqueueImageResult,
  onTextPhaseTransition,
  type TimelineQueueState
} from '@shared/timelineQueue'

export type MainViewMode = 'workspace' | 'stats' | 'settings'

export interface ActiveImageTask {
  requestId: string
  sessionId: string
  itemId: string
  params: ImageGenerationParams
  originPromptItemId?: string
  sourcePsdPath?: string
  partialImagePath?: string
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

interface AppState {
  initialized: boolean
  settings: AppSettings | null
  pythonStatus: PythonRuntimeStatus | null
  workspaces: Workspace[]
  sessions: Session[]
  activeWorkspaceId: string | null
  activeSessionId: string | null
  mainView: MainViewMode
  previousMainView: 'workspace' | 'stats'

  // Composer state (per active session UX)
  composerMode: ComposerMode
  composerPrompt: string
  composerAttachments: AttachmentItem[]
  imageSize: ImageGenerationParams['size']
  imageQuality: ImageGenerationParams['quality']
  imageBackground: ImageGenerationParams['background']
  imageCount: number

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
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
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
    patch: { name?: string; folders?: string[]; primaryFolder?: string }
  ) => Promise<Workspace>
  deleteWorkspace: (id: string) => Promise<void>
  selectWorkspace: (workspaceId: string) => void
  openWorkspaceHome: (workspaceId: string) => void

  // Sessions
  createSession: (kind?: 'flow' | 'chat', workspaceId?: string) => Promise<Session | null>
  selectSession: (sessionId: string) => void
  renameSession: (sessionId: string, newTitle: string) => Promise<void>
  deleteSession: (sessionId: string) => Promise<void>
  switchSessionWorkspaceIfUnstarted: (sessionId: string, newWorkspaceId: string) => Promise<void>
  setSessionModels: (
    sessionId: string,
    patch: {
      selectedTextModel?: string
      selectedImageModel?: string
      selectedReasoningEffort?: string
    }
  ) => Promise<void>
  setSessionStatus: (sessionId: string, status: Session['status']) => Promise<void>
  recordMergeOnItem: (
    sessionId: string,
    itemId: string,
    entry: { mode: 'save_as' | 'overwrite' | 'export_png'; outputPath: string }
  ) => Promise<void>

  // Views & Full-Screen Settings
  setMainView: (view: MainViewMode) => void
  openSettingsView: () => void
  closeSettingsView: () => void
  setSettingsModalOpen: (open: boolean) => void
  showToast: (msg: string) => void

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
  }) => void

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
}

let toastTimer: ReturnType<typeof setTimeout> | null = null

function findPrimaryPsd(attachments: AttachmentItem[], existing?: string): string | undefined {
  for (const att of attachments) {
    if (att.kind === 'psd' || att.sourcePath.toLowerCase().endsWith('.psd')) {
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

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  settings: null,
  pythonStatus: null,
  workspaces: [],
  sessions: [],
  activeWorkspaceId: null,
  activeSessionId: null,
  mainView: 'workspace',
  previousMainView: 'workspace',

  composerMode: 'text',
  composerPrompt: '',
  composerAttachments: [],
  imageSize: 'auto',
  imageQuality: 'auto',
  imageBackground: 'auto',
  imageCount: 1,

  timelineQueues: {},
  activeTextTasks: {},
  activeImageTasks: {},

  workspaceModalOpen: false,
  editingWorkspace: null,
  settingsModalOpen: false,
  toastMessage: null,

  bootstrap: async () => {
    const [settings, workspaces, sessions, pythonStatus] = await Promise.all([
      window.aritsia.settings.get(),
      window.aritsia.workspace.list(),
      window.aritsia.session.list(),
      window.aritsia.python.status()
    ])

    const activeWorkspaceId = workspaces[0]?.id ?? null
    const firstSession = activeWorkspaceId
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

  updateSettings: async (patch) => {
    const updated = await window.aritsia.settings.update(patch)
    set({ settings: updated })
    return updated
  },

  setLocale: async (locale) => {
    const updated = await window.aritsia.settings.update({ locale })
    set({ settings: updated })
  },

  migrateStorage: async (newRoot) => {
    const updated = await window.aritsia.settings.migrateStorage(newRoot)
    const [workspaces, sessions] = await Promise.all([
      window.aritsia.workspace.list(),
      window.aritsia.session.list()
    ])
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
    const sessions = await window.aritsia.session.list()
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

  createSession: async (kind = 'chat', workspaceId) => {
    const st = get()
    const targetWsId = workspaceId || st.activeWorkspaceId || st.workspaces[0]?.id
    if (!targetWsId) {
      set({ workspaceModalOpen: true })
      return null
    }
    const sess = await window.aritsia.session.create({ workspaceId: targetWsId, kind: kind || 'chat' })
    set((prev) => ({
      sessions: [sess, ...prev.sessions],
      activeWorkspaceId: targetWsId,
      activeSessionId: sess.id,
      mainView: 'workspace',
      composerMode: 'text',
      composerPrompt: '',
      composerAttachments: []
    }))
    return sess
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
    const saved = await window.aritsia.session.save(updated)
    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === sessionId ? saved : s))
    }))
  },

  deleteSession: async (sessionId) => {
    await window.aritsia.session.delete(sessionId)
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
    const st = get()
    const sess = st.sessions.find((s) => s.id === sessionId)
    if (!sess) return
    const updated: Session = {
      ...sess,
      selectedTextModel: patch.selectedTextModel ?? sess.selectedTextModel,
      selectedImageModel: patch.selectedImageModel ?? sess.selectedImageModel,
      selectedReasoningEffort:
        patch.selectedReasoningEffort !== undefined
          ? patch.selectedReasoningEffort
          : sess.selectedReasoningEffort
    }
    const saved = await window.aritsia.session.save(updated)
    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === sessionId ? saved : s))
    }))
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
        view === 'settings'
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

  setSettingsModalOpen: (open) => {
    if (open) get().openSettingsView()
    else get().closeSettingsView()
  },

  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer)
    set({ toastMessage: msg })
    toastTimer = setTimeout(() => set({ toastMessage: null }), 3200)
  },

  setComposerMode: (mode) => set({ composerMode: mode }),

  setControlMode: async (mode) => {
    const st = get()
    const updatedSettings = await window.aritsia.settings.update({ controlMode: mode })
    const activeSess = st.sessions.find((s) => s.id === st.activeSessionId)
    if (activeSess) {
      const updatedSess: Session = { ...activeSess, controlMode: mode }
      const saved = await window.aritsia.session.save(updatedSess)
      set((prev) => ({
        settings: updatedSettings,
        sessions: prev.sessions.map((s) => (s.id === activeSess.id ? saved : s))
      }))
    } else {
      set({ settings: updatedSettings })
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
      imageCount: patch.n ?? st.imageCount
    })),

  sendTextMessage: async (overrideText, overrideAttachments) => {
    const st = get()
    if (!st.settings) return

    let session = st.sessions.find((s) => s.id === st.activeSessionId)
    if (!session) {
      const created = await st.createSession('chat')
      if (!created) return
      session = created
    }

    const promptText = (overrideText ?? st.composerPrompt).trim()
    const attachments = overrideAttachments ?? st.composerAttachments
    if (!promptText && attachments.length === 0) return

    const model = session.selectedTextModel || st.settings.defaultTextModel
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
      isStreaming: true
    }

    const effectiveControlMode: ControlMode =
      session.controlMode || st.settings.controlMode || 'read_only'
    const nextGoal =
      effectiveControlMode === 'accelerate' &&
      session.iterationGoal &&
      session.iterationGoal.status === 'awaiting_review'
        ? { ...session.iterationGoal, status: 'active' as const, updatedAt: now }
        : session.iterationGoal

    const updatedSession: Session = {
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

    const requestId = `req_txt_${now}_${Math.random().toString(36).slice(2, 6)}`
    const historyToSend = [...session.items, userItem]

    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === session!.id ? updatedSession : s)),
      composerPrompt: overrideText !== undefined ? prev.composerPrompt : '',
      composerAttachments: overrideAttachments !== undefined ? prev.composerAttachments : [],
      activeTextTasks: {
        ...prev.activeTextTasks,
        [session!.id]: {
          requestId,
          sessionId: session!.id,
          itemId: assistantItemId,
          liveTokensPerSecond: 0
        }
      },
      timelineQueues: {
        ...prev.timelineQueues,
        [session!.id]: {
          ...(prev.timelineQueues[session!.id] || createInitialQueueState()),
          phase: 'outputting'
        }
      }
    }))

    await window.aritsia.session.save(updatedSession)

    const resolvedEffort =
      updatedSession.selectedReasoningEffort !== undefined
        ? updatedSession.selectedReasoningEffort
        : st.settings.reasoningEffort

    void window.aritsia.openai.sendText({
      requestId,
      workspaceId: updatedSession.workspaceId,
      sessionId: updatedSession.id,
      itemId: assistantItemId,
      model,
      reasoningEffort: resolvedEffort,
      controlMode: effectiveControlMode,
      imageModel: updatedSession.selectedImageModel || st.settings.defaultImageModel,
      primaryPsdPath: updatedSession.primaryPsdPath,
      imageDefaults: {
        size: st.imageSize,
        quality: st.imageQuality,
        background: st.imageBackground,
        n: st.imageCount
      },
      activeGoal:
        effectiveControlMode === 'accelerate' && nextGoal && nextGoal.status !== 'ended'
          ? nextGoal
          : null,
      history: historyToSend
    })
  },

  sendImageGeneration: async (override) => {
    const st = get()
    if (!st.settings) return

    let session = st.sessions.find((s) => s.id === st.activeSessionId)
    if (!session) {
      const created = await st.createSession('chat')
      if (!created) return
      session = created
    }

    const promptText = (override?.prompt ?? st.composerPrompt).trim()
    const attachments = override?.attachments ?? st.composerAttachments
    if (!promptText) {
      st.showToast(
        st.settings.locale === 'zh_CN' ? '请输入图像生成提示词' : 'Please enter an image prompt'
      )
      return
    }

    const model = session.selectedImageModel || st.settings.defaultImageModel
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
      size: st.imageSize,
      quality: st.imageQuality,
      background: st.imageBackground,
      n: st.imageCount,
      attachments: [...attachments]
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
      )
    }

    set((prev) => ({
      sessions: prev.sessions.map((s) => (s.id === session!.id ? updatedSession : s)),
      composerPrompt: override?.prompt !== undefined ? prev.composerPrompt : '',
      activeImageTasks: {
        ...prev.activeImageTasks,
        [session!.id]: {
          requestId,
          sessionId: session!.id,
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
    const txt = st.activeTextTasks[sessionId]
    const img = st.activeImageTasks[sessionId]
    if (txt) await window.aritsia.openai.abort(txt.requestId)
    if (img) await window.aritsia.openai.abort(img.requestId)
  },

  handleTextEvent: (ev) => {
    const st = get()
    const session = st.sessions.find((s) => s.id === ev.sessionId)
    if (!session) return

    const prevQueue = st.timelineQueues[ev.sessionId] || createInitialQueueState()

    if (ev.type === 'start') {
      const updatedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? { ...it, isStreaming: true, retryAttempt: undefined, retryDelayMs: undefined, error: undefined }
          : it
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        ),
        timelineQueues: {
          ...prev.timelineQueues,
          [ev.sessionId]: { ...prevQueue, phase: 'outputting' }
        }
      }))
      return
    }

    if (ev.type === 'reasoning_start') {
      const updatedItems = session.items.map((it) =>
        it.id === ev.itemId ? { ...it, isReasoningActive: true } : it
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        ),
        timelineQueues: {
          ...prev.timelineQueues,
          [ev.sessionId]: { ...prevQueue, phase: 'reasoning' }
        }
      }))
      return
    }

    if (ev.type === 'reasoning_delta') {
      const updatedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? { ...it, reasoning: (it.reasoning || '') + (ev.delta || ''), isReasoningActive: true }
          : it
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        ),
        activeTextTasks: prev.activeTextTasks[ev.sessionId]
          ? {
              ...prev.activeTextTasks,
              [ev.sessionId]: {
                ...prev.activeTextTasks[ev.sessionId],
                liveTokensPerSecond:
                  ev.tokensPerSecond ?? prev.activeTextTasks[ev.sessionId].liveTokensPerSecond
              }
            }
          : prev.activeTextTasks
      }))
      return
    }

    if (ev.type === 'reasoning_done') {
      // Per spec: if an image finished while text model was in Reasoning, insert right after Reasoning finishes!
      const marked = session.items.map((it) =>
        it.id === ev.itemId ? { ...it, isReasoningActive: false } : it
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

    if (ev.type === 'text_delta') {
      const updatedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? { ...it, content: it.content + (ev.delta || ''), isReasoningActive: false }
          : it
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        ),
        activeTextTasks: prev.activeTextTasks[ev.sessionId]
          ? {
              ...prev.activeTextTasks,
              [ev.sessionId]: {
                ...prev.activeTextTasks[ev.sessionId],
                liveTokensPerSecond:
                  ev.tokensPerSecond ?? prev.activeTextTasks[ev.sessionId].liveTokensPerSecond
              }
            }
          : prev.activeTextTasks
      }))
      return
    }

    if (ev.type === 'tool_start' && ev.toolCall) {
      const updatedItems = session.items.map((it) => {
        if (it.id !== ev.itemId) return it
        const existing = it.toolCalls || []
        const idx = existing.findIndex((tc) => tc.id === ev.toolCall!.id)
        const nextCalls =
          idx >= 0
            ? existing.map((tc, i) => (i === idx ? ev.toolCall! : tc))
            : [...existing, ev.toolCall!]
        return { ...it, toolCalls: nextCalls }
      })
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        )
      }))
      return
    }

    if (ev.type === 'tool_done' && ev.toolCall) {
      const updatedItems = session.items.map((it) => {
        if (it.id !== ev.itemId) return it
        const existing = it.toolCalls || []
        const idx = existing.findIndex((tc) => tc.id === ev.toolCall!.id)
        const nextCalls =
          idx >= 0
            ? existing.map((tc, i) => (i === idx ? ev.toolCall! : tc))
            : [...existing, ev.toolCall!]
        return { ...it, toolCalls: nextCalls }
      })
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        )
      }))
      return
    }

    if (ev.type === 'fill_image_prompt' && ev.filledPrompt) {
      // Tier 1 ("帮我填写"): Switch composer to Image Mode & fill pure prompt WITHOUT sending!
      const fp = ev.filledPrompt
      const isViewingSession = st.activeSessionId === ev.sessionId
      if (isViewingSession) {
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

      const updatedSess: Session = {
        ...session,
        items: nextItems
      }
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

    if (ev.type === 'inline_image' && ev.imagePath) {
      const inlineImg: GeneratedImageItem = {
        id: `inline_${Date.now()}`,
        path: ev.imagePath,
        revisedPrompt: ev.revisedPrompt
      }
      const updatedItems = session.items.map((it) =>
        it.id === ev.itemId ? { ...it, images: [...(it.images || []), inlineImg] } : it
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        )
      }))
      return
    }

    if (ev.type === 'retry') {
      const updatedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? { ...it, retryAttempt: ev.retryAttempt, retryDelayMs: ev.retryDelayMs, error: ev.error }
          : it
      )
      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === ev.sessionId ? { ...s, items: updatedItems } : s
        ),
        activeTextTasks: prev.activeTextTasks[ev.sessionId]
          ? {
              ...prev.activeTextTasks,
              [ev.sessionId]: {
                ...prev.activeTextTasks[ev.sessionId],
                retryAttempt: ev.retryAttempt,
                retryDelayMs: ev.retryDelayMs
              }
            }
          : prev.activeTextTasks
      }))
      return
    }

    if (ev.type === 'done') {
      const finalizedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? {
              ...it,
              isStreaming: false,
              isReasoningActive: false,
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
      void window.aritsia.session.save(savedSession)
      return
    }

    if (ev.type === 'error') {
      const aborted = ev.error === 'ABORTED'
      const finalizedItems = session.items.map((it) =>
        it.id === ev.itemId
          ? {
              ...it,
              isStreaming: false,
              isReasoningActive: false,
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
      void window.aritsia.session.save(savedSession)
    }
  },

  handleImageEvent: (ev) => {
    const st = get()
    const session = st.sessions.find((s) => s.id === ev.sessionId)
    const activeTask = st.activeImageTasks[ev.sessionId]
    if (!session) return

    if (ev.type === 'partial_image' && ev.imagePath && activeTask) {
      set((prev) => ({
        activeImageTasks: {
          ...prev.activeImageTasks,
          [ev.sessionId]: { ...activeTask, partialImagePath: ev.imagePath }
        }
      }))
      return
    }

    if (ev.type === 'retry' && activeTask) {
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
      const { items: nextItems, queue: nextQueue } = enqueueImageResult(
        session.items,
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

      const savedSession: Session = {
        ...session,
        hasError: aborted ? session.hasError : true,
        status: aborted ? session.status : 'error',
        items: errItem ? [...session.items, errItem] : session.items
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
  }
}))
