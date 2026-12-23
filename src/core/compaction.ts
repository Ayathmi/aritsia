import type { NetworkTrace } from './network-trace'
import type { CompactionStrategy, TextApiType, TimelineItem } from '@shared/types'
import {
  buildTranscriptForCompaction,
  COMPACTION_SYSTEM_PROMPT,
  getActiveContextSlice
} from './pure-engine'

import { loadTokenCounter } from './tokenizer'
import { estimateTimelineTokens } from './context-tokens'
import { requestShortText, type SendShortTextRequest } from './short-text'

export async function runContextCompaction(params: {
  endpoint: { apiKey: string; apiType: TextApiType; baseUrl: string }
  model: string
  trace?: NetworkTrace
  items: TimelineItem[]
  strategy?: Partial<CompactionStrategy>
  signal?: AbortSignal
}, send?: SendShortTextRequest): Promise<NonNullable<TimelineItem['compactionSummary']> | null> {
  const active = getActiveContextSlice(params.items)
  const tailKeep = Math.max(2, params.strategy?.keepRecentTurns ?? 4)
  if (active.length <= tailKeep) return null

  const splitIdx = active.length - tailKeep
  const rawOlder = active.slice(0, splitIdx)
  const preservePinned = params.strategy?.preservePinned !== false
  const pinnedOlder = preservePinned ? rawOlder.filter((it) => it.pinned) : []
  const olderItems = preservePinned ? rawOlder.filter((it) => !it.pinned) : rawOlder
  if (olderItems.length === 0) return null

  const beforeItemId = active[splitIdx].id
  const count = await loadTokenCounter(params.model)
  const beforeTokens = estimateTimelineTokens(olderItems, count, params.model)
  const transcript = buildTranscriptForCompaction(olderItems)

  if (!params.model) throw new Error('Select a text model for context compaction.')
  let summary = await requestShortText({
    endpoint: params.endpoint,
    trace: params.trace,
    model: params.model,
    system: COMPACTION_SYSTEM_PROMPT,
    prompt: `Compact the following conversation history:\n\n${transcript}`,
    maxTokens: 2048,
    signal: params.signal
  }, send)
  if (!summary) throw new Error('Context compaction returned no summary.')

  if (pinnedOlder.length > 0) {
    const pinnedBlock = pinnedOlder
      .map(
        (p, idx) =>
          `[Pinned #${idx + 1} (${p.role})]: ${(p.content || '').trim().slice(0, 2000)}`
      )
      .join('\n')
    summary = `${summary}\n\n### Preserved Pinned Messages\n${pinnedBlock}`
  }

  if (params.strategy?.preserveCodeBlocks) {
    const codeSnippets: string[] = []
    for (const it of olderItems) {
      const matches = (it.content || '').match(/```[\s\S]*?```/g)
      if (matches) codeSnippets.push(...matches.slice(0, 3))
    }
    if (codeSnippets.length > 0) {
      summary = `${summary}\n\n### Preserved Code Snippets\n${codeSnippets.slice(-5).join('\n\n')}`
    }
  }

  const afterTokens = count('[Compacted Earlier Conversation Summary]\n' + summary) + 4
  return {
    beforeItemId,
    compactedCount: olderItems.length,
    estimatedSavedTokens: Math.max(0, beforeTokens - afterTokens),
    summary
  }
}
