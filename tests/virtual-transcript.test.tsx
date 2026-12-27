import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { AssistantContentBlock, TimelineItem } from '../src/shared/types'
import { MessageItem } from '../src/renderer/components/Chat/MessageItem'
import { VirtualTranscript } from '../src/renderer/components/Chat/VirtualTranscript'
import {
  assistantBlocks, readingPosition, readingTop, replyParts, transcriptRows, transcriptWindow
} from '../src/renderer/components/Chat/transcript'

const settings = { locale: 'en_US', expandMessageDetails: true }
vi.mock('../src/renderer/store/useAppStore', () => ({
  useAppStore: (selector: (s: { settings: typeof settings }) => unknown) => selector({ settings })
}))
vi.mock('../src/renderer/components/Chat/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div>{text}</div>
}))

const message = (id: string): TimelineItem => ({
  id, role: 'user', mode: 'text', content: id, createdAt: 1
})
const tool = (i: number): Extract<AssistantContentBlock, { type: 'tool' }> => ({
  type: 'tool', id: 'b' + i,
  toolCall: { id: 'call' + i, name: 'read_file', argsSummary: 'input-' + i, status: 'completed', outputLog: 'result-' + i }
})

function render(messages: TimelineItem[]) {
  return renderToStaticMarkup(
    <VirtualTranscript scope="test" messages={messages} imageActivity=""
      renderMessage={(item, part) =>
        <MessageItem item={item} part={part} compactFooter onContextMenuText={vi.fn()} onOpenImageLightbox={vi.fn()} />
      }>
      <div>Album slot</div>
    </VirtualTranscript>
  )
}

it('mounts only a trailing window of a large conversation and a single long tool sequence', () => {
  const messages = Array.from({ length: 2000 }, (_, index) => message('turn-' + index))
  const turns = render(messages)
  expect(turns).toContain('turn-1999')
  expect(turns).not.toContain('turn-0')
  expect(turns.match(/data-transcript-row/g)!.length).toBeLessThan(25)
  const reply: TimelineItem = {
    ...message('assistant'), role: 'assistant', content: 'Full answer', model: 'active-model',
    blocks: Array.from({ length: 1000 }, (_, index) => tool(index))
  }
  const html = render([...messages, reply])
  expect(html).toContain('result-999')
  expect(html).not.toContain('result-0')
  expect(html).toContain('Album slot')
  expect(html.match(/data-transcript-row/g)!.length).toBeLessThan(40)
  expect(html.match(/<footer/g)).toHaveLength(1)
  expect(reply.blocks).toHaveLength(1000)
})

it('retains one header and full-message actions when rendering interleaved legacy rows', () => {
  const reply: TimelineItem = {
    ...message('reply'), role: 'assistant', model: 'active-model', reasoning: 'plan',
    toolCalls: [tool(0).toolCall, tool(1).toolCall], content: 'Full answer'
  }
  expect(assistantBlocks(reply).map(block => block.type)).toEqual(['reasoning', 'tool', 'tool', 'text'])
  const html = render([reply])
  expect(html.match(/ag-reply-header/g)).toHaveLength(1)
  expect(html.match(/<footer/g)).toHaveLength(1)
  expect(html).toContain('Full answer')
  expect(html).toContain('aria-label="Copy message"')
  expect(html.indexOf('plan')).toBeLessThan(html.indexOf('result-0'))
  expect(html.indexOf('result-1')).toBeLessThan(html.indexOf('Full answer'))
})

it('keeps the same block and intra-row offset after measuring earlier content and inserting a checkpoint', () => {
  const messages = [message('before'), {
    ...message('reply'), role: 'assistant' as const, blocks: Array.from({ length: 1000 }, (_, index) => tool(index))
  }]
  const rows = transcriptRows(messages, new Map())
  const position = readingPosition(rows, rows[500].start + 17, false)
  const updated = transcriptRows([{ ...message('checkpoint'), role: 'system' }, ...messages],
    new Map([['before', 320], ['reply/b10', 800]]))
  const top = readingTop(updated, position, 650)
  expect(top).toBe(updated[501].start + 17)
  expect(readingPosition(updated, top, false).key).toBe(position.key)
  const middle = transcriptWindow(updated, top, 650)
  expect(middle.from).toBeLessThan(501)
  expect(middle.to).toBeGreaterThan(501)
  expect(middle.before).toBe(updated[middle.from].start)
  expect(middle.after).toBe(updated.at(-1)!.end - updated[middle.to].start)
  expect(transcriptWindow(updated, 0, 650).from).toBe(0)
  const bottom = readingTop(updated, { ...position, atEnd: true }, 650)
  expect(transcriptWindow(updated, bottom, 650).to).toBe(updated.length)
})

it('keeps the footer accessible for an empty conversation or while reading a tall album', () => {
  expect(transcriptWindow([], 0, 400)).toEqual({ from: 0, to: 0, before: 0, after: 0 })
  const rows = transcriptRows([message('first')], new Map([['first', 100]]))
  expect(transcriptWindow(rows, 900, 400)).toEqual({ from: 1, to: 1, before: 100, after: 0 })
  expect(readingTop(rows, readingPosition(rows, 900, false), 400)).toBe(900)
})

it('bounds the transcript overscan to a few rows and mounts a single page of navigation controls', () => {
  const blocks = Array.from({ length: 1500 }, (_, i) => tool(i))
  const messages: TimelineItem[] = [{ ...message('reply'), role: 'assistant', blocks }]
  const rows = transcriptRows(messages, new Map())
  const middle = transcriptWindow(rows, rows[500].start, 720)
  expect(middle.from).toBeGreaterThanOrEqual(498)
  expect(middle.to).toBeLessThanOrEqual(517)
  const html = render(messages)
  expect(html.match(/class="ag-transcript-mark"/g)).toHaveLength(20)
  expect(html).toContain('Previous navigation page')
  expect(html).toContain('Next navigation page')
  expect(html).toContain('Jump to latest')
  expect(html).toContain('data-index="1499"')
  expect(html).not.toContain('data-index="0"')
  expect(render([])).not.toContain('Conversation navigation')
})

it('uses short navigation marks for tool calls and long marks for questions and replies', () => {
  const html = render([message('user'), {
    ...message('answer'), role: 'assistant', blocks: [tool(1), { type: 'text', id: 'text', text: 'Response' }]
  }])
  const marks = html.match(/<button type="button" class="ag-transcript-mark"[^>]*>/g)!
  expect(marks).toHaveLength(3)
  expect(marks[0]).not.toContain('data-short')
  expect(marks[1]).toContain('data-short="true"')
  expect(marks[2]).not.toContain('data-short')
})

it('renders long Markdown answers in smaller complete blocks with one header and one footer', () => {
  const paragraph = 'A sufficiently long paragraph to span a screen. '.repeat(21)
  const code = '```js\n' + 'const example = 1\n\n'.repeat(100) + '```'
  const table = '| Key | Value |\n| --- | --- |\n' + '| test | entry |\n'.repeat(120)
  const math = '$$\n' + 'x + y\n\n'.repeat(120) + 'z\n$$'
  const body = [paragraph, code, table, math, paragraph.repeat(2)].join('\n\n')
  const chunks = replyParts(body)
  expect(chunks.join('')).toBe(body)
  expect(chunks.length).toBeGreaterThan(3)
  for (const atomic of [code, table, math]) expect(chunks.some(chunk => chunk.includes(atomic))).toBe(true)
  const windows = body.replaceAll('\n', '\r\n')
  expect(replyParts(windows)).toEqual(chunks.map(chunk => chunk.replaceAll('\n', '\r\n')))
  const linked = '[See here][link]\n\n' + body + '\n\n[link]: https://example.org'
  expect(replyParts(linked)).toEqual([linked])
  const answer = { ...message('answer'), role: 'assistant' as const, content: body }
  const rows = transcriptRows([answer], new Map())
  expect(rows.map(r => r.part?.block.type === 'text' && r.part.block.text)).toEqual(chunks)
  expect(rows.filter(r => r.part?.first)).toHaveLength(1)
  expect(rows.filter(r => r.part?.last)).toHaveLength(1)
  expect(rows.every(r => r.item.content === body)).toBe(true)
  expect(new Set(rows.map(r => r.key)).size).toBe(rows.length)
})
