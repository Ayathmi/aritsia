import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createArt } from '../src/core/android/art'
import { registerExportHandlers } from '../src/main/ipc/export'

const { handle, save } = vi.hoisted(() => ({ handle: vi.fn(), save: vi.fn() }))
vi.mock('electron', () => ({
  ipcMain: { handle },
  dialog: { showSaveDialog: save },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({ isDestroyed: () => false }) }
}))
afterEach(() => vi.unstubAllGlobals())

it('exports the original SVG bytes and rejects files outside the generated directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-svg-'))
  try {
    const generated = path.join(root, 'generated')
    fs.mkdirSync(generated)
    const source = path.join(generated, 'gen_123_ab.svg')
    const output = path.join(root, 'design.svg')
    const data = '<svg xmlns="http://www.w3.org/2000/svg"><text>可编辑</text></svg>'
    fs.writeFileSync(source, data)
    registerExportHandlers({
      storage: { getWorkspace: () => ({ primaryFolder: root }), getWorkspaceGeneratedDir: () => generated }
    } as unknown as Parameters<typeof registerExportHandlers>[0])
    const exportSvg = handle.mock.calls.find(([name]) => name === 'art:exportLayeredSvg')![1]
    const run = (svgPath: string) =>
      exportSvg({ senderFrame: { url: 'file:///index.html' } }, { workspaceId: 'demo', svgPath })
    await expect(run(path.join(root, 'gen_other.svg'))).rejects.toThrow('generated SVG')
    await expect(run(path.join(generated, 'gen_preview.png'))).rejects.toThrow('generated SVG')
    expect(save).not.toHaveBeenCalled()
    save.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false, filePath: output })
    await expect(run(source)).resolves.toEqual({ canceled: true })
    await expect(run(source)).resolves.toEqual({ canceled: false, outputPath: output })
    expect(fs.readFileSync(output, 'utf8')).toBe(data)

    const outside = path.join(root, 'other')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'gen_elsewhere.svg'), 'outside')
    const alias = path.join(generated, 'batch-test')
    fs.symlinkSync(outside, alias, process.platform === 'win32' ? 'junction' : 'dir')
    save.mockResolvedValueOnce({ canceled: false, filePath: output })
    await expect(run(path.join(alias, 'gen_elsewhere.svg'))).rejects.toThrow('SVG link')
    expect(fs.readFileSync(output, 'utf8')).toBe(data)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it('passes an SVG to the Android document picker without PNG conversion', async () => {
  const source = '/files/generated/demo/gen_123_ab.svg'
  const invoke = vi.fn((id: string) => window.__aritsiaNativeResolve!(id, true, '{"canceled":false}'))
  vi.stubGlobal('window', { AritsiaNative: { invoke } })
  const art = createArt(async () => ({
    storageRoot: '/files', generatedDir: '/files/generated', cacheDir: '/cache',
    psdLayerCacheDir: '/cache/psd', apiLevel: 34, deviceModel: 'test'
  }), vi.fn())
  const run = (svgPath: string) => art.exportLayeredSvg({ workspaceId: 'demo', svgPath })
  await expect(run('/files/generated/other/gen_123_ab.svg')).rejects.toThrow('generated SVG')
  await expect(run('/files/generated/demo/../gen_123_ab.svg')).rejects.toThrow('generated SVG')
  await expect(run(source)).resolves.toEqual({ canceled: false })
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledWith(expect.any(String), 'dialog.saveFile', JSON.stringify({
    sourcePath: source, suggestedName: 'gen_123_ab.svg', mimeType: 'image/svg+xml'
  }))
})
