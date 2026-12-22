import type { AritsiaBridge } from '@shared/bridge-types'
import type { ImageGenEvent, TextStreamEvent } from '@shared/types'
import { invokeNative } from '../native-protocol'

type TaskApi = Pick<AritsiaBridge['openai'], 'abort' | 'onTextEvent' | 'onImageEvent'>

export function createTasks(notificationsEnabled: () => boolean) {
  const activeAbortControllers = new Map<string, AbortController>()
  const subAgentControllers = new Map<string, AbortController>()
  const textListeners = new Set<(ev: TextStreamEvent) => void>()
  const imageListeners = new Set<(ev: ImageGenEvent) => void>()

  let runningTaskCount = 0
  const syncForegroundService = (title?: string, detail?: string) => {
    void invokeNative('service.setRunningTasks', {
      count: runningTaskCount,
      title: title || 'Aritsia',
      detail: detail || ''
    }).catch(() => {})
  }

  const emitText = (ev: TextStreamEvent) => {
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

  const notifyAndroid = (
    title: string,
    body: string,
    onlyWhenBackground: boolean,
    sessionId?: string,
    agentId?: string | null
  ) => {
    if (!notificationsEnabled()) return
    void invokeNative('notify.show', {
      title,
      body,
      onlyWhenBackground,
      sessionId: sessionId || '',
      agentId: agentId || ''
    }).catch(() => {})
  }

  const start = (requestId: string, title: string, model: string, subAgentId?: string) => {
    const controller = new AbortController()
    activeAbortControllers.set(requestId, controller)
    if (subAgentId) subAgentControllers.set(subAgentId, controller)
    runningTaskCount++
    syncForegroundService(title, model)
    const finish = () => {
      if (activeAbortControllers.get(requestId) === controller) activeAbortControllers.delete(requestId)
      if (subAgentId && subAgentControllers.get(subAgentId) === controller) subAgentControllers.delete(subAgentId)
      runningTaskCount--
      syncForegroundService()
    }
    return { signal: controller.signal, finish }
  }

  const api: TaskApi = {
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

  return { api, start, emitText, emitImage, notifyAndroid, subAgentControllers }
}

export type Tasks = ReturnType<typeof createTasks>
