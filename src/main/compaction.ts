import type { AppSettings, CompactionStrategy, TextApiType, TimelineItem } from '@shared/types'
import { formatOfficeToolHistory, isOfficeToolHistory } from '../core/office-tools'

/**
 * Rough cross-language token estimator (works reliably across CJK and Latin text).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.ceil(text.length / 3.2)
}

/**
 * Returns the active slice of timeline items starting from the most recent compaction checkpoint
 * (decoupling active LLM context from the durable full UI timeline, inspired by DeepSeek Harness).
 */
export function getActiveContextSlice(items: TimelineItem[]): TimelineItem[] {
  let lastCompactionIdx = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].compactionSummary) {
      lastCompactionIdx = i
      break
    }
  }
  if (lastCompactionIdx >= 0) {
    return items.slice(lastCompactionIdx)
  }
  return items
}

/**
 * Estimate current active context window occupancy in tokens across messages, tool outputs, and images.
 */
export function estimateTimelineTokens(items: TimelineItem[]): number {
  const active = getActiveContextSlice(items)
  let total = 600 // base system prompt + tool schema budget
  for (const item of active) {
    total += estimateTokens(item.content || '')
    if (item.reasoning) {
      total += estimateTokens(item.reasoning)
    }
    if (item.compactionSummary?.summary) {
      total += estimateTokens(item.compactionSummary.summary)
    }
    const sendableAtts = (item.attachments || []).filter(
      (a) => a.kind !== 'psd' && a.kind !== 'office'
    )
    if (sendableAtts.length > 0) {
      total += sendableAtts.length * 760
    }
    for (const att of item.attachments || []) {
      if (att.kind === 'office' && att.officeInfo?.summaryText) {
        total += estimateTokens(att.officeInfo.summaryText.slice(0, 12_000))
      }
    }
    if (item.images && item.images.length > 0) {
      total += Math.min(2, item.images.length) * 760
    }
    if (item.toolCalls && item.toolCalls.length > 0) {
      for (const tc of item.toolCalls) {
        total += estimateTokens(tc.argsSummary || '')
        total += estimateTokens((tc.outputLog || tc.resultSummary || '').slice(0, 2000))
      }
    }
  }
  return total
}

/**
 * Determine whether automatic context compaction should fire (default threshold: 90%).
 */
export function shouldAutoCompact(
  usedTokens: number,
  contextLimit: number,
  settings: Pick<AppSettings, 'autoCompactionEnabled' | 'compactionThresholdPercent'>
): boolean {
  if (settings.autoCompactionEnabled === false) return false
  const limit = Math.max(1024, contextLimit)
  const pct = Math.max(30, Math.min(99, settings.compactionThresholdPercent || 90))
  return (usedTokens / limit) * 100 >= pct
}

/**
 * Stage 1 (OpenCode Tool-Output Pruning + DeepSeek Harness Image Offloading):
 * Keeps the most recent working tail verbatim, while pruning verbose older tool logs
 * and offloading distant historical images to lightweight textual markers.
 */
export function pruneHistoryForPrompt(
  items: TimelineItem[],
  tailKeepCount = 6,
  strategy?: Partial<CompactionStrategy>
): TimelineItem[] {
  const active = getActiveContextSlice(items)
  const keepRecent = Math.max(2, strategy?.keepRecentTurns ?? tailKeepCount)
  if (active.length <= keepRecent) return active

  const preservePinned = strategy?.preservePinned !== false
  const preserveImages = strategy?.preserveImages === true
  const preserveCodeBlocks = strategy?.preserveCodeBlocks === true
  const splitIdx = active.length - keepRecent

  return active.map((item, idx) => {
    if (idx >= splitIdx || item.compactionSummary) return item
    if (preservePinned && item.pinned) return item

    // Offload old binary images unless strategy explicitly preserves images
    const keepItemImages = preserveImages
    const prunedAttachments =
      !keepItemImages && item.attachments && item.attachments.length > 0
        ? undefined
        : item.attachments
    const offloadNotes: string[] = []
    if (!keepItemImages && item.attachments && item.attachments.length > 0) {
      offloadNotes.push(
        `[Offloaded earlier attachments: ${item.attachments.map((a) => `${a.name}${a.width ? ` (${a.width}x${a.height})` : ''}`).join(', ')}]`
      )
    }

    const prunedTools = item.toolCalls?.map((tc) => ({
      ...tc,
      rawCommand: preserveCodeBlocks ? tc.rawCommand : undefined,
      outputLog: tc.resultSummary ? `[Pruned tool output: ${tc.resultSummary}]` : '[Old tool output cleared]'
    }))

    return {
      ...item,
      content:
        offloadNotes.length > 0
          ? `${item.content}${item.content ? '\n' : ''}${offloadNotes.join('\n')}`
          : item.content,
      attachments: prunedAttachments,
      images: keepItemImages ? item.images : undefined,
      toolCalls: prunedTools
    }
  })
}

const COMPACTION_SYSTEM_PROMPT = `You are a precision context compaction engine (modeled on OpenCode & DeepSeek Harness).
Condense the provided earlier conversation transcript into a dense, lossless working checkpoint that preserves everything needed to continue seamlessly.
Structure your summary cleanly with these sections:
1. Accomplished Work & Key Decisions
2. Active Art Assets, PSD Layers, Visual Style & Prompts
3. User Constraints, Preferences & Feedback
4. Current State & Immediate Next Steps
Be factual, specific about file paths/layer names/model choices/visual details, and concise. Preserve Office attachment IDs and working copy IDs as written.`

function buildTranscriptForCompaction(items: TimelineItem[]): string {
  const lines: string[] = []
  for (const it of items) {
    if (it.compactionSummary?.summary) {
      lines.push(`[Previous Summary]\n${it.compactionSummary.summary}`)
      continue
    }
    const roleTag = it.role.toUpperCase()
    const parts: string[] = []
    if (it.content?.trim()) parts.push(it.content.trim().slice(0, 3000))
    if (it.attachments && it.attachments.length > 0) {
      parts.push(`Attachments: ${it.attachments
        .map((a) => a.kind === 'office' ? `[office attachment id=${a.id}] ${a.name}` : a.name).join(', ')}`)
    }
    if (it.toolCalls && it.toolCalls.length > 0) {
      parts.push(
        `Tools: ${it.toolCalls
          .map((tc) => isOfficeToolHistory(tc)
            ? formatOfficeToolHistory(tc)
            : `${tc.name}(${tc.argsSummary}) -> ${tc.finalResult || tc.resultSummary || tc.status}`)
          .join('; ')}`
      )
    }
    if (it.images && it.images.length > 0) {
      parts.push(`Generated ${it.images.length} image(s)`)
    }
    if (parts.length > 0) {
      lines.push(`[${roleTag}] ${parts.join(' | ')}`)
    }
  }
  // Cap total compaction input cleanly
  return lines.join('\n\n').slice(-48_000)
}

function heuristicFallbackSummary(olderItems: TimelineItem[]): string {
  const recentHighlights = olderItems
    .slice(-10)
    .map((it) => `- [${it.role}] ${(it.content || '').replace(/\s+/g, ' ').slice(0, 180)}`)
    .filter((l) => l.length > 10)
  return [
    '### Compacted Context Checkpoint (Local Heuristic)',
    `Condensed ${olderItems.length} earlier conversation entries.`,
    ...recentHighlights
  ].join('\n')
}

export interface CompactionOutcome {
  beforeItemId: string
  compactedCount: number
  estimatedSavedTokens: number
  summary: string
}

/**
 * Stage 2 (LLM Structured Context Compaction):
 * Summarizes older entries beyond the protected recent tail into a single structured checkpoint.
 */
export async function runContextCompaction(params: {
  endpoint: { apiKey: string; apiType: TextApiType; baseUrl: string }
  model: string
  items: TimelineItem[]
  tailKeepCount?: number
  strategy?: Partial<CompactionStrategy>
  signal?: AbortSignal
}): Promise<CompactionOutcome | null> {
  const active = getActiveContextSlice(params.items)
  const tailKeep = Math.max(2, params.strategy?.keepRecentTurns ?? params.tailKeepCount ?? 4)
  if (active.length <= tailKeep) return null

  const splitIdx = active.length - tailKeep
  const rawOlder = active.slice(0, splitIdx)
  const preservePinned = params.strategy?.preservePinned !== false
  const pinnedOlder = preservePinned ? rawOlder.filter((it) => it.pinned) : []
  const olderItems = preservePinned ? rawOlder.filter((it) => !it.pinned) : rawOlder
  if (olderItems.length === 0) return null

  const beforeItemId = active[splitIdx].id
  const beforeTokens = estimateTimelineTokens(olderItems)
  const transcript = buildTranscriptForCompaction(olderItems)

  const cfg = params.endpoint
  let summary = ''

  if (cfg.apiKey && params.model) {
    try {
      if (cfg.apiType === 'responses') {
        const res = await fetch(`${cfg.baseUrl}/responses`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: params.model,
            input: [
              { role: 'developer', content: [{ type: 'input_text', text: COMPACTION_SYSTEM_PROMPT }] },
              {
                role: 'user',
                content: [
                  {
                    type: 'input_text',
                    text: `Compact the following conversation history:\n\n${transcript}`
                  }
                ]
              }
            ],
            max_output_tokens: 2048
          }),
          signal: params.signal
        })
        if (res.ok) {
          const json = (await res.json()) as Record<string, unknown>
          if (typeof json.output_text === 'string' && json.output_text.trim()) {
            summary = json.output_text.trim()
          } else if (Array.isArray(json.output)) {
            const texts: string[] = []
            for (const o of json.output as Array<Record<string, unknown>>) {
              if (Array.isArray(o.content)) {
                for (const c of o.content as Array<Record<string, unknown>>) {
                  if (typeof c.text === 'string') texts.push(c.text)
                }
              }
            }
            summary = texts.join('\n').trim()
          }
        }
      } else {
        const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: params.model,
            messages: [
              { role: 'system', content: COMPACTION_SYSTEM_PROMPT },
              {
                role: 'user',
                content: `Compact the following conversation history:\n\n${transcript}`
              }
            ],
            temperature: 0.2,
            max_completion_tokens: 2048
          }),
          signal: params.signal
        })
        if (res.ok) {
          const json = (await res.json()) as {
            choices?: Array<{ message?: { content?: string } }>
          }
          summary = String(json.choices?.[0]?.message?.content || '').trim()
        }
      }
    } catch {
      // Fallback gracefully to local deterministic condensation
    }
  }

  if (!summary) {
    summary = heuristicFallbackSummary(olderItems)
  }

  // F14: Always preserve pinned messages verbatim inside the compaction checkpoint!
  if (pinnedOlder.length > 0) {
    const pinnedBlock = pinnedOlder
      .map(
        (p, idx) =>
          `[Pinned #${idx + 1} (${p.role})]: ${(p.content || '').trim().slice(0, 2000)}`
      )
      .join('\n')
    summary = `${summary}\n\n### Preserved Pinned Messages\n${pinnedBlock}`
  }

  // F14: Preserve fenced code blocks from compacted items when preserveCodeBlocks is enabled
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

  const afterTokens = estimateTokens(summary)
  return {
    beforeItemId,
    compactedCount: olderItems.length,
    estimatedSavedTokens: Math.max(0, beforeTokens - afterTokens),
    summary
  }
}
