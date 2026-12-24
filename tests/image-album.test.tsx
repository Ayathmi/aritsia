import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GeneratedImageItem, Session, TimelineItem } from '../src/shared/types'
import { createDefaultSettings } from '../src/core/pure-engine'
import { useAppStore } from '../src/renderer/store/useAppStore'
import { albumDestination, albumKeyStep, albumSwipeStep, collectAlbum, imageAttachment } from '../src/renderer/components/Chat/image-album'
import { GeneratedImageAlbum } from '../src/renderer/components/Chat/GeneratedImageAlbum'
import { EmptyImageResult, GeneratedImageCard } from '../src/renderer/components/Chat/GeneratedImageCard'
import { AlbumImageActions } from '../src/renderer/components/Chat/AlbumImageActions'

const initialState = useAppStore.getState()
const image = (id: string): GeneratedImageItem => ({ id, path: id + '.png', revisedPrompt: 'adjusted ' + id })
const result = (id: string, images: GeneratedImageItem[]): TimelineItem => ({
  id, role: 'image_result', mode: 'image', createdAt: 1, images, content: 'original ' + id, model: 'gpt-image-1',
  imageParams: { model: 'gpt-image-1', prompt: 'original ' + id, negativePrompt: 'negative ' + id,
    n: images.length, size: 'auto', quality: 'auto', background: 'auto', attachments: [] }
})
const user: TimelineItem = { id: 'u', role: 'user', mode: 'text', createdAt: 0, content: 'text request' }
const assistant: TimelineItem = { id: 'a', role: 'assistant', mode: 'text', createdAt: 1, content: 'reply' }

beforeEach(() => vi.stubGlobal('window', { aritsia: {
  platform: 'android', toFileUrl: (path: string) => 'local/' + path, art: { shareImage: vi.fn() }
} }))
afterEach(() => {
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
})

it('keeps a long image history in a single lazy thumbnail row with no prompt or full image before selection', () => {
  const history = Array.from({ length: 200 }, (_, i) => result(String(i), [image(String(i))]))
  const { entries, messages } = collectAlbum([user, assistant, ...history])
  expect(messages).toEqual([user, assistant])
  const html = renderToStaticMarkup(<GeneratedImageAlbum entries={entries} workspaceId="w" locale="zh_CN" />)
  expect(html).toContain('overflow-x-auto')
  expect(html).toContain('data-no-sidebar-swipe="true"')
  expect(html.match(/loading="lazy"/g)).toHaveLength(200)
  expect(html).not.toMatch(/original|negative|adjusted|role="dialog"/)
  const detail = renderToStaticMarkup(
    <GeneratedImageCard entry={entries[73]} workspaceId="w" imageEvents={{}} close={vi.fn()} onOpenLightbox={vi.fn()} />
  )
  expect(detail).toContain('local/73.png')
  expect(detail).toContain('original 73')
  expect(detail).toContain('negative 73')
  expect(detail).toContain('adjusted 73')
  expect(detail).not.toContain('local/72.png')
})

it('advances only on deliberate horizontal swipes', () => {
  expect(albumSwipeStep(-100, 16)).toBe(1)
  expect(albumSwipeStep(100, -10)).toBe(-1)
  expect(albumSwipeStep(24, 0)).toBe(0)
  expect(albumSwipeStep(-79, -180)).toBe(0)
  expect(albumSwipeStep(100, 80)).toBe(0)
})

it('leaves text selection, modified arrow shortcuts and vertical scrolling to the focused control', () => {
  const key = { key: 'ArrowLeft', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }
  expect(albumKeyStep(key)).toBe(-1)
  expect(albumKeyStep({ ...key, key: 'ArrowRight' })).toBe(1)
  expect(albumKeyStep({ ...key, key: 'ArrowDown' })).toBe(0)
  for (const flag of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) expect(albumKeyStep({ ...key, [flag]: true })).toBe(0)
})

it('deduplicates concurrent previews, tool previews, queued and finalized files with the right prompt', () => {
  const preview = image('one')
  const saved = { ...preview, id: 'final-id', width: 100 }
  const live = {
    ...assistant, images: [image('inline')], liveImages: [preview, image('two')],
    toolCalls: [{ name: 'generate_image', id: 'generate', argsSummary: 'args', status: 'completed' as const,
      previewImages: ['one.png'] }]
  }
  const finished = result('tool', [saved])
  const queued = collectAlbum([user, live], [finished])
  const committed = collectAlbum([user, live, finished])
  expect(queued).toEqual(committed)
  expect(queued.entries.map(entry => entry.image.path)).toEqual(['inline.png', 'one.png', 'two.png'])
  expect(queued.entries[1]).toMatchObject({ item: finished, image: saved, prompt: 'original tool' })
  expect(queued.entries[0].prompt).toBe(user.content)
  expect(queued.messages).toEqual([user, live])
})

it('resolves only linked images for a subagent and keeps unrelated tool previews out of the gallery', () => {
  const child = {
    ...assistant, toolCalls: [
      { id: 'tool-a', name: 'generate_image', status: 'completed' as const, argsSummary: '', previewImages: ['own.png'] },
      { id: 'tool-b', name: 'inspect_art_file', status: 'completed' as const, argsSummary: '', previewImages: ['inspection.png'] }
    ]
  }
  const own = result('own', [image('own')])
  const other = result('other', [image('other')])
  const { entries } = collectAlbum([child], [own], [other])
  expect(entries).toHaveLength(1)
  expect(entries[0].item).toBe(own)
})

it('keeps empty failures actionable even if no thumbnail was received', () => {
  const failed = { ...result('failed', []), error: 'HTTP 503' }
  const { messages, entries } = collectAlbum([failed])
  expect(entries).toEqual([])
  const html = renderToStaticMarkup(<EmptyImageResult item={messages[0]} locale="en_US" />)
  expect(html).toContain('HTTP 503')
  expect(html).toContain('Retry Image')
  expect(html).toContain('<details>')
})

it('routes instant agent attachments and all child retries to the main chat', () => {
  const openMain = vi.fn()
  const instant = albumDestination('instant', openMain)
  const child = albumDestination('continuable', openMain)
  const root = albumDestination(undefined, openMain)
  expect(instant.attachToMain).toBe(openMain)
  expect(child.attachToMain).toBeUndefined()
  expect(root.attachToMain).toBeUndefined()
  expect(instant.generateInMain).toBe(openMain)
  expect(child.generateInMain).toBe(openMain)
  expect(root.generateInMain).toBeUndefined()
  const { entries } = collectAlbum([result('from-child', [image('own')])])
  const html = renderToStaticMarkup(
    <AlbumImageActions workspaceId="w" entry={entries[0]} locale="en_US" dismissMenu={vi.fn()}
      attachToMain={instant.attachToMain} />
  )
  expect(html).toContain('Attach to main chat')
  expect(html).not.toContain('Attach to chat')
})

it('keeps manual prompts out of the timeline before, during and after generation and on retry', async () => {
  vi.stubGlobal('window', { aritsia: { session: { save: vi.fn() }, openai: { generateImage: vi.fn() } } })
  const session: Session = {
    id: 's', workspaceId: 'w', kind: 'chat', title: 'Art', folderName: 'art', status: 'active',
    stage: 'b', started: true, unreadDone: false, hasError: false, createdAt: 0, updatedAt: 0,
    selectedTextModel: 'text', selectedImageModel: 'image', contextUsedTokens: 0, items: [user]
  }
  const prompt = 'draw a cat'
  useAppStore.setState({ activeSessionId: 's', sessions: [session], settings: createDefaultSettings('storage'),
    composerMode: 'image', composerPrompt: prompt })
  const readAlbum = () => {
    const { sessions, timelineQueues } = useAppStore.getState()
    return collectAlbum(sessions[0].items, timelineQueues.s?.pendingImages)
  }
  const { sendImageGeneration, handleImageEvent, retryImageResult } = useAppStore.getState()
  await sendImageGeneration()
  expect(readAlbum()).toEqual({ messages: [user], entries: [] })
  const { itemId, requestId } = useAppStore.getState().activeImageTasks.s
  const evt = { itemId, requestId, sessionId: 's', images: [image('cat')] }
  handleImageEvent({ ...evt, type: 'partial_image' })
  expect(readAlbum().entries.map(e => e.prompt)).toEqual([prompt])
  expect(readAlbum().messages).toEqual([user])
  handleImageEvent({ ...evt, type: 'done' })
  expect(readAlbum().entries.map(e => e.prompt)).toEqual([prompt])
  expect(readAlbum().messages).toEqual([user])
  await retryImageResult(readAlbum().entries[0].item, 'f')
  expect(readAlbum().messages).toEqual([user])
  expect(useAppStore.getState().activeImageTasks.s.params.prompt).toBe(prompt)
})

it('includes image actions for the context menu, including mobile sharing, and preserves attachment metadata', () => {
  const selected = { id: 'art', path: 'C:\\art\\frame.jpeg', width: 512, height: 768 }
  const { entries } = collectAlbum([result('r', [selected])])
  const html = renderToStaticMarkup(<AlbumImageActions workspaceId="w" entry={entries[0]} locale="en_US" dismissMenu={vi.fn()} />)
  for (const label of ['Save as', 'Copy image', 'Copy prompt', 'Attach to chat', 'Share image']) expect(html).toContain(label)
  expect(html.match(/role="menuitem"/g)).toHaveLength(5)
  expect(imageAttachment(selected)).toMatchObject({
    name: 'frame.jpeg', mimeType: 'image/jpeg', kind: 'image', sourcePath: selected.path, path: selected.path,
    width: 512, height: 768
  })
})
