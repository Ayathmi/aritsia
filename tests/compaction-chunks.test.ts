import { describe, expect, it, vi } from 'vitest'
import type { TimelineItem } from '../src/shared/types'
import { insertCompactionCheckpoint } from '../src/shared/timelineQueue'
import { runContextCompaction } from '../src/core/compaction'
import { getActiveContextSlice, HttpRequestError } from '../src/core/pure-engine'
import { loadTokenCounter } from '../src/core/tokenizer'

const options = {
  model: 'gpt-5',
  endpoint: { apiType: 'chat_completions' as const, apiKey: 'test', baseUrl: 'https://example.test/v1' }
}
const item = (id: string, content: string, role: TimelineItem['role'] = 'user'): TimelineItem =>
  ({ id, role, content, mode: 'text', createdAt: 1 })
const response = (content: string) => ({ choices: [{ message: { content } }] })

describe('rolling conversation checkpoints', () => {
  it('retains a short complete tail and restores the original objective after a lossy forced summary', async () => {
    const items = [
      item('u1', 'Use celadon for the shield'), item('a1', 'draft '.repeat(15000), 'assistant'),
      item('u2', 'Add a stripe'), item('a2', 'Done in layer 3', 'assistant'), item('u3', 'Continue')
    ]
    const summary = await runContextCompaction({ ...options, items, force: true }, async ({ body }) => {
      expect(body).not.toMatch(/Add a stripe|Done in layer 3|Continue/)
      return response('A shield has been drawn.')
    })
    expect(summary?.summary).toContain('Use celadon for the shield')
    expect(summary?.beforeItemId).toBe('u2')
  })
  it('retains whole recent turns and always keeps the latest user request out of a forced summary', async () => {
    const items = [
      item('u1', 'one'), item('a1', 'first', 'assistant'), item('u2', 'two'),
      item('a2', 'second', 'assistant'), item('u3', 'LATEST'), item('a3', 'IN FLIGHT', 'assistant')
    ]
    const send = vi.fn(async ({ body }: { body: string }) => {
      expect(body).not.toMatch(/LATEST|IN FLIGHT/)
      return response('Summary')
    })
    const regular = await runContextCompaction({ ...options, items, strategy: { keepRecentTurns: 3 } }, send)
    expect(regular?.beforeItemId).toBe('u2')
    const forced = await runContextCompaction({ ...options, items: items.slice(-4), force: true }, send)
    expect(forced?.beforeItemId).toBe('u3')
    expect(getActiveContextSlice(insertCompactionCheckpoint(items, {
      ...item('checkpoint', forced!.summary, 'system'), compactionSummary: forced!
    })).map(it => it.id)).toEqual(['checkpoint', 'u3', 'a3'])
    expect(await runContextCompaction({ ...options, items: items.slice(-2), force: true }, send)).toBeNull()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('covers both ends of a large Unicode turn and carries each accepted summary under both limits', async () => {
    const contextLimit = 4096
    const count = await loadTokenCounter(options.model)
    const text = 'FIRST: ' + '插画🎨 "A"\\n'.repeat(5300) + ' :LAST'
    const items = [item('old', text), item('new', 'NEW QUESTION')]
    const pieces: string[] = []
    const checkpoint = await runContextCompaction({ ...options, items, contextLimit, force: true }, async ({ body }) => {
      expect(Buffer.byteLength(body)).toBeLessThanOrEqual(64 * 1024)
      const { messages, max_completion_tokens } = JSON.parse(body)
      const prompt: string = messages[1].content
      expect(count(messages[0].content) + count(prompt) + max_completion_tokens).toBeLessThan(contextLimit)
      expect(prompt).not.toMatch(/[\uD800-\uDFFF]/u)
      const prefix = pieces.length ? `[Previous Summary]\ncheckpoint-${pieces.length}\n\n[Next fragment]\n` : ''
      expect(prompt.startsWith(prefix)).toBe(true)
      pieces.push(prompt.slice(prefix.length))
      return response('checkpoint-' + pieces.length)
    })
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.join('')).toBe('[USER] ' + text)
    expect(checkpoint?.summary).toBe('checkpoint-' + pieces.length)
    expect(items[0].content).toBe(text)
  })

  it('bounds escaped JSON even with a large token window and shrinks only a rejected fragment on 413', async () => {
    const items = [
      item('u1', 'REQUEST ONE ' + ' 底图 '.repeat(2000)),
      item('u2', 'REQUEST TWO ' + '\t\n'.repeat(19_000) + ' END TWO'),
      item('u3', 'REQUEST THREE')
    ]
    const accepted: string[] = []
    let rejectedSize = 0
    const result = await runContextCompaction({ ...options, items, force: true }, async ({ body }) => {
      const bytes = Buffer.byteLength(body)
      expect(bytes).toBeLessThanOrEqual(64 * 1024)
      const prompt: string = JSON.parse(body).messages[1].content
      if (accepted.length === 1 && !rejectedSize) {
        rejectedSize = bytes
        throw new HttpRequestError(413, 'body too large')
      }
      if (rejectedSize) expect(bytes).toBeLessThan(rejectedSize)
      if (accepted.length) expect(prompt).toContain('summary ' + accepted.length)
      accepted.push(prompt)
      return response('summary ' + accepted.length)
    })
    expect(rejectedSize).toBeGreaterThan(0)
    expect(accepted.join('').match(/REQUEST ONE/g)).toHaveLength(1)
    expect(accepted.join('').match(/REQUEST TWO/g)).toHaveLength(1)
    expect(accepted.at(-1)).toContain('END TWO')
    expect(accepted.join('')).not.toContain('REQUEST THREE')
    expect(result?.summary).toBe('summary ' + accepted.length)
  })

  it('retains exact pinned text, code and media references without replaying raw tools or files', async () => {
    const id = 'a'.repeat(32)
    const items = [
      { ...item('u1', 'Keep the ink palette ![ink](data:image/png;base64,' + 'YWJj'.repeat(1000) + ')'), pinned: true, attachments: [
        { id: 'doc1', kind: 'office', name: 'Slides.pptx', path: '/private/path', sourcePath: '/private/path', mimeType: 'doc' }
      ] },
      {
        ...item('a1', '```ts\nconst layer = 2\n```', 'assistant'),
        images: [{ id: 'frame1', path: '/private/image' }],
        toolCalls: [
          { id: 'office', name: 'copy_office_document', argsSummary: 'private args', status: 'completed', outputLog: JSON.stringify({ workingCopyId: id }) },
          { id: 'other', name: 'list_files', argsSummary: '.', status: 'completed', resultSummary: 'four files', outputLog: 'raw log' }
        ]
      },
      item('u2', 'New question')
    ] satisfies TimelineItem[]
    const result = await runContextCompaction({
      ...options, items, force: true, strategy: { preservePinned: true, preserveCodeBlocks: true }
    }, async ({ body }) => {
      expect(body).toContain('four files')
      expect(JSON.parse(body).messages[1].content).not.toMatch(/private|raw log|YWJj/)
      return response('Backdrop ready')
    })
    expect(result?.summary).not.toContain('YWJj')
    for (const value of ['Keep the ink palette', 'const layer = 2', id, 'doc1', 'frame1']) {
      expect(result?.summary).toContain(value)
    }
  })

  it('does not commit a partial checkpoint after cancellation or a failed follow-up chunk', async () => {
    const items = [item('old', 'material\n'.repeat(2500)), item('current', 'question')]
    const controller = new AbortController()
    const params = { ...options, contextLimit: 2048, force: true, items }
    const cancel = vi.fn(async () => {
      controller.abort()
      return response('part one')
    })
    await expect(runContextCompaction({ ...params, signal: controller.signal }, cancel)).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalledOnce()
    const fail = vi.fn().mockResolvedValueOnce(response('part one')).mockRejectedValueOnce(new Error('offline'))
    await expect(runContextCompaction(params, fail)).rejects.toThrow('offline')
    expect(fail).toHaveBeenCalledTimes(2)
    expect(items).toHaveLength(2)
  })

  it('rolls a prior checkpoint forward without rereading earlier prose or multiplying its pinned references', async () => {
    const items = [
      { ...item('original', 'remember this'), pinned: true }, item('old', 'retired prose', 'assistant'),
      {
        ...item('checkpoint', 'carried state', 'system'),
        compactionSummary: { beforeItemId: 'next', compactedCount: 2, estimatedSavedTokens: 123, summary: 'carried state' }
      },
      item('next', 'new details'), item('answer', 'first update', 'assistant'),
      item('kept', 'latest turn'), item('reply', 'second update', 'assistant'), item('current', 'current question')
    ]
    const result = await runContextCompaction({ ...options, items }, async ({ body }) => {
      expect(body).toContain('carried state')
      expect(body).toContain('first update')
      expect(body).not.toMatch(/retired prose|latest turn|current question/)
      return response('merged summary')
    })
    expect(result?.beforeItemId).toBe('kept')
    expect(result?.summary.match(/remember this/g)).toHaveLength(1)
  })

  it('limits the final checkpoint even if a provider ignores its output cap and pinned text is long', async () => {
    const items = [{ ...item('old', 'Pinned ' + '🎨'.repeat(4000)), pinned: true }, item('new', 'continue')]
    const result = await runContextCompaction({ ...options, items, contextLimit: 4096, force: true },
      async () => response('Text '.repeat(10000)))
    const count = await loadTokenCounter(options.model)
    expect(result?.summary).toContain('Pinned')
    expect(count(result!.summary)).toBeLessThan(1100)
    expect(result?.summary).not.toMatch(/[\uD800-\uDFFF]/u)
  })
})
