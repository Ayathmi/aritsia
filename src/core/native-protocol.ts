/**
 * Async JSON-RPC & Event Bus between Android WebView JS and Kotlin @JavascriptInterface (AritsiaNative).
 * Every call runs asynchronously on Kotlin Dispatchers.IO so the UI thread is never blocked.
 */

export interface AndroidNativeInterface {
  invoke(callId: string, method: string, paramsJson: string): void
}

export interface NativeEnvInfo {
  storageRoot: string
  cacheDir: string
  psdLayerCacheDir: string
  generatedDir: string
  apiLevel: number
  deviceModel: string
}

export interface NativeHttpResponse {
  status: number
  ok: boolean
  text: string
  error?: string
}

export interface NativeSsePayload {
  requestId: string
  event?: string
  data: string
}

type PendingEntry = {
  resolve: (val: unknown) => void
  reject: (err: Error) => void
}

const pendingCalls = new Map<string, PendingEntry>()
const eventListeners = new Map<string, Set<(payload: unknown) => void>>()
let seq = 0

declare global {
  interface Window {
    AritsiaNative?: AndroidNativeInterface
    __aritsiaNativeResolve?: (callId: string, ok: boolean, payloadJson: string) => void
    __aritsiaNativeEvent?: (channel: string, payloadJson: string) => void
  }
}

export function ensureNativeCallbacksRegistered(): void {
  if (typeof window === 'undefined') return

  window.__aritsiaNativeResolve = (callId: string, ok: boolean, payloadJson: string) => {
    const entry = pendingCalls.get(callId)
    if (!entry) return
    pendingCalls.delete(callId)
    let parsed: unknown = null
    try {
      parsed = payloadJson ? JSON.parse(payloadJson) : null
    } catch {
      parsed = payloadJson
    }
    if (ok) {
      entry.resolve(parsed)
    } else {
      const msg =
        typeof parsed === 'string'
          ? parsed
          : (parsed as { error?: string } | null)?.error || 'Native call failed'
      entry.reject(new Error(msg))
    }
  }

  window.__aritsiaNativeEvent = (channel: string, payloadJson: string) => {
    const set = eventListeners.get(channel)
    if (!set || set.size === 0) return
    let parsed: unknown = null
    try {
      parsed = payloadJson ? JSON.parse(payloadJson) : null
    } catch {
      parsed = payloadJson
    }
    for (const cb of Array.from(set)) {
      try {
        cb(parsed)
      } catch (err) {
        console.error(`[AritsiaNative] listener error on ${channel}:`, err)
      }
    }
  }
}

export function invokeNative<T = unknown>(
  method: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  ensureNativeCallbacksRegistered()
  const nativeHost = window.AritsiaNative
  if (!nativeHost) {
    return Promise.reject(new Error(`Android native bridge unavailable for ${method}`))
  }
  const callId = `nc_${++seq}_${Date.now()}`
  return new Promise<T>((resolve, reject) => {
    pendingCalls.set(callId, {
      resolve: (v) => resolve(v as T),
      reject
    })
    try {
      nativeHost.invoke(callId, method, JSON.stringify(params))
    } catch (err) {
      pendingCalls.delete(callId)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

export function onNativeEvent<T = unknown>(
  channel: string,
  cb: (payload: T) => void
): () => void {
  ensureNativeCallbacksRegistered()
  let set = eventListeners.get(channel)
  if (!set) {
    set = new Set()
    eventListeners.set(channel, set)
  }
  const wrapped = cb as (payload: unknown) => void
  set.add(wrapped)
  return () => {
    set?.delete(wrapped)
  }
}

/** Each Android model operation may have multiple independently cancellable transfers. */
export async function nativeTransfer<T>(signal: AbortSignal, run: (requestId: string) => Promise<T>) {
  signal.throwIfAborted()
  const requestId = crypto.randomUUID()
  const abort = () => { void invokeNative('http.abort', { requestId }).catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await run(requestId)
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
