import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultSettings } from '../src/core/pure-engine'
import { inspectAttachments } from '../src/renderer/components/Chat/attachment-import'
import { comparisonSourcePath } from '../src/renderer/components/Chat/ImageComparison'
import { MarkdownAttachment } from '../src/renderer/components/Chat/MarkdownAttachment'
import { MessageItem } from '../src/renderer/components/Chat/MessageItem'
import { useAppStore } from '../src/renderer/store/useAppStore'
import { renderFullMarkdownToHtml } from '../src/shared/markdown'
import type { AttachmentItem, Session, TimelineItem } from '../src/shared/types'

const initial = useAppStore.getState()
const md: AttachmentItem = {
  id: 'md', name: '说明.MD', path: 'docs/说明.MD', sourcePath: 'docs/说明.MD',
  kind: 'markdown', mimeType: 'text/markdown', markdownText: '# 标题\r\n\r\n**保留格式**'
}
const image: AttachmentItem = {
  id: 'image', kind: 'image', name: 'ref.png', path: 'ref.png', sourcePath: 'ref.png', mimeType: 'image/png'
}
const message: TimelineItem = { id: 'message', role: 'user', mode: 'text', createdAt: 1, content: '', attachments: [md] }

afterEach(() => {
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

function setup(items: TimelineItem[] = []) {
  const session: Session = {
    id: 'chat', workspaceId: 'ws', title: 'Title', folderName: 'chat', kind: 'chat', stage: 'b',
    started: true, hasError: false, unreadDone: false, status: 'active', contextUsedTokens: 0,
    selectedTextModel: 'text', selectedImageModel: 'image', updatedAt: 1, createdAt: 0, items
  }
  const openai = { sendText: vi.fn().mockResolvedValue({ ok: true }), generateImage: vi.fn() }
  const save = vi.fn(async (next: Session) => next)
  const showToast = vi.fn()
  vi.stubGlobal('window', { aritsia: { session: { save }, openai, platform: 'android' } })
  useAppStore.setState({
    settings: createDefaultSettings('storage'), activeSessionId: session.id, sessions: [session],
    composerAttachments: [md], composerMode: 'text', showToast
  })
  return { ...openai, save, showToast }
}

it('imports workspace files, native drops and pathless Markdown files together in the selected order', async () => {
  const inspectFile = vi.fn(async (path: string) => path === md.path ? md : image)
  const getPathForFile = (file: File) => file.name === image.name ? image.path : ''
  vi.stubGlobal('window', { aritsia: { art: { inspectFile }, getPathForFile } })
  const pasted = new File(['\uFEFF' + md.markdownText], 'paste.markdown', { type: 'text/plain' })
  const attachments = await inspectAttachments([md.path, new File([], image.name), 'ignore.txt', pasted], 'zh_CN')
  expect(inspectFile.mock.calls).toEqual([[md.path], [image.path]])
  expect(attachments).toEqual([md, image, expect.objectContaining({
    kind: 'markdown', name: pasted.name, path: '', sourcePath: '', markdownText: md.markdownText
  })])
})

it('rejects oversized clipboard files before reading their content', async () => {
  vi.stubGlobal('window', { aritsia: { getPathForFile: () => '' } })
  const pasted = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'large.md')
  const read = vi.spyOn(pasted, 'arrayBuffer')
  await expect(inspectAttachments([pasted], 'zh_CN')).rejects.toThrow('2 MiB')
  expect(read).not.toHaveBeenCalled()
})

it('offers a read-only preview on both draft and sent Markdown cards without using image URLs', () => {
  setup()
  const draft = renderToStaticMarkup(<MarkdownAttachment attachment={md} locale="en_US" onRemove={vi.fn()} />)
  const sent = renderToStaticMarkup(<MessageItem item={message} compactFooter onContextMenuText={vi.fn()}
    onOpenImageLightbox={vi.fn()} />)
  for (const html of [draft, sent]) {
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain(md.name)
    expect(html).not.toMatch(/<img|标题|docs\//)
  }
  expect(draft).toContain('Remove attachment')
  expect(sent).toContain('预览 Markdown')
})

it('renders formatted attachment previews without loading remote images or creating active links', () => {
  const body = [
    '# Heading', '', '|A|B|', '|---|---|', '|1|2|', '',
    '[![alt](https://example.org/image)](https://example.org/target)',
    '[site](https://example.org)', '', '<img src="https://example.org/tracker">'
  ].join('\n')
  const html = renderFullMarkdownToHtml(body, { localPreview: true })
  expect(html).toMatch(/<h1>Heading/)
  expect(html).toContain('<table>')
  expect(html).toContain('[alt]')
  expect(html).toContain('site')
  expect(html).not.toMatch(/<(img|a)\b/)
  expect(renderFullMarkdownToHtml(body)).toContain('<img src="https://example.org/image"')
})

it('sends an attachment-only turn with its snapshot and keeps it out of the image references', async () => {
  const { sendText, save } = setup()
  await useAppStore.getState().sendTextMessage()
  expect(sendText).toHaveBeenCalledWith(expect.objectContaining({
    history: [expect.objectContaining({ role: 'user', content: '', attachments: [md] })]
  }))
  const saved = save.mock.calls[0][0]
  expect(saved.items[0].attachments).toEqual([md])
  expect(saved.originalSourceAttachments).toBeUndefined()
})

it('retains the draft when image generation is selected and skips Markdown in image comparison and reuse', async () => {
  const mixed = { ...message, id: 'mixed', attachments: [md, image] }
  const { generateImage, showToast } = setup([message, mixed])
  useAppStore.setState({ composerMode: 'image', composerPrompt: 'draw' })
  await useAppStore.getState().sendImageGeneration()
  expect(generateImage).not.toHaveBeenCalled()
  expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Markdown'))
  expect(useAppStore.getState().composerAttachments).toEqual([md])
  expect(comparisonSourcePath(message)).toBeUndefined()
  expect(comparisonSourcePath(mixed)).toBe(image.path)
  useAppStore.getState().clearAttachments()
  useAppStore.getState().referenceOriginalImages('chat')
  expect(useAppStore.getState().composerAttachments.map(att => att.path)).toEqual([image.path])
})
