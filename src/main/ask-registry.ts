import type { AskQuestionState } from '@shared/types'

interface PendingAskEntry {
  ask: AskQuestionState
  resolve: (result: { answer: string; skipped: boolean }) => void
  reject: (err: Error) => void
}

const pendingAsks = new Map<string, PendingAskEntry>()

/**
 * Suspends a model's `ask_user` tool call until the user manually submits an answer
 * (selecting one of N options or typing the +1 custom answer) or clicks Skip.
 */
export function waitForUserAsk(
  ask: AskQuestionState,
  signal?: AbortSignal
): Promise<{ answer: string; skipped: boolean }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }

    const onAbort = () => {
      pendingAsks.delete(ask.askId)
      reject(new DOMException('Aborted', 'AbortError'))
    }

    signal?.addEventListener('abort', onAbort, { once: true })

    pendingAsks.set(ask.askId, {
      ask,
      resolve: (res) => {
        signal?.removeEventListener('abort', onAbort)
        resolve(res)
      },
      reject: (err) => {
        signal?.removeEventListener('abort', onAbort)
        reject(err)
      }
    })
  })
}

export function resolveUserAsk(askId: string, answer: string, skipped: boolean): boolean {
  const entry = pendingAsks.get(askId)
  if (!entry) return false
  pendingAsks.delete(askId)
  entry.resolve({ answer, skipped })
  return true
}

export function cancelPendingAsksForPrefix(prefix: string): void {
  for (const [id, entry] of Array.from(pendingAsks.entries())) {
    if (id.startsWith(prefix)) {
      pendingAsks.delete(id)
      entry.reject(new DOMException('Aborted', 'AbortError'))
    }
  }
}
