import { saveTaskPlan } from '../task-control'
import { taskFor } from '../task-run'
import type { AritsiaBridge } from '@shared/bridge-types'
import type { ImageGenEvent, TextStreamEvent } from '@shared/types'
import { invokeNative } from '../native-protocol'
import { noticeText, type NotifyTask, type TurnNotices } from '../task-notices'

type TaskApi = Pick<AritsiaBridge['openai'], 'abort' | 'pauseTask' | 'saveTaskPlan' | 'onTextEvent' | 'onImageEvent'>

export function createTasks(notificationsEnabled: () => boolean) {
  const activeAbortControllers = new Map<string, AbortController>()
  const subAgentControllers = new Map<string, AbortController>()
  const textListeners = new Set<(ev: TextStreamEvent) => void>()
  const imageListeners = new Set<(ev: ImageGenEvent) => void>()
  const observers = new Map<string, TurnNotices>()
  const followParent = (requestId: string, parentRequestId: string) => {
    const owner = observers.get(parentRequestId)
    if (owner) observers.set(requestId, owner)
    return () => observers.delete(requestId)
  }

  const running = new Map<string, {
    title: string; detail: string; sessionId: string; agentId?: string; notices?: TurnNotices
  }>()
  let serviceUpdate = Promise.resolve()
  const syncForegroundService = () => {
    // Native bridge invocations run in independent coroutines. A late update
    // must never restart the foreground service after the last request ends.
    serviceUpdate = serviceUpdate.then(async () => {
      const last = Array.from(running.values()).at(-1)
      await invokeNative('service.setRunningTasks', {
        count: running.size,
        title: last?.title || 'Aritsia',
        detail: notificationsEnabled() ? last?.detail : '',
        sessionId: last?.sessionId, agentId: last?.agentId
      })
    }).catch(() => {})
  }

  const emitText = (ev: TextStreamEvent) => {
    observers.get(ev.requestId)?.observe(ev)
    for (const cb of Array.from(textListeners)) {
      try {
        cb(ev)
      } catch (e) {
        console.error('[AndroidBridge] text listener error:', e)
      }
    }
  }

  const emitImage = (ev: ImageGenEvent) => {
    for (const cb of Array.from(imageListeners)) {
      try {
        cb(ev)
      } catch (e) {
        console.error('[AndroidBridge] image listener error:', e)
      }
    }
  }

  const notifyAndroid: NotifyTask = (notice) => {
    if (!notificationsEnabled()) return
    const active = Array.from(running.values()).find((r) => r.notices &&
      r.sessionId === notice.sessionId && (r.agentId || null) === notice.agentId)
    if (notice.kind === 'progress' && active) {
      active.detail = notice.body
      syncForegroundService()
      return
    }
    void invokeNative('notify.show', { ...notice, agentId: notice.agentId || '' }).catch(() => {})
  }

  const start = (requestId: string, title: string, model: string, sessionId: string,
    subAgentId?: string, notices?: TurnNotices) => {
    const controller = new AbortController()
    activeAbortControllers.set(requestId, controller)
    if (subAgentId) subAgentControllers.set(subAgentId, controller)
    running.set(requestId, { title, detail: noticeText(model), sessionId, agentId: subAgentId, notices })
    if (notices) observers.set(requestId, notices)
    syncForegroundService()
    const finish = () => {
      if (activeAbortControllers.get(requestId) === controller) activeAbortControllers.delete(requestId)
      if (subAgentId && subAgentControllers.get(subAgentId) === controller) subAgentControllers.delete(subAgentId)
      running.delete(requestId)
      observers.delete(requestId)
      syncForegroundService()
    }
    return { signal: controller.signal, finish }
  }

  const api: TaskApi = {
    pauseTask: async requestId => {
      const ctrl = activeAbortControllers.get(requestId)
      return !!ctrl && !!taskFor(ctrl.signal)?.pause()
    },
    saveTaskPlan: async (requestId, taskId, plan) =>
      saveTaskPlan(activeAbortControllers.get(requestId)?.signal, taskId, plan),
    abort: async (requestId: string) => {
      const ctrl = activeAbortControllers.get(requestId)
      if (ctrl) {
        ctrl.abort()
        activeAbortControllers.delete(requestId)
      }
      await invokeNative('http.abort', { requestId }).catch(() => {})
      return true
    },

    onTextEvent: (cb) => {
      textListeners.add(cb)
      return () => textListeners.delete(cb)
    },

    onImageEvent: (cb) => {
      imageListeners.add(cb)
      return () => imageListeners.delete(cb)
    }
  }

  return { api, start, emitText, emitImage, notifyAndroid, subAgentControllers, followParent }
}

export type Tasks = ReturnType<typeof createTasks>
