import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { GeneratedImageItem, TimelineItem } from '../src/shared/types'
import { collectAlbum, layerLabel } from '../src/renderer/components/Chat/image-album'
import { GeneratedImageAlbum } from '../src/renderer/components/Chat/GeneratedImageAlbum'
import { GeneratedImageCard } from '../src/renderer/components/Chat/GeneratedImageCard'

afterEach(() => vi.unstubAllGlobals())

function card(images: GeneratedImageItem[], platform = 'win32', error?: string) {
  vi.stubGlobal('window', { aritsia: { platform, art: {}, toFileUrl: (path: string) => 'local/' + path } })
  const item: TimelineItem = { id: 'result', role: 'image_result', mode: 'image', content: '', createdAt: 0, images, error }
  const { entries } = collectAlbum([item])
  return renderToStaticMarkup(
    <>
      <GeneratedImageAlbum entries={entries} workspaceId="demo" locale="zh_CN" />
      <GeneratedImageCard entry={entries[0]} workspaceId="demo" imageEvents={{}} close={vi.fn()} onOpenLightbox={vi.fn()} />
    </>
  )
}

it.each(['win32', 'android'])('offers the SVG download but only renders the preview on %s', (platform) => {
  const html = card([{ id: 'a', path: 'composite.png', layeredSvgPath: 'gen_original.svg' }], platform)
  expect(html).toContain('另存分层 SVG')
  expect(html).toContain('src="local/composite.png"')
  expect(html).not.toContain('gen_original.svg')
})

it('distinguishes an ordinary image from missing layers and missing SVGs', () => {
  const image = { id: 'a', path: 'single.png' }
  expect(card([image])).not.toContain('分层 SVG')
  const missing = card([{ ...image, layeredSvgMissing: true }])
  expect(missing).toContain('仅返回了合成预览')
  expect(missing).not.toContain('另存分层 SVG')
  expect(card([{ ...image, geminiLayer: { groupId: 'one', index: 0, count: 1 } }])).toContain('未拆分图层')
})

it('labels PNG layers in output order and restarts numbering for the next set', () => {
  const images = ['a', 'b'].flatMap((groupId) => [0, 1, 2].map((index) => ({
    id: groupId + index, path: groupId + index + '.png', geminiLayer: { groupId, index, count: 3 }
  })))
  expect(card(images)).toContain('第 1 组 · 图层 1/3 · 从底层到顶层')
  const { entries } = collectAlbum([{ id: 'layers', role: 'image_result', mode: 'image', content: '', createdAt: 0, images }])
  expect(layerLabel(entries[3], 'zh_CN')).toBe('第 2 组 · 图层 1/3')
  expect(layerLabel(entries[5], 'zh_CN')).toBe('第 2 组 · 图层 3/3')
})

it('renders the saved file, original error and receipt together on a partial failure', () => {
  const html = card([{ id: 'a', path: 'retained.png', receipt: {
    model: 'gpt-image-1', requestId: 'req', attempt: 2, stage: 'preview', event: 'image_edit.partial_image',
    index: 1, receivedAt: 1000, outcome: 'failed'
  } }], 'android', 'HTTP 504')
  expect(html).toContain('src="local/retained.png"')
  expect(html).toContain('HTTP 504')
  expect(html).toContain('第 2 次请求')
  expect(html).toContain('预览帧 1')
  expect(html).toContain('image_edit.partial_image')
})
