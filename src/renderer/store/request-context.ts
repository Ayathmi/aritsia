import type { AppSettings, AttachmentItem, GeminiLayerMode, ImageGenerationDefaults, Session } from '@shared/types'
import { supportsGeminiLayers } from '../../core/pure-engine'
import type { AppState } from './app-state'
import { startChat, type ModelChoice } from './composer-drafts'

export function canChangeAnswer(state: Pick<AppState, 'activeTextTasks' | 'activeImageTasks' | 'compactingSessions'>, session: Session) {
  return !state.activeImageTasks[session.id] && !state.compactingSessions[session.id] &&
    !Object.values(state.activeTextTasks).some(task => task.sessionId === session.id) &&
    !session.subAgents?.some(agent => agent.status === 'running')
}

export function selectedImageConfig(settings: AppSettings, selection: ModelChoice, agent?: ModelChoice | null) {
  const imageModel = agent?.selectedImageModel || selection.selectedImageModel || settings.defaultImageModel
  const imageProviderId = agent?.selectedImageProviderId || selection.selectedImageProviderId || settings.defaultImageProviderId
  return { imageModel, imageProviderId, nanoBanana3: supportsGeminiLayers(settings, imageModel, imageProviderId) }
}

export function imageDefaults(
  state: AppState, nanoBanana3: boolean, override?: { geminiLayerMode?: GeminiLayerMode }
): ImageGenerationDefaults {
  const mode = override && 'geminiLayerMode' in override ? override.geminiLayerMode : state.geminiLayerMode
  return {
    size: state.imageSize,
    quality: state.imageQuality,
    background: state.imageBackground,
    n: state.imageCount,
    ...(mode && nanoBanana3 && { geminiLayerMode: mode })
  }
}

export function findPrimaryPsd(attachments: AttachmentItem[], existing?: string): string | undefined {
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

export function summarizeTitle(prompt: string, attachments: AttachmentItem[], _kind?: 'flow' | 'chat'): string {
  const cleaned = prompt.trim().replace(/\s+/g, ' ')
  if (cleaned) return cleaned.slice(0, 32)
  if (attachments.length > 0) return attachments[0].name.slice(0, 32)
  return 'Session'
}

export function isImageReference(attachment: AttachmentItem): boolean {
  return attachment.kind !== 'markdown' && attachment.kind !== 'office'
}

export function captureOriginalSourceAttachments(
  existing: AttachmentItem[] | undefined,
  incoming: AttachmentItem[]
): AttachmentItem[] | undefined {
  const originals = existing?.filter(isImageReference)
  if (originals?.length) return originals
  const images = incoming.filter(isImageReference)
  if (!images.length) return originals
  return images.map((att) => ({
    ...att,
    selection: undefined,
    selectionMaskDataUrl: undefined,
    selectionDraftOptions: undefined
  }))
}

export function sessionForSend(state: AppState, settings: AppSettings) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId)
  if (session) return session
  const workspace = state.workspaces.find((ws) => ws.id === state.activeWorkspaceId)
  if (workspace) return startChat(workspace, settings, state.draftModels, state.draftControlMode)
  state.openWorkspaceModal()
}

export function withMessage(sessions: Session[], session: Session) {
  return sessions.some((item) => item.id === session.id)
    ? sessions.map((item) => item.id === session.id ? session : item)
    : [session, ...sessions]
}
