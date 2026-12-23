import type { ImageGenEvent, RetryProgress, TextStreamEvent } from '@shared/types'

/** Retry state is transient and never replaces a message's terminal error. */
export function retryProgress(event: TextStreamEvent | ImageGenEvent): RetryProgress | undefined {
  if (event.type === 'retry' && event.retryAttempt && event.retryLimit && event.error) {
    return { attempt: event.retryAttempt, limit: event.retryLimit, reason: event.error }
  }
}
