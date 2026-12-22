import type { AssistantContentBlock, TextStreamEvent, TimelineItem } from '@shared/types'

/**
 * Helper to update chronologically interleaved assistant blocks (Item #1: multiple reasoning
 * blocks interleaved with text output, tool calls, and interactive ask cards).
 */
export function mutateAssistantItem(item: TimelineItem, ev: TextStreamEvent): TimelineItem {
  const blocks: AssistantContentBlock[] = item.blocks ? [...item.blocks] : []
  const closeActiveReasoning = () => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]
      if (b.type === 'reasoning' && b.active) {
        blocks[i] = { ...b, active: false }
      }
    }
  }

  if (ev.type === 'start') {
    return {
      ...item,
      isStreaming: true,
      retryAttempt: undefined,
      retryDelayMs: undefined,
      error: undefined
    }
  }

  if (ev.type === 'reasoning_start') {
    const last = blocks[blocks.length - 1]
    if (!last || last.type !== 'reasoning' || !last.active) {
      blocks.push({
        id: `blk_r_${Date.now()}_${blocks.length}`,
        type: 'reasoning',
        text: '',
        active: true
      })
    }
    return { ...item, isReasoningActive: true, blocks }
  }

  if (ev.type === 'reasoning_delta') {
    const delta = ev.delta || ''
    const last = blocks[blocks.length - 1]
    if (last && last.type === 'reasoning' && last.active) {
      blocks[blocks.length - 1] = { ...last, text: last.text + delta }
    } else {
      blocks.push({
        id: `blk_r_${Date.now()}_${blocks.length}`,
        type: 'reasoning',
        text: delta,
        active: true
      })
    }
    return {
      ...item,
      reasoning: (item.reasoning || '') + delta,
      isReasoningActive: true,
      blocks
    }
  }

  if (ev.type === 'reasoning_done') {
    closeActiveReasoning()
    return { ...item, isReasoningActive: false, blocks }
  }

  if (ev.type === 'text_delta') {
    const delta = ev.delta || ''
    closeActiveReasoning()
    const last = blocks[blocks.length - 1]
    if (last && last.type === 'text') {
      blocks[blocks.length - 1] = { ...last, text: last.text + delta }
    } else {
      blocks.push({
        id: `blk_t_${Date.now()}_${blocks.length}`,
        type: 'text',
        text: delta
      })
    }
    return {
      ...item,
      content: item.content + delta,
      isReasoningActive: false,
      blocks
    }
  }

  if ((ev.type === 'tool_start' || ev.type === 'tool_done') && ev.toolCall) {
    closeActiveReasoning()
    const existing = item.toolCalls || []
    const tIdx = existing.findIndex((tc) => tc.id === ev.toolCall!.id)
    const nextCalls =
      tIdx >= 0
        ? existing.map((tc, i) => (i === tIdx ? ev.toolCall! : tc))
        : [...existing, ev.toolCall!]

    const bIdx = blocks.findIndex((b) => b.type === 'tool' && b.toolCall.id === ev.toolCall!.id)
    if (bIdx >= 0) {
      blocks[bIdx] = { id: blocks[bIdx].id, type: 'tool', toolCall: ev.toolCall }
    } else {
      blocks.push({
        id: `blk_tc_${ev.toolCall.id}`,
        type: 'tool',
        toolCall: ev.toolCall
      })
    }
    return { ...item, isReasoningActive: false, toolCalls: nextCalls, blocks }
  }

  if ((ev.type === 'ask_prompt' || ev.type === 'ask_resolved') && ev.ask) {
    closeActiveReasoning()
    const bIdx = blocks.findIndex((b) => b.type === 'ask' && b.ask.askId === ev.ask!.askId)
    if (bIdx >= 0) {
      blocks[bIdx] = { id: blocks[bIdx].id, type: 'ask', ask: ev.ask }
    } else {
      blocks.push({
        id: `blk_ask_${ev.ask.askId}`,
        type: 'ask',
        ask: ev.ask
      })
    }
    return { ...item, isReasoningActive: false, blocks }
  }

  return item
}
