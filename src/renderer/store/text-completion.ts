import type { Session, TextStreamEvent, TimelineItem } from '@shared/types'
import { onTextPhaseTransition, type TimelineQueueState } from '@shared/timelineQueue'

function closeBlocks(item: TimelineItem, event: TextStreamEvent): TimelineItem {
  return {
    ...item,
    isStreaming: false,
    retry: undefined,
    isReasoningActive: false,
    blocks: item.blocks?.map((block) => block.type === 'reasoning' ? { ...block, active: false } : block),
    usage: event.usage ?? item.usage
  }
}

export function finishSubAgent(session: Session, ev: TextStreamEvent): Session {
  const failed = ev.type === 'error'
  const aborted = ev.error === 'ABORTED'
  return {
    ...session,
    subAgents: (session.subAgents || []).map((sub) => {
      if (sub.id !== ev.agentId) return sub
      return {
        ...sub,
        status: failed
          ? aborted ? 'stopped' : 'error'
          : sub.status === 'stopped' ? 'stopped' : 'completed',
        contextUsedTokens: ev.usage?.contextTokens || ev.usage?.totalTokens || sub.contextUsedTokens,
        updatedAt: Date.now(),
        items: sub.items.map((item) => {
          if (item.id !== ev.itemId) return item
          const closed = closeBlocks(item, ev)
          return failed ? { ...closed, error: aborted ? undefined : ev.error } : closed
        })
      }
    })
  }
}

// Only the root request may drain the shared timeline and change the session's status.
export function finishRootText(session: Session, ev: TextStreamEvent, queue: TimelineQueueState, isViewing: boolean) {
  const failed = ev.type === 'error'
  const aborted = ev.error === 'ABORTED'
  const finalized = session.items.map((item) => item.id !== ev.itemId ? item : {
    ...closeBlocks(item, ev),
    partialImagePath: undefined,
    partialImageIndex: undefined,
    error: failed && !aborted ? ev.error : undefined
  })
  const flushed = onTextPhaseTransition(finalized, queue, 'idle', 'text_done')
  const updated: Session = {
    ...session,
    contextUsedTokens: ev.usage?.contextTokens || ev.usage?.totalTokens || session.contextUsedTokens,
    items: flushed.items,
    ...(failed ? {
      hasError: aborted ? session.hasError : true,
      status: aborted ? session.status : 'error'
    } : {
      stage: session.kind === 'flow' && session.stage === 'd' ? 'e' : session.stage,
      lastResponseId: ev.responseId ?? session.lastResponseId,
      unreadDone: !isViewing,
      hasError: false
    })
  }
  return { session: updated, queue: flushed.queue }
}
