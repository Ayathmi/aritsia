/**
 * Exact Auto-Retry Policy per Aritsia specification:
 * On request failure, automatically retry 5 times at intervals:
 *   1st retry: immediately (0 ms)
 *   2nd retry: after 1 second (1000 ms)
 *   3rd retry: after 5 seconds (5000 ms)
 *   4th retry: after 10 seconds (10000 ms)
 *   5th retry: after 30 seconds (30000 ms)
 * Once any attempt succeeds, the retry counter is cleared.
 */

export const AUTO_RETRY_DELAYS_MS = [0, 1000, 5000, 10000, 30000] as const

export interface RetryOptions {
  signal?: AbortSignal
  delaysMs?: readonly number[]
  onRetry?: (attempt: number, delayMs: number, error: Error) => void
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: string; code?: string }
  return e.name === 'AbortError' || e.code === 'ABORT_ERR'
}

export async function withAutoRetry<T>(
  task: (attemptIndex: number) => Promise<T>,
  options: RetryOptions = {}
): Promise<{ result: T; retriesUsed: number }> {
  const delays = options.delaysMs ?? AUTO_RETRY_DELAYS_MS
  let retryCount = 0

  while (true) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    try {
      const result = await task(retryCount)
      const retriesUsed = retryCount
      retryCount = 0 // Reset count upon success
      return { result, retriesUsed }
    } catch (err) {
      if (isAbortError(err) || options.signal?.aborted) {
        throw err
      }
      const errorObj = err instanceof Error ? err : new Error(String(err))
      if (retryCount >= delays.length) {
        throw errorObj
      }
      const delayMs = delays[retryCount]
      retryCount += 1
      options.onRetry?.(retryCount, delayMs, errorObj)
      await sleep(delayMs, options.signal)
    }
  }
}
