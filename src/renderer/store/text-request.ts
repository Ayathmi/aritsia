import { createTaskControls } from './task-controls'
import type { TextRequestSlice, GetAppState, SetAppState } from './app-state'
import { requestRelay } from '@shared/model-vendors'
import { t } from '@shared/i18n'
import type { Session, TimelineItem, ControlMode } from '@shared/types'
import { createInitialQueueState } from '@shared/timelineQueue'
import { changeAnswer, lastSentMessage } from '@shared/answer-versions'
import {
  canChangeAnswer, captureOriginalSourceAttachments, findPrimaryPsd, imageDefaults, selectedImageConfig, sessionForSend, summarizeTitle, withMessage
} from './request-context'

export function createTextRequestSlice(set: SetAppState, get: GetAppState): TextRequestSlice {
  return {
    activeTextTasks: {},
    ...createTaskControls(set, get),

    sendTextMessage: async (overrideText, overrideAttachments, options) => {
      const st = get()
      if (!st.settings) return

      const resume = options?.resume
      const prior = resume?.task
      const current = prior ? st.sessions.find(s => s.id === prior.sessionId) : sessionForSend(st, st.settings)
      if (!current) return
      const activeSubId = prior ? prior.agentId === current.id ? null : prior.agentId : st.activeAgentBySession[current.id] || null
      const now = Date.now()
      const userId = `msg_u_${now}_${Math.random().toString(36).slice(2, 6)}`
      let session = current
      let original: TimelineItem | undefined
      if (options?.editItemId) {
        if (prior || !canChangeAnswer(st, current)) return
        const owner = activeSubId ? current.subAgents?.find(s => s.id === activeSubId) : current
        if (!owner) return
        original = lastSentMessage(owner.items)
        if (original?.id !== options.editItemId || original.role !== 'user') return
        const edited = changeAnswer(current, owner, original.id, { edit: userId })
        if (!edited) return
        session = edited
      }
      const promptText = (overrideText ?? st.composerPrompt).trim()
      const attachments = original ? original.attachments ?? [] : overrideAttachments ?? st.composerAttachments
      if (!prior && !promptText && attachments.length === 0) return
      const activeSub = activeSubId
        ? (session.subAgents || []).find((sub) => sub.id === activeSubId) || null
        : null
      if (activeSubId && !activeSub) return
      if (get().activeTextTasks[activeSub?.id ?? session.id] || activeSub?.status === 'running') return

      // Item #8: Instant SubAgents are strictly model-only and cannot receive direct user messages
      if (activeSub && activeSub.mode === 'instant') {
        st.showToast(t(st.settings.locale, 'subAgentInstantLocked'))
        return
      }

      const model = prior?.model ||
        activeSub?.selectedTextModel || session.selectedTextModel || st.settings.defaultTextModel
      const textProviderId = prior?.providerId ||
        activeSub?.selectedTextProviderId ||
        session.selectedTextProviderId ||
        st.settings.defaultTextProviderId
      const { imageModel, imageProviderId, nanoBanana3 } = selectedImageConfig(st.settings, session, prior ? { selectedImageModel: prior.imageModel, selectedImageProviderId: prior.imageProviderId } : activeSub)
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

      const fillPrompt = original ? original.fillPrompt : options?.fillPrompt
      const userItem: TimelineItem = {
        id: userId,
        ...(fillPrompt && { fillPrompt: true }),
        ...(original?.pinned && { pinned: true }),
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
        relayVendor: requestRelay(st.settings, 'text', textProviderId),
        content: '',
        reasoning: '',
        blocks: [],
        isStreaming: true
      }

      const sessionMode = session.controlMode || st.settings.controlMode || 'read_only'
      const effectiveControlMode: ControlMode = fillPrompt ? 'fill_prompt' : sessionMode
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

      if (prior) {
        if (prior.mode !== effectiveControlMode || prior.workspaceId !== session.workspaceId) {
          st.showToast(st.settings.locale === 'zh_CN' ? '请先恢复任务原有权限档位和工作区' : 'Restore the task’s original mode and workspace first')
          return
        }
        const items = activeSub?.items ?? session.items
        const begin = items.findIndex(i => i.id === prior.userItemId)
        if (begin < 0) return
        const end = items.findIndex((i, index) => index > begin && i.role === 'user')
        historyToSend = items.slice(0, end < 0 ? items.length : end)
        // The preserved user message is the authority. Resuming is not a new user instruction.
        updatedSession = activeSub ? {
          ...session, subAgents: session.subAgents?.map(s => s.id === activeSub.id
            ? { ...s, status: 'running', activationCount: s.activationCount + 1, updatedAt: now, items: [...s.items, assistantPlaceholder] } : s)
        } : { ...session, items: [...session.items, assistantPlaceholder], hasError: false }
      } else if (activeSub) {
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
          controlMode: sessionMode,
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
        activeSessionId: prior ? prev.activeSessionId : session.id,
        composerPrompt: prior || original || overrideText !== undefined ? prev.composerPrompt : '',
        composerAttachments: prior || original || overrideAttachments !== undefined ? prev.composerAttachments : [],
        activeTextTasks: {
          ...prev.activeTextTasks,
          [taskKey]: {
            requestId,
            sessionId: session.id,
            itemId: assistantItemId,
            liveTokensPerSecond: 0
          }
        },
        // A child completion does not drain the main conversation's image queue.
        timelineQueues: activeSub ? prev.timelineQueues : {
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

      void Promise.resolve(window.aritsia.openai.sendText({
        taskPlan: options?.taskPlan,
        taskRun: resume,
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
        imageModel,
        primaryPsdPath: updatedSession.primaryPsdPath,
        imageDefaults: prior?.defaults ?? imageDefaults(st, nanoBanana3),
        activeGoal:
          !activeSub && supportsGoalMode && nextGoal && nextGoal.status !== 'ended'
            ? nextGoal
            : null,
        history: historyToSend
      })).catch((error: unknown) => get().handleTextEvent({
        type: 'error', error: error instanceof Error ? error.message : String(error), requestId,
        itemId: assistantItemId, sessionId: session.id, agentId: taskKey
      }))
    }
  }
}
