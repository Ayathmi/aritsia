import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { retryEvent, withAutoRetry } from '../src/core/pure-engine'
import { MessageItem } from '../src/renderer/components/Chat/MessageItem'
import { RetryStatus } from '../src/renderer/components/Chat/RetryStatus'
import { retryProgress } from '../src/renderer/store/retry-progress'

afterEach(() => vi.unstubAllGlobals())

it('shows the retry count, configured limit and sanitized network cause, without a countdown', async () => {
  vi.stubGlobal('window', { aritsia: { platform: 'android' } })
  let event: ReturnType<typeof retryEvent> | undefined
  await withAutoRetry(async (attempt) => {
    if (!attempt) throw new TypeError('fetch failed', { cause: new Error('ECONNRESET https://example.com?key=secret-123') })
  }, {
    delaysMs: [0, 50],
    onRetry: (attempt, _delay, error, limit) => { event = retryEvent(attempt, limit, error) }
  })
  const retry = retryProgress({ ...event!, requestId: 'r', sessionId: 's', itemId: 'i' })!
  expect(retry).toEqual({ attempt: 1, limit: 2, reason: 'fetch failed · ECONNRESET https://example.com?key=[REDACTED]' })
  const zh = renderToStaticMarkup(<MessageItem
    item={{ id: 'i', role: 'assistant', mode: 'text', createdAt: 0, content: '', isStreaming: true, retry }}
    compactFooter onContextMenuText={vi.fn()} onOpenImageLightbox={vi.fn()}
  />)
  const en = renderToStaticMarkup(<RetryStatus locale="en_US" retry={retry} />)
  expect(zh).toContain('正在重试 1/2')
  expect(zh).toContain('失败原因')
  expect(en).toContain('Retrying 1/2')
  for (const html of [zh, en]) {
    expect(html).toContain('ECONNRESET')
    expect(html).not.toMatch(/秒后|立即|immediately|in \d+s|secret-123/)
  }
})
