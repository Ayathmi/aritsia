import { getModelContextLimit } from '@shared/models'
import type { CompactionStrategy, TextApiType, TimelineItem } from '@shared/types'
import { boundedText, summarizeTurns, type CompactionBudget } from './compaction-chunks'
import { estimateTimelineTokens } from './context-tokens'
import type { NetworkTrace } from './network-trace'
import { buildOfficeWorkingCopyContext } from './office-tools'
import { buildTranscriptForCompaction, COMPACTION_SYSTEM_PROMPT, getActiveContextSlice } from './pure-engine'
import { HISTORY_BYTE_LIMIT, omitEmbeddedMedia, wireBytes } from './request-budget'
import { requestShortText, type SendShortTextRequest } from './short-text'
import { loadTokenCounter, type Counter } from './tokenizer'

function compactionBoundary(items: TimelineItem[], keep: number, force: boolean, count: Counter, limit: number) {
  const userTurns = items.flatMap((item, i) => item.role === 'user' ? [i] : [])
  const lastUser = userTurns.at(-1) ?? items.length - 1
  const firstNew = items[0].compactionSummary ? 1 : 0
  if (force) {
    // A single oversized old answer should not take smaller, more recent exchanges
    // into the summary with it. Always leave the current request and its results intact.
    let split = lastUser
    let bytes = HISTORY_BYTE_LIMIT / 4
    let tokens = Math.floor(limit * 0.16)
    for (let i = userTurns.length - 2; i >= 0 && items.length - split < keep; i--) {
      const begin = userTurns[i]
      if (begin <= firstNew) break
      const turn = items.slice(begin, split)
      if (!turn.some(item => item.role === 'assistant')) break
      const text = omitEmbeddedMedia(buildTranscriptForCompaction(turn))
      bytes -= wireBytes(text)
      if (bytes < 0) break
      tokens -= count(text)
      if (tokens < 0) break
      split = begin
    }
    return split
  }
  const start = Math.min(items.length - keep, lastUser)
  if (start <= 0) return 0
  // The setting counts messages. Move the split to a whole turn where possible.
  const boundaries = userTurns.filter(i => i > firstNew)
  return boundaries.filter(i => i <= start).at(-1) ?? boundaries[0] ?? (userTurns.length ? 0 : start)
}

function transcriptTurns(items: TimelineItem[]) {
  const turns: TimelineItem[][] = []
  for (const item of items) {
    if (!turns.length || item.role === 'user') turns.push([])
    turns.at(-1)!.push(item)
  }
  return turns.map(turn => omitEmbeddedMedia(buildTranscriptForCompaction(turn))).filter(Boolean)
}

// Keep exact references even if the summary model paraphrases them. Rebuild
// from source items on each pass so repeated checkpoints don't multiply them.
function preservedReferences(
  items: TimelineItem[], strategy: Partial<CompactionStrategy> | undefined,
  count: Counter, budget: CompactionBudget, summary: string
) {
  const pins: string[] = []
  const requests: string[] = []
  const assets = new Set<string>()
  const code: string[] = []
  // Preserve the original goal and most recent corrections even after several
  // rounds of summarization. Rebuild from the source timeline, never from summaries.
  const first = items.find(item => item.role === 'user' && item.mode === 'text')
  const answered = items.some(item => item.role === 'assistant')
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.compactionSummary) continue
    if (item.pinned && strategy?.preservePinned !== false) {
      pins.push(`[Pinned ${item.role}] ${omitEmbeddedMedia(item.content.trim())}`)
    } else if (strategy?.preserveCodeBlocks && code.length < 5) {
      const blocks = omitEmbeddedMedia(item.content).match(/```[\s\S]*?```/g) ?? []
      code.push(...blocks.slice(-(5 - code.length)).reverse())
    }
    if (answered && item.role === 'user' && item.mode === 'text' && item.content.trim() &&
        !(item.pinned && strategy?.preservePinned !== false) && (item === first || requests.length < 3)) {
      const quote = omitEmbeddedMedia(item.content.trim())
      if (!summary.includes(quote)) {
        requests.unshift('[Earlier user request] ' + JSON.stringify(quote.length > 1024
          ? quote.slice(0, 768) + ' […] ' + quote.slice(-240) : quote))
      }
    }
    const copies = buildOfficeWorkingCopyContext(item)
    if (copies) assets.add(copies)
    for (const att of item.attachments ?? []) assets.add(`[${att.kind} attachment id=${att.id}] ${att.name}`)
    for (const image of item.images ?? []) assets.add(`[image_id=${image.id} ${image.receipt?.stage ?? 'saved'}]`)
  }
  const groups = [pins, [...assets], requests, code].filter(group => group.length)
  const result: string[] = []
  const remaining = { ...budget }
  for (const [i, group] of groups.entries()) {
    const quota = {
      bytes: Math.floor(remaining.bytes / (groups.length - i)) - 4,
      tokens: Math.floor(remaining.tokens / (groups.length - i)) - 2
    }
    for (const entry of group) {
      if (quota.tokens <= 0 || quota.bytes <= 0) break
      const clipped = boundedText(entry, count, quota)
      if (clipped !== entry && group !== pins) continue // no partial IDs or unclosed fences
      if (!clipped) break
      const bytes = wireBytes(clipped) + 4
      const tokens = count(clipped) + 2
      result.push(clipped)
      quota.bytes -= bytes
      quota.tokens -= tokens
      remaining.bytes -= bytes
      remaining.tokens -= tokens
    }
  }
  return result.join('\n')
}

export async function runContextCompaction(params: {
  endpoint: { apiKey: string; apiType: TextApiType; baseUrl: string }
  model: string
  trace?: NetworkTrace
  items: TimelineItem[]
  strategy?: Partial<CompactionStrategy>
  contextLimit?: number
  force?: boolean
  signal?: AbortSignal
}, send?: SendShortTextRequest): Promise<NonNullable<TimelineItem['compactionSummary']> | null> {
  const active = getActiveContextSlice(params.items)
  const count = await loadTokenCounter(params.model)
  const limit = params.contextLimit ?? getModelContextLimit(params.model)
  const split = compactionBoundary(active, Math.max(2, params.strategy?.keepRecentTurns ?? 4), !!params.force, count, limit)
  if (split <= 0 || (split === 1 && active[0].compactionSummary)) return null

  const older = active.slice(0, split)
  const turns = transcriptTurns(older)
  if (!turns.length) return null
  if (!params.model) throw new Error('Select a text model for context compaction.')
  const beforeTokens = estimateTimelineTokens(older, count, params.model)
  const result = await summarizeTurns(
    turns, params.model, COMPACTION_SYSTEM_PROMPT, limit, count,
    (prompt, maxTokens) => {
      if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      return requestShortText({
        endpoint: params.endpoint,
        trace: params.trace,
        model: params.model,
        system: COMPACTION_SYSTEM_PROMPT,
        prompt,
        maxTokens,
        signal: params.signal
      }, send)
    }
  )
  if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  const originals = params.items.slice(0, params.items.length - active.length + split)
  const references = preservedReferences(originals, params.strategy, count, result.referenceBudget, result.summary)
  const summary = references ? result.summary + '\n\n' + references : result.summary
  const afterTokens = count('[Compacted Earlier Conversation Summary]\n' + summary) + 4
  return {
    beforeItemId: active[split].id,
    compactedCount: older.length,
    estimatedSavedTokens: Math.max(0, beforeTokens - afterTokens),
    summary
  }
}
