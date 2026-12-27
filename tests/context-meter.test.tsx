import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Session, SubAgentSession, TimelineItem, Workspace } from '../src/shared/types'
import { ContextDetails, ContextMeter } from '../src/renderer/components/Chat/ContextMeter'
import { invocationUsage, sessionUsage } from '../src/renderer/components/Chat/useContextUsage'
import { analyzeConversationContext, analyzeNextContext } from '../src/core/context-tokens'
import { createDefaultSettings } from '../src/core/pure-engine'
import { contextTotal } from '../src/core/token-usage'

const state = {
  settings: { locale: 'zh_CN', modelProfiles: { chat: { contextLength: 10000 } } },
  composerMode: 'text', composerPrompt: 'unfinished draft'
}
vi.mock('../src/renderer/store/useAppStore', () => ({
  useAppStore: (select: (s: typeof state) => unknown) => select(state)
}))

const breakdown = { conversation: 750, tools: 200, other: 50 }
const message: TimelineItem = {
  id: 'first', model: 'chat', role: 'assistant', mode: 'text', content: 'OK', createdAt: 1,
  usage: {
    contextTokens: 1000, contextBreakdown: breakdown, contextEstimated: false, contextReduced: true,
    inputTokens: 39000, outputTokens: 2000, reasoningTokens: 1800, totalTokens: 41000, estimated: true
  }
}
const waiting: TimelineItem = { ...message, id: 'second', isStreaming: true, usage: undefined }
const session = { id: 's', items: [message], selectedTextModel: 'chat', contextUsedTokens: 41000 } as Session
const workspace = { id: 'w' } as Workspace

describe('Context meter', () => {
  it('uses the full replay when a relay reports only the last user message', () => {
    const next = { ...message, id: 'next', usage: { ...message.usage!, contextTokens: 12,
      inputTokens: 10, outputTokens: 2, totalTokens: 12, replayedContext: { conversation: 802, tools: 200, other: 50 } } }
    const sample = invocationUsage([message, next], 'chat', false)
    expect(sample).toMatchObject({ estimated: true, tokens: 1052, breakdown: next.usage.replayedContext })
    expect(next.usage.totalTokens).toBe(12)
  })
  it('uses the latest model invocation rather than cumulative tool-round charges', () => {
    const sample = invocationUsage([message], 'different', false)!
    expect(sample).toEqual({ tokens: 1000, breakdown, estimated: false, model: 'chat' })
    const html = renderToStaticMarkup(
      <ContextDetails locale="zh_CN" reading={sample} limit={10000} defaultLimit={false} projecting={false} />
    )
    for (const text of ['模型对话', '工具调用', '其他', '分类估算', '75%', '20%', '5%', '10%', '9,000']) {
      expect(html).toContain(text)
    }
    expect(html).not.toMatch(/已精简请求体|请求体已精简/)
    expect(renderToStaticMarkup(
      <ContextDetails locale="en_US" reading={sample} limit={10000} defaultLimit={false} projecting={false} />
    )).not.toContain('Request trimmed')
    expect(html).not.toContain('41,000')
  })

  it('never attributes a stale usage sample to a pending request or a host-created child', () => {
    expect(invocationUsage([message, waiting], 'chat', true, waiting.id)).toBeUndefined()
    expect(invocationUsage([message], 'chat', true)).toBeUndefined()
    expect(invocationUsage([{ ...message, isStreaming: true }], 'chat', true)?.tokens).toBe(1000)
    const child = { id: 'child', items: [waiting], mode: 'continuable', status: 'running' } as SubAgentSession
    const html = renderToStaticMarkup(<ContextMeter workspace={workspace} session={session} subAgent={child} />)
    expect(html).toContain('会话 …')
    expect(html).not.toContain('10%')
  })

  it('never initializes the session meter from the latest call or lifetime spending', () => {
    for (const activeItemId of [message.id, undefined]) {
      const html = renderToStaticMarkup(
        <ContextMeter workspace={workspace} session={session} subAgent={null} activeItemId={activeItemId} />
      )
      expect(html).toContain('会话 …')
      expect(html).not.toMatch(/10%|最近调用|下次请求|41,000/)
    }
  })

  const checkpoint: TimelineItem = {
    id: 'cmp', role: 'system', mode: 'text', content: 'summary', createdAt: 3,
    compactionSummary: { summary: 'summary', compactedCount: 8, beforeItemId: 'followup', estimatedSavedTokens: 100 }
  }
  const tiny = { ...message, id: 'tiny', content: 'continue', usage: { contextTokens: 12,
    inputTokens: 10, outputTokens: 2, totalTokens: 12, reasoningTokens: 0 } }
  const followup = { ...tiny, role: 'user' as const, id: 'followup', usage: undefined }

  it.each(['chat_completions', 'responses', 'gemini'] as const)(
    'rebuilds the active %s conversation and drops earlier material only at a checkpoint', async apiType => {
      const settings = createDefaultSettings('/test')
      settings.textApi.apiType = apiType
      const first = [{ ...followup, id: 'origin', content: 'Keep the palette. '.repeat(1500) }, message]
      const history = [...first, followup, tiny]
      const analyze = async (items: TimelineItem[]) =>
        contextTotal(await analyzeConversationContext(items, 'chat', settings, {}))
      const previous = await analyze(first)
      const current = await analyze(history)
      expect(current).toBeGreaterThan(previous)
      expect(invocationUsage(history, 'chat', false)?.tokens).toBe(12)
      const compacted = await analyze([...first, checkpoint, followup, tiny])
      expect(compacted).toBeLessThan(previous)
      expect(compacted).toBe(await analyze([checkpoint, followup, tiny]))
      expect(current).toBe(await analyze(JSON.parse(JSON.stringify(history))))
    })

  it('keeps active context independent of one reduced outbound request', async () => {
    const settings = createDefaultSettings('/test')
    const items = [{ ...followup, id: 'older', content: '材料'.repeat(94000) }, message, followup]
    const ledger = await analyzeConversationContext(items, 'chat', settings, {})
    const next = await analyzeNextContext(items, 'chat', settings, {})
    expect(ledger.conversation).toBeGreaterThan(next.conversation)
  })

  it('counts all replies once across checkpoints, hidden revisions and child agents', () => {
    const sub = { id: 'sub', items: [{ ...tiny, id: 'child' }] } as SubAgentSession
    const root = { ...session, items: [message, checkpoint, followup, tiny],
      answerVersions: { followup: { selected: 1, others: [
        { items: [message, { ...tiny, id: 'alternative' }], contextUsedTokens: 1 }
      ] } }, subAgents: [sub] }
    expect(sessionUsage(root, null)).toEqual({ inputTokens: 39030, outputTokens: 2006, totalTokens: 41036, estimated: true })
    expect(sessionUsage(root, sub)).toEqual({ inputTokens: 10, outputTokens: 2, totalTokens: 12, estimated: false })
  })

  it('reports a smaller subsequent request and uses the actual model on failover', () => {
    const smaller = { ...message, id: 'two', usage: {
      ...message.usage!, contextTokens: 435, contextModel: 'other', totalTokens: 90000
    } }
    expect(invocationUsage([message, smaller], 'chat', false)).toMatchObject({ model: 'other', tokens: 435 })
  })

  it('does not infer a context size from older billing-only records', () => {
    const old = { ...message, usage: { ...message.usage!, contextTokens: undefined } }
    expect(invocationUsage([old], 'chat', false)).toBeUndefined()
  })

  it('displays exact excess without overflowing the graph and marks the projected split', () => {
    const html = renderToStaticMarkup(
      <ContextDetails locale="en_US" reading={{ model: 'custom', tokens: 1000, estimated: true, breakdown }}
        limit={800} defaultLimit projecting />
    )
    for (const text of ['Projected input', '≈125%', 'Over by 200', 'Estimated split', 'Conversation', 'Tools', 'Other']) {
      expect(html).toContain(text)
    }
    expect(html).toContain('width:75%')
  })
})
