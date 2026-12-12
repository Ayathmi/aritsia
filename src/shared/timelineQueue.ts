import type { TimelineItem } from './types'

/**
 * Concurrency ordering rule from requests.md:
 * - Text conversation and image generation results share the same timeline.
 * - If image generation finishes while the text model is outputting text, wait until
 *   the text output finishes before appending the image result.
 * - If the text model is currently in Reasoning/Thinking state, the generated image
 *   may be inserted immediately after that Reasoning step ends.
 */

export type TextStreamPhase = 'idle' | 'reasoning' | 'outputting'

export interface TimelineQueueState {
  phase: TextStreamPhase
  pendingImages: TimelineItem[]
}

export function createInitialQueueState(): TimelineQueueState {
  return {
    phase: 'idle',
    pendingImages: []
  }
}

/** Keep the uncompressed tail, including messages that arrived during summarization. */
export function insertCompactionCheckpoint(items: TimelineItem[], checkpoint: TimelineItem): TimelineItem[] {
  const before = checkpoint.compactionSummary!.beforeItemId
  const index = items.findIndex((item) => item.id === before)
  if (index < 0) return items // The target was removed while the request was in flight.
  return [...items.slice(0, index), checkpoint, ...items.slice(index)]
}

export function enqueueImageResult(
  items: TimelineItem[],
  queue: TimelineQueueState,
  imageItem: TimelineItem
): { items: TimelineItem[]; queue: TimelineQueueState; insertedImmediately: boolean } {
  if (queue.phase === 'idle') {
    return {
      items: [...items, imageItem],
      queue,
      insertedImmediately: true
    }
  }
  return {
    items,
    queue: {
      ...queue,
      pendingImages: [...queue.pendingImages, imageItem]
    },
    insertedImmediately: false
  }
}

export function onTextPhaseTransition(
  items: TimelineItem[],
  queue: TimelineQueueState,
  nextPhase: TextStreamPhase,
  trigger: 'reasoning_done' | 'text_done' | 'phase_change'
): { items: TimelineItem[]; queue: TimelineQueueState; flushedCount: number } {
  const shouldFlush =
    queue.pendingImages.length > 0 &&
    (trigger === 'reasoning_done' || trigger === 'text_done' || nextPhase === 'idle')

  if (!shouldFlush) {
    return {
      items,
      queue: { ...queue, phase: nextPhase },
      flushedCount: 0
    }
  }

  const flushed = queue.pendingImages
  return {
    items: [...items, ...flushed],
    queue: {
      phase: nextPhase,
      pendingImages: []
    },
    flushedCount: flushed.length
  }
}
