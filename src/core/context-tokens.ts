import type { AppSettings, TimelineItem } from '@shared/types'
import { prepareConversation, type PromptOptions } from './conversation-prompt'
import { fitRequest, HISTORY_BYTE_LIMIT, omitEmbeddedMedia, promptLimit, wireBytes } from './request-budget'
import { contextTotal, estimateImageTokens, measureRequest } from './token-usage'
import { buildGeneratedImageContext } from './generated-image-tools'
import { assistantMemory } from './conversation-memory'
import {
  buildOfficeAttachmentContextText, getActiveContextSlice, isImageAttachment, resolveEffectiveTextConfig, shouldAutoCompact
} from './pure-engine'
import { loadTokenCounter, type Counter } from './tokenizer'

export type { PromptOptions } from './conversation-prompt'

/** History is rebuilt at each user turn. Old reasoning, logs and PSD bytes aren't sent. */
export function estimateTimelineTokens(items: TimelineItem[], count: Counter, model: string): number {
  let total = 0
  for (const item of getActiveContextSlice(items)) {
    if (item.compactionSummary) {
      total += 4 + count('[Compacted Earlier Conversation Summary]\n' + item.compactionSummary.summary)
    } else if (item.role === 'user' && item.mode === 'text') {
      total += 4 + count(omitEmbeddedMedia(item.content.trim())) + count(buildOfficeAttachmentContextText(item.attachments))
      for (const a of item.attachments ?? []) {
        if (a.kind === 'markdown' && a.markdownText) total += count(a.markdownText)
        if (isImageAttachment(a)) total += estimateImageTokens(model, a.width, a.height)
      }
    } else if (item.role === 'assistant') {
      const text = assistantMemory(item, false)
      if (text) total += 4 + count(text)
    } else if (item.role === 'system') {
      total += 4 + count(item.content)
    } else if (item.role === 'image_result' && item.images?.length) {
      const img = item.images[0]
      total += 4 + count(omitEmbeddedMedia(item.imageParams?.prompt || item.content)) + count(buildGeneratedImageContext(item))
      total += estimateImageTokens(model, img.width, img.height)
    }
  }
  return total
}

async function projection(items: TimelineItem[], model: string, settings: AppSettings, options: PromptOptions) {
  const { apiType, baseUrl } = resolveEffectiveTextConfig(settings, options.providerId)
  const { requestFields, initialInput, currentUserIndex, tools, contextLimit } =
    await prepareConversation(items, model, settings, options, apiType, baseUrl)
  const key = apiType === 'responses' ? 'input' : apiType === 'gemini' ? 'contents' : 'messages'
  const body = { ...requestFields, [key]: initialInput, ...(tools.length && { tools }) }
  return { body, initialInput, currentUserIndex, contextLimit, count: await loadTokenCounter(model) }
}

/** The retained conversation ends at the latest reply. It excludes drafts and
 * hidden answer versions, and includes the last checkpoint in place of its source.
 * A one-off transport reduction must not erase history from this measurement. */
export async function analyzeConversationContext(items: TimelineItem[], model: string, settings: AppSettings, options: PromptOptions) {
  const { body, count } = await projection(items, model, settings, options)
  return measureRequest(body, model, count)
}

export async function analyzeNextContext(items: TimelineItem[], model: string, settings: AppSettings, options: PromptOptions) {
  const { body, initialInput, currentUserIndex, count, contextLimit } = await projection(items, model, settings, options)
  return fitRequest(body, model, count, contextLimit, initialInput.length, initialInput.length, { currentUserIndex }).breakdown
}

export async function estimateNextContext(items: TimelineItem[], model: string, settings: AppSettings, options: PromptOptions) {
  return contextTotal(await analyzeNextContext(items, model, settings, options))
}

/** Decide before the hard transport limit trims anything. Exclude current user input from the
 * history byte budget: summarizing it would change the user's instructions. */
export async function compactionDecision(
  history: TimelineItem[], model: string, settings: AppSettings, options: PromptOptions
): Promise<'keep' | 'compact' | 'force'> {
  const active = getActiveContextSlice(history)
  if (settings.autoCompactionEnabled === false || !active.slice(0, -1).some(it => !it.compactionSummary)) return 'keep'
  const { body, initialInput, currentUserIndex, count, contextLimit } = await projection(active, model, settings, options)
  const first = initialInput[0]?.role === 'system' || initialInput[0]?.role === 'developer' ? 1 : 0
  const bytes = wireBytes(initialInput.slice(first, currentUserIndex))
  const keep = Math.max(2, settings.compactionStrategy?.keepRecentTurns ?? 4)
  if (bytes <= HISTORY_BYTE_LIMIT) {
    const tokens = contextTotal(measureRequest(body, model, count))
    if (tokens < promptLimit(contextLimit) && !shouldAutoCompact(tokens, contextLimit, settings)) return 'keep'
  }
  const tail = initialInput.slice(0, currentUserIndex + 1).slice(-keep)
  const force = active.length <= keep || wireBytes(tail.slice(0, -1)) > HISTORY_BYTE_LIMIT ||
    contextTotal(measureRequest({ messages: tail }, model, count)) > promptLimit(contextLimit) * 0.7
  return force ? 'force' : 'compact'
}
