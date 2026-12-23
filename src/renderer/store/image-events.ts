import type { ImageEventsSlice, GetAppState, SetAppState } from './app-state'
import type { Session, TimelineItem } from '@shared/types'
import { createInitialQueueState, enqueueImageResult } from '@shared/timelineQueue'
import { retryProgress } from './retry-progress'

export function createImageEventsSlice(set: SetAppState, get: GetAppState): ImageEventsSlice {
  return {
    handleImageEvent: (ev) => {
      const st = get()
      const session = st.sessions.find((s) => s.id === ev.sessionId)
      const activeTask = st.activeImageTasks[ev.sessionId]
      if (!session || activeTask?.requestId !== ev.requestId || activeTask.itemId !== ev.itemId) return

      if (ev.type === 'partial_image' && ev.imagePath) {
        if (ev.images?.length) {
          const checkpoint = { ...session, items: session.items.map((it) =>
            it.id === ev.itemId ? { ...it, images: ev.images } : it) }
          set((prev) => ({ sessions: prev.sessions.map((s) => s.id === session.id ? checkpoint : s) }))
          void window.aritsia.session.save(checkpoint)
        }
        set((prev) => ({
          activeImageTasks: {
            ...prev.activeImageTasks,
            [ev.sessionId]: {
              ...activeTask,
              retry: undefined,
              partialImagePath: ev.imagePath,
              partialImageStage: ev.images?.at(-1)?.receipt?.stage,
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
              retry: retryProgress(ev)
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
        const placeholder = session.items.find((it) => it.id === ev.itemId)
        const images = ev.images?.length ? ev.images : placeholder?.images
        const errItem: TimelineItem | null = aborted && !images?.length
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
              attachments: activeTask.params.attachments,
              images,
              interrupted: aborted,
              error: aborted ? undefined : ev.error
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
    }
  }
}
