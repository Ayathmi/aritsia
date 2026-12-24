import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDefaultSettings } from '../src/core/pure-engine'
import { MessageItem } from '../src/renderer/components/Chat/MessageItem'
import { GeneratedImageAlbum } from '../src/renderer/components/Chat/GeneratedImageAlbum'
import { collectAlbum } from '../src/renderer/components/Chat/image-album'
import type { TimelineItem, ToolCallRecord } from '../src/shared/types'

const state = { settings: createDefaultSettings(''), queuedDecisions: [] as string[] }
vi.mock('../src/renderer/store/useAppStore', () => ({
  useAppStore: (selector: (data: typeof state) => unknown) => selector(state)
}))
vi.mock('../src/renderer/components/Chat/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div>{text}</div>
}))

beforeEach(() => {
  state.settings = createDefaultSettings('')
  vi.stubGlobal('window', { aritsia: { platform: 'android', toFileUrl: (path: string) => path } })
})
afterEach(() => vi.unstubAllGlobals())

function renderMessage(fields: Partial<TimelineItem>) {
  const item: TimelineItem = { id: 'msg', role: 'assistant', mode: 'text', createdAt: 1, content: '', ...fields }
  const { entries } = collectAlbum([item])
  return renderToStaticMarkup(<>
    <MessageItem item={item} compactFooter onContextMenuText={vi.fn()} onOpenImageLightbox={vi.fn()} />
    {!!entries.length && <GeneratedImageAlbum entries={entries} workspaceId="w"
      locale={state.settings.locale} onOpenLightbox={vi.fn()} />}
  </>)
}

const toolCall: ToolCallRecord = {
  id: 'tc', name: 'read_file', argsSummary: 'file args', status: 'completed',
  previewImages: ['tool-preview.png'], outputLog: 'file output'
}

it('collapses live reasoning and tool previews without hiding replies, generated images or pending approvals', () => {
  expect(state.settings.expandMessageDetails).toBe(false)
  const html = renderMessage({
    isStreaming: true,
    blocks: [
      { type: 'reasoning', id: 'r', text: 'private reasoning', active: true },
      { type: 'tool', id: 't', toolCall },
      { type: 'text', id: 'reply', text: 'visible answer' },
      { type: 'ask', id: 'q', ask: {
        askId: 'ask', kind: 'confirmation', options: ['Allow', 'Deny'],
        createdAt: 2, status: 'pending', question: 'confirm action'
      } }
    ],
    images: [{ id: 'result', path: 'generated.png' }]
  })
  expect(html.match(/aria-expanded="false"/g)).toHaveLength(2)
  expect(html).not.toMatch(/private reasoning|tool-preview.png|file args|file output/)
  for (const content of ['visible answer', 'confirm action', 'generated.png']) expect(html).toContain(content)
})

it('honors the preference for old messages and compression checkpoints', () => {
  const message = { reasoning: 'past reasoning', toolCalls: [toolCall] }
  const checkpoint: Partial<TimelineItem> = {
    role: 'system', compactionSummary: {
      beforeItemId: 'msg', compactedCount: 2, estimatedSavedTokens: 40, summary: 'context summary'
    }
  }
  delete state.settings.expandMessageDetails
  expect(renderMessage(message)).not.toMatch(/past reasoning|file output/)
  expect(renderMessage(checkpoint)).not.toContain('context summary')
  state.settings.expandMessageDetails = true
  const html = renderMessage(message)
  expect(html.match(/aria-expanded="true"/g)).toHaveLength(2)
  for (const content of ['past reasoning', 'file output', 'tool-preview.png']) expect(html).toContain(content)
  expect(renderMessage(checkpoint)).toContain('context summary')
})
