import type { GeneratedImageItem, Session, TextStreamEvent, TimelineItem, ToolCallRecord } from '@shared/types'
import { createInitialQueueState, enqueueImageResult } from '@shared/timelineQueue'
import { t } from '@shared/i18n'
import type { AppState, SetAppState } from './app-state'
import { updateItemsForAgent } from './conversation-items'
import { mergeLiveImages, removeFinishedImages } from './live-images'

// Stream previews into the matching tool row. A final delivery replaces only
// that invocation's provisional files, even when a sibling finishes first.
function withToolImages(item: TimelineItem, ev: TextStreamEvent) {
  const id = ev.imageToolCallId
  if (!id) return item
  const update = (call: ToolCallRecord) => {
    if (call.id !== id || call.name !== 'generate_image') return call
    const paths = ev.generatedResult ? ev.generatedResult.images.map(image => image.path)
      : [...new Set([...(call.previewImages ?? []), ...(ev.images ?? []).map(image => image.path),
          ...(ev.imagePath ? [ev.imagePath] : [])])]
    return { ...call, previewImages: paths }
  }
  return {
    ...item, toolCalls: item.toolCalls?.map(update),
    blocks: item.blocks?.map(block => block.type === 'tool' && block.toolCall.id === id
      ? { ...block, toolCall: update(block.toolCall) } : block)
  }
}

// Process model-produced media and goal updates after the router has matched the request.
export function applyAgentResult(set: SetAppState, st: AppState, session: Session, ev: TextStreamEvent) {
  if (ev.type === 'fill_image_prompt' && ev.filledPrompt) {
    const isSubEvent = Boolean(ev.agentId && ev.agentId !== ev.sessionId)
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
    const prevQueue = st.timelineQueues[ev.sessionId] || createInitialQueueState()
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
      imageOrigin: 'tool',
      mode: 'image',
      createdAt: Date.now(),
      model: gr.model,
      content: gr.params.prompt,
      attachments: gr.params.attachments,
      images: gr.images,
      error: gr.interrupted ? undefined : gr.error,
      interrupted: gr.interrupted,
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
          ? { ...withToolImages(it, ev), retry: undefined, liveImages: removeFinishedImages(it.liveImages, gr.images) }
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

  if (ev.type === 'partial_image' && (ev.imagePath || ev.images?.length)) {
    const updatedSession = updateItemsForAgent(session, ev.agentId, (items) =>
      items.map((it) =>
        it.id === ev.itemId
          ? {
              ...withToolImages(it, ev),
              retry: undefined,
              liveImages: mergeLiveImages(it.liveImages, ev)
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
      receipt: ev.imageReceipt,
      revisedPrompt: ev.revisedPrompt
    }
    const updatedSession = updateItemsForAgent(session, ev.agentId, (items) =>
      items.map((it) =>
        it.id === ev.itemId
          ? {
              ...it,
              retry: undefined,
              liveImages: removeFinishedImages(it.liveImages, [inlineImg]),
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
}
