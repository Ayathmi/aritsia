import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { AssistantContentBlock, TimelineItem } from '../src/shared/types'
import { MessageItem } from '../src/renderer/components/Chat/MessageItem'
import { VirtualTranscript } from '../src/renderer/components/Chat/VirtualTranscript'
import {
  assistantBlocks, readingPosition, readingTop, transcriptRows, transcriptWindow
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
