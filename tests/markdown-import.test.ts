import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createArt } from '../src/core/android/art'
import { createHost } from '../src/core/android/host'
import { checkMarkdownSize, makeMarkdownAttachment } from '../src/core/markdown-file'
import { createDefaultSettings } from '../src/core/pure-engine'
import { registerDesktopHandlers } from '../src/main/ipc/desktop'
import { registerInspectionHandlers } from '../src/main/ipc/inspection'
import { scanWorkspacePage } from '../src/main/workspace-file-page'
import { SUPPORTED_MARKDOWN_EXTENSIONS, isMarkdownFile } from '../src/shared/models'
import type { AttachmentItem } from '../src/shared/types'

const { handlers, open } = vi.hoisted(() => ({
  handlers: new Map<string, (ev: unknown, path?: string) => Promise<AttachmentItem | string[]>>(),
  open: vi.fn()
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, callback: Parameters<typeof handlers.set>[1]) => handlers.set(key, callback) },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: open }
}))

afterEach(() => {
  handlers.clear()
  vi.unstubAllGlobals()
})

const text = '# 项目草案 📘\r\n\r\n~~~ts\r\n\tconst value = "<div>"  \r\n~~~\r\n'
const filename = '第一章 分镜.MD'

it('selects and reads Markdown in the desktop picker and workspace without image or Office processing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aritsia-markdown-'))
  const path = join(root, filename)
  try {
    writeFileSync(path, '\ufeff' + text)
    const settings = createDefaultSettings(root)
    registerDesktopHandlers()
    registerInspectionHandlers({ storage: { getSettings: () => settings }, python: {} } as Parameters<typeof registerInspectionHandlers>[0])
    open.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
    expect(await handlers.get('dialog:pickArtFiles')!(null, root)).toEqual([path])
    const filters = open.mock.calls[0][1].filters
    for (const extension of SUPPORTED_MARKDOWN_EXTENSIONS) {
      expect(filters[0].extensions).toContain(extension.slice(1))
      expect(isMarkdownFile('report' + extension.toUpperCase())).toBe(true)
    }
    expect(isMarkdownFile('report.md.exe')).toBe(false)
    const page = await scanWorkspacePage([root], { offset: 0, limit: 8, query: '' }, new AbortController().signal)
    expect(page.files.map(file => file.name)).toEqual([filename])
    const result = await handlers.get('art:inspectFile')!(null, path)
    writeFileSync(path, 'changed after selection')
    expect(result).toMatchObject({ kind: 'markdown', name: filename, mimeType: 'text/markdown',
      path, sourcePath: path, markdownText: text })
    writeFileSync(path, Buffer.alloc(2 * 1024 * 1024 + 1))
    await expect(handlers.get('art:inspectFile')!(null, path)).rejects.toThrow('2 MiB')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('imports UTF-16 Markdown through the Android picker and native bridge, including cold-start shares', async () => {
  const path = '/data/app/aritsia/imports/markdown_123/' + filename
  const bytes = Buffer.from('\ufeff' + text, 'utf16le').swap16()
  const methods: string[] = []
  let size = bytes.length
  const invoke = (id: string, method: string, encoded: string) => {
    methods.push(method)
    const args = JSON.parse(encoded)
    let result
    if (method === 'dialog.pickFiles') {
      expect(args.mimeTypes).toEqual(expect.arrayContaining(['text/markdown', 'text/x-markdown', 'text/plain']))
      result = [path]
    } else {
      expect(args.path).toBe(path)
      if (method === 'fs.fileSize') result = size
      else if (method === 'fs.readBase64') result = bytes.toString('base64')
      else throw new Error('Unexpected bridge call ' + method)
    }
    window.__aritsiaNativeResolve!(id, true, JSON.stringify(result))
  }
  vi.stubGlobal('window', { AritsiaNative: { invoke } })
  const host = createHost()
  window.__aritsiaNativeEvent!('native:sharedFiles', JSON.stringify([path]))
  const files = vi.fn()
  host.window.onSharedFiles(files)()
  expect(files).toHaveBeenCalledWith([path])
  expect(await host.dialog.pickArtFiles()).toEqual([path])
  const art = createArt(vi.fn(), async () => createDefaultSettings('/test'))
  expect(await art.inspectFile(path)).toMatchObject({ name: filename, kind: 'markdown', markdownText: text })
  size = 2 * 1024 * 1024 + 1
  await expect(art.inspectFile(path)).rejects.toThrow('2 MiB')
  expect(methods).toEqual(['dialog.pickFiles', 'fs.fileSize', 'fs.readBase64', 'fs.fileSize'])
})

it('preserves Markdown source and rejects binary or malformed text without substitutions', () => {
  const read = (bytes: Uint8Array) => makeMarkdownAttachment('id', filename, '', bytes, 'en_US').markdownText
  expect(read(Buffer.from(text))).toEqual(text)
  expect(read(Buffer.from('\ufeff' + text, 'utf16le'))).toEqual(text)
  expect(() => read(Buffer.from([0xff, 0xfe, 0x1f]))).toThrow('UTF-16')
  expect(() => read(Buffer.from([0xc3, 0x28]))).toThrow('UTF-8')
  expect(() => read(Buffer.from([0x61, 0, 0x62]))).toThrow('binary')
  expect(() => checkMarkdownSize(2 * 1024 * 1024, 'zh_CN')).not.toThrow()
  expect(() => read(new Uint8Array(2 * 1024 * 1024 + 1))).toThrow('2 MiB')
})
