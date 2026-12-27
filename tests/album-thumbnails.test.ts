import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { createHost } from '../src/core/android/host'
import { aritsiaApi } from '../src/preload'
import { localAssetHandler } from '../src/main/local-assets'
import { PythonRuntimeManager } from '../src/main/python-runtime'

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  net: { fetch: async (url: string) => new Response(fileURLToPath(url)) }
}))

it.each(['desktop', 'android'])('separates thumbnail requests from originals on %s', platform => {
  const host = platform === 'desktop' ? aritsiaApi : createHost()
  const filename = '/storage/generated/画布 #3&thumbnail=1.png'
  const original = new URL(host.toFileUrl(filename))
  const preview = new URL(host.toFileUrl(filename, 'thumbnail'))
  expect(preview.searchParams.get('path')).toBe(filename)
  expect(preview.searchParams.get('thumbnail')).toBe('1')
  expect(original.searchParams.get('path')).toBe(filename)
  expect(original.searchParams.has('thumbnail')).toBe(false)
})

it('serves small transparent tiles, reuses cached files and keeps the original untouched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-tiles-'))
  const worker = new PythonRuntimeManager()
  const handler = localAssetHandler({ getStorageRoot: () => root }, worker)
  const request = (file: string) => handler(new Request(aritsiaApi.toFileUrl(file, 'thumbnail')))
  try {
    const outside = path.join(root, 'outside', 'sample.png')
    fs.mkdirSync(path.dirname(outside))
    fs.writeFileSync(outside, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGMMaFrFwMDAxAAGABGgAYC2ZXPWAAAAAElFTkSuQmCC', 'base64'))
    const generated = path.join(root, 'generated', '画布 #3')
    const { canvasPath } = await worker.call<{ canvasPath: string }>('prepare_outpaint_canvas', {
      source_image_path: outside, output_dir: generated, pad_right: 2046, pad_bottom: 1022
    })
    const before = fs.readFileSync(canvasPath)
    const thumbnail = await (await request(canvasPath)).text()
    expect(path.dirname(thumbnail)).toEqual(fs.realpathSync.native(path.join(root, 'cache', 'album-thumbnails')))
    expect(await worker.call('inspect_image', { file_path: thumbnail })).toMatchObject({
      width: 256, height: 128, hasTransparentPixels: true
    })
    const modified = fs.statSync(thumbnail).mtimeMs
    expect(await (await request(canvasPath)).text()).toBe(thumbnail)
    expect(fs.statSync(thumbnail).mtimeMs).toBe(modified)
    expect(await (await handler(new Request(aritsiaApi.toFileUrl(canvasPath)))).text()).toBe(canvasPath)
    expect(fs.readFileSync(canvasPath)).toEqual(before)
    fs.copyFileSync(outside, canvasPath)
    const replacement = await (await request(canvasPath)).text()
    expect(replacement).not.toBe(thumbnail)
    expect(await worker.call('inspect_image', { file_path: replacement })).toMatchObject({ width: 2, height: 2 })
    expect((await request(outside)).status).toBe(403)
    const alias = path.join(generated, 'alias')
    fs.symlinkSync(path.dirname(outside), alias, 'junction')
    expect((await request(path.join(alias, 'sample.png'))).status).toBe(404)
  } finally {
    worker.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
