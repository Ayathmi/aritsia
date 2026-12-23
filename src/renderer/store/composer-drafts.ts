import type { AppSettings, AttachmentItem, ComposerMode, ImageGenerationParams, Session, Workspace } from '@shared/types'

export type ModelChoice = Partial<Pick<Session,
  'selectedTextProviderId' | 'selectedImageProviderId' | 'selectedTextModel' | 'selectedImageModel' | 'selectedReasoningEffort'
>>

export interface ComposerDraft {
  composerMode: ComposerMode
  composerPrompt: string
  composerAttachments: AttachmentItem[]
  imageSize: ImageGenerationParams['size']
  imageQuality: ImageGenerationParams['quality']
  imageBackground: ImageGenerationParams['background']
  geminiLayerMode?: ImageGenerationParams['geminiLayerMode']
  imageCount: number
  imageNegativePrompt: string
  imageSeed?: number
  advancedImageOptions: boolean
  draftControlMode?: Session['controlMode']
  draftModels: ModelChoice
}

export function emptyComposer(): ComposerDraft {
  return {
    composerMode: 'text', composerPrompt: '', composerAttachments: [],
    imageSize: 'auto', imageQuality: 'auto', imageBackground: 'auto', geminiLayerMode: undefined,
    imageCount: 1, imageNegativePrompt: '', imageSeed: undefined, advancedImageOptions: false,
    draftControlMode: undefined, draftModels: {}
  }
}

interface DraftContext extends ComposerDraft {
  activeWorkspaceId: string | null
  activeSessionId: string | null
  activeAgentBySession: Record<string, string | null>
}

const fields = Object.keys(emptyComposer()) as (keyof ComposerDraft)[]

function draftKey(state: DraftContext) {
  const id = state.activeSessionId
  if (!id) return 'new'
  return id + '/' + (state.activeAgentBySession[id] || '')
}

// Keep binary selections and attachment objects in memory. Only save text and controls to the app's own origin.
export class ComposerDrafts {
  private attachments = new Map<string, AttachmentItem[]>()
  private prefix = ''

  open(storageRoot: string, migrate = false) {
    const prefix = 'aritsia.composer.v1.' + encodeURIComponent(storageRoot) + '.'
    if (prefix === this.prefix) return
    if (migrate && this.prefix) {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(this.prefix)) continue
        localStorage.setItem(prefix + key.slice(this.prefix.length), localStorage.getItem(key)!)
        localStorage.removeItem(key)
      }
    } else {
      this.attachments.clear()
    }
    this.prefix = prefix
  }

  private read(key: string): ComposerDraft {
    const raw = localStorage.getItem(this.prefix + key)
    return {
      ...emptyComposer(),
      ...(raw && JSON.parse(raw)),
      composerAttachments: this.attachments.get(key) ?? []
    }
  }

  private write(key: string, state: ComposerDraft) {
    const values = Object.fromEntries(fields.filter((field) => field !== 'composerAttachments')
      .map((field) => [field, state[field]]))
    if (values.draftControlMode === 'unrestricted') delete values.draftControlMode
    localStorage.setItem(this.prefix + key, JSON.stringify(values))
    if (state.composerAttachments.length) this.attachments.set(key, state.composerAttachments)
    else this.attachments.delete(key)
  }

  forget(sessionId: string) {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(this.prefix + sessionId + '/')) {
        localStorage.removeItem(key)
        this.attachments.delete(key.slice(this.prefix.length))
      }
    }
  }

  draftWorkspace(workspaces: Workspace[]) {
    const id = localStorage.getItem(this.prefix + 'workspace')
    return workspaces.find((ws) => ws.id === id)
  }

  restoreWorkspace(workspaces: Workspace[]) {
    if (localStorage.getItem(this.prefix + 'editing') === 'new') return this.draftWorkspace(workspaces)
  }

  transition(previous: DraftContext, next: DraftContext, firstLoad: boolean, sending: boolean) {
    const from = draftKey(previous)
    const to = draftKey(next)
    if (sending && from === 'new' && to !== 'new') {
      this.write(from, { ...next, composerPrompt: '', composerAttachments: [], imageNegativePrompt: '', draftControlMode: undefined })
      this.write(to, { ...next, draftModels: {}, draftControlMode: undefined })
      localStorage.removeItem(this.prefix + 'editing')
      localStorage.removeItem(this.prefix + 'workspace')
      return { draftModels: {}, draftControlMode: undefined }
    }
    if (firstLoad || from !== to || previous.activeWorkspaceId !== next.activeWorkspaceId) {
      if (to !== 'new') {
        localStorage.removeItem(this.prefix + 'editing')
        return this.read(to)
      }
      const draft = this.read(to)
      const lastWorkspace = localStorage.getItem(this.prefix + 'workspace')
      if (lastWorkspace && lastWorkspace !== next.activeWorkspaceId) {
        draft.composerAttachments = []
        draft.draftControlMode = undefined
        this.write(to, draft)
      }
      if (next.activeWorkspaceId) {
        localStorage.setItem(this.prefix + 'workspace', next.activeWorkspaceId)
        localStorage.setItem(this.prefix + 'editing', 'new')
      }
      return draft
    }
    if (fields.some((field) => next[field] !== previous[field])) this.write(to, next)
    return {}
  }
}

export function startChat(workspace: Workspace, settings: AppSettings, models: ModelChoice, mode?: Session['controlMode']): Session {
  const now = Date.now()
  const id = 'chat_' + crypto.randomUUID()
  return {
    id, folderName: id, workspaceId: workspace.id, kind: 'chat', title: '',
    started: false, status: 'active', stage: 'b', unreadDone: false, hasError: false,
    selectedTextProviderId: models.selectedTextProviderId || settings.defaultTextProviderId,
    selectedTextModel: models.selectedTextModel ?? settings.defaultTextModel,
    selectedImageProviderId: models.selectedImageProviderId || settings.defaultImageProviderId,
    selectedImageModel: models.selectedImageModel ?? settings.defaultImageModel,
    selectedReasoningEffort: models.selectedReasoningEffort ?? settings.reasoningEffort,
    controlMode: mode ?? workspace.defaultControlMode ?? settings.controlMode,
    subAgents: [], traceEvents: [], contextUsedTokens: 0, createdAt: now, updatedAt: now, items: []
  }
}
