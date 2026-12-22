import type { TextRequestSlice, GetAppState, SetAppState } from './app-state'
import { t } from '@shared/i18n'
import type { Session, TimelineItem, ControlMode } from '@shared/types'
import { createInitialQueueState } from '@shared/timelineQueue'
import {
  captureOriginalSourceAttachments, findPrimaryPsd, sessionForSend, summarizeTitle, withMessage
} from './request-context'

export function createTextRequestSlice(set: SetAppState, get: GetAppState): TextRequestSlice {
  return {
    activeTextTasks: {},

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
    }
  }
}
