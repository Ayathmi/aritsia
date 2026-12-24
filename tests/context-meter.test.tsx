import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Session, SubAgentSession, TimelineItem, Workspace } from '../src/shared/types'
import { ContextDetails, ContextMeter } from '../src/renderer/components/Chat/ContextMeter'
import { invocationUsage } from '../src/renderer/components/Chat/useContextUsage'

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
  it('uses the latest model invocation rather than cumulative tool-round charges', () => {
    const sample = invocationUsage([message], 'different', false)!
    expect(sample).toEqual({ tokens: 1000, breakdown, estimated: false, reduced: true, model: 'chat' })
    const html = renderToStaticMarkup(
      <ContextDetails locale="zh_CN" reading={sample} limit={10000} defaultLimit={false} projecting={false} />
    )
    for (const text of ['模型对话', '工具调用', '其他', '分类估算', '75%', '20%', '5%', '10%', '9,000', '已精简请求体']) {
      expect(html).toContain(text)
    }
    expect(html).not.toContain('41,000')
  })

  it('never attributes a stale usage sample to a pending request or a host-created child', () => {
    expect(invocationUsage([message, waiting], 'chat', true, waiting.id)).toBeUndefined()
    expect(invocationUsage([message], 'chat', true)).toBeUndefined()
    expect(invocationUsage([{ ...message, isStreaming: true }], 'chat', true)?.tokens).toBe(1000)
    const child = { id: 'child', items: [waiting], mode: 'continuable', status: 'running' } as SubAgentSession
    const html = renderToStaticMarkup(<ContextMeter workspace={workspace} session={session} subAgent={child} />)
    expect(html).toContain('当前调用 …')
    expect(html).not.toContain('10%')
  })

  it('keeps a live reading independent of the draft and switches to projection when idle', () => {
    const meter = (activeItemId?: string) => renderToStaticMarkup(
      <ContextMeter workspace={workspace} session={session} subAgent={null} activeItemId={activeItemId} />
    )
    expect(meter(message.id)).toContain('当前调用 10%')
    expect(meter()).toContain('下次请求 …')
    expect(meter()).not.toContain('41,000')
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
