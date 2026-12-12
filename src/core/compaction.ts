import type { CompactionStrategy, TextApiType, TimelineItem } from '@shared/types'
import {
  buildTranscriptForCompaction,
  COMPACTION_SYSTEM_PROMPT,
  estimateTimelineTokens,
  estimateTokens,
  getActiveContextSlice
} from './pure-engine'

interface SummaryResponse {
  output_text?: string
  output?: { content?: { text?: string }[] }[]
  choices?: { message?: { content?: string } }[]
}

type SendSummaryRequest = (request: {
  url: string
  headers: Record<string, string>
  body: string
  signal?: AbortSignal
}) => Promise<SummaryResponse>

const sendWithFetch: SendSummaryRequest = async ({ url, ...init }) => {
  const response = await fetch(url, { ...init, method: 'POST' })
  if (!response.ok) throw new Error(`Context compaction failed (HTTP ${response.status})`)
  return response.json()
}

export async function runContextCompaction(params: {
  endpoint: { apiKey: string; apiType: TextApiType; baseUrl: string }
  model: string
  items: TimelineItem[]
  strategy?: Partial<CompactionStrategy>
  signal?: AbortSignal
}, send: SendSummaryRequest = sendWithFetch): Promise<NonNullable<TimelineItem['compactionSummary']> | null> {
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
  const beforeTokens = estimateTimelineTokens(olderItems)
  const transcript = buildTranscriptForCompaction(olderItems)

  const { apiType, apiKey, baseUrl } = params.endpoint
  if (!params.model) throw new Error('Select a text model for context compaction.')
  const responses = apiType === 'responses'
  const instruction = `Compact the following conversation history:\n\n${transcript}`
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  const data = await send({
    url: `${baseUrl}/${responses ? 'responses' : 'chat/completions'}`,
    headers,
    body: JSON.stringify(responses ? {
      model: params.model,
      input: [
        { role: 'developer', content: [{ type: 'input_text', text: COMPACTION_SYSTEM_PROMPT }] },
        { role: 'user', content: [{ type: 'input_text', text: instruction }] }
      ],
      max_output_tokens: 2048
    } : {
      model: params.model,
      messages: [
        { role: 'system', content: COMPACTION_SYSTEM_PROMPT },
        { role: 'user', content: instruction }
      ],
      max_completion_tokens: 2048
    }),
    signal: params.signal
  })
  const content = responses
    ? data.output_text ?? data.output?.flatMap((item) => item.content?.map((part) => part.text)).filter(Boolean).join('\n')
    : data.choices?.[0]?.message?.content
  if (!content?.trim()) throw new Error('Context compaction returned no summary.')
  let summary = content.trim()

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

  const afterTokens = estimateTokens(summary)
  return {
    beforeItemId,
    compactedCount: olderItems.length,
    estimatedSavedTokens: Math.max(0, beforeTokens - afterTokens),
    summary
  }
}
