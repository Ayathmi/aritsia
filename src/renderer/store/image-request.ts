import type { ImageRequestSlice, GetAppState, SetAppState } from './app-state'
import { requestRelay } from '@shared/model-vendors'
import type { Session, TimelineItem, ImageGenerationParams, AttachmentItem } from '@shared/types'
import {
  captureOriginalSourceAttachments, findPrimaryPsd, imageDefaults, selectedImageConfig, sessionForSend, summarizeTitle, withMessage
} from './request-context'

export function createImageRequestSlice(set: SetAppState, get: GetAppState): ImageRequestSlice {
  return {
    activeImageTasks: {},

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

      const agent = session.subAgents?.find((sub) => sub.id === st.activeAgentBySession[session.id])
      const { imageModel: model, imageProviderId, nanoBanana3 } = selectedImageConfig(st.settings, session, agent)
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
        ...(!nanoBanana3 && { seed: st.imageSeed }),
        ...imageDefaults(st, nanoBanana3, override),
        attachments: [...attachments]
      }

      const imagePlaceholder: TimelineItem = {
        id: itemId,
        role: 'image_result',
        mode: 'image',
        createdAt: now,
        model,
        relayVendor: requestRelay(st.settings, 'image', imageProviderId),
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
          geminiLayerMode: item.imageParams.geminiLayerMode,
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
    }
  }
}
