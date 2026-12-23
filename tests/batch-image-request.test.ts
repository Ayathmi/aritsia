import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { GenerateImageRequest } from '../src/shared/bridge-types'
import { registerIpcHandlers } from '../src/main/ipc'
import { createDefaultSettings } from '../src/main/storage'
import { runImageGenerationWithRetry } from '../src/main/openai-service'

type IpcHandler = (event: unknown, payload: GenerateImageRequest | string) => unknown

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>() }))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  ipcMain: { handle: (channel: string, handler: IpcHandler) => handlers.set(channel, handler) },
  shell: {}
}))

vi.mock('../src/main/openai-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/openai-service')>(),
  runImageGenerationWithRetry: vi.fn()
}))

it('removes just the interrupted batch request output directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-batch-test-'))
  try {
    const settings = createDefaultSettings(root)
    const storage = {
      getStorageRoot: () => root,
      getCacheDir: () => root,
      getSettings: () => settings,
      getWorkspace: () => null
    }
    const agents = {
      markAgentRunning: vi.fn(),
      unmarkAgentRunning: vi.fn(),
      appendTraceEvent: vi.fn()
    }
    registerIpcHandlers(
      storage as unknown as Parameters<typeof registerIpcHandlers>[0],
      { record: vi.fn() } as unknown as Parameters<typeof registerIpcHandlers>[1],
      { call: async () => ({ width: 64, height: 64 }) } as unknown as Parameters<typeof registerIpcHandlers>[2],
      {} as Parameters<typeof registerIpcHandlers>[3],
      agents as unknown as Parameters<typeof registerIpcHandlers>[4],
      vi.fn(),
      { recordNetwork: vi.fn() } as unknown as Parameters<typeof registerIpcHandlers>[6]
    )

    let completedImage = ''
    let interruptedDirectory = ''
    vi.mocked(runImageGenerationWithRetry)
      .mockImplementationOnce(async ({ generatedDir }) => {
        completedImage = path.join(generatedDir, 'completed.png')
        fs.writeFileSync(completedImage, 'complete')
        return [{ id: 'completed', path: completedImage }]
      })
      .mockImplementationOnce(({ generatedDir, signal }) => {
        interruptedDirectory = generatedDir
        fs.writeFileSync(path.join(generatedDir, 'partial.png'), 'partial')
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })

    const request: GenerateImageRequest = {
      requestId: 'completed', itemId: 'one', workspaceId: 'w', sessionId: 's', purpose: 'batch',
      params: { model: 'test', prompt: 'test', size: 'auto', quality: 'auto', background: 'auto', n: 1, attachments: [] }
    }
    const generate = handlers.get('openai:generateImage')!
    expect(await generate(null, request)).toMatchObject({ ok: true })
    const interrupted = generate(null, { ...request, requestId: 'interrupted', itemId: 'two' })
    expect(fs.existsSync(path.join(interruptedDirectory, 'partial.png'))).toBe(true)
    expect(handlers.get('openai:abort')!(null, 'interrupted')).toBe(true)
    expect(await interrupted).toEqual({ ok: false, error: 'ABORTED' })
    expect(fs.existsSync(interruptedDirectory)).toBe(false)
    // An abort after a result is saved (while reading dimensions) must not delete that file.
    let retained = ''
    vi.mocked(runImageGenerationWithRetry).mockImplementationOnce(async ({ generatedDir }) => {
      retained = path.join(generatedDir, 'final.png')
      fs.writeFileSync(retained, 'saved')
      handlers.get('openai:abort')!(null, 'late-abort')
      return [{ id: 'saved', path: retained }]
    })
    const kept = await generate(null, { ...request, requestId: 'late-abort', itemId: 'three' })
    expect(kept).toMatchObject({ ok: false, error: 'ABORTED', images: [{ path: retained }] })
    expect(fs.readFileSync(retained, 'utf8')).toBe('saved')
    expect(fs.readFileSync(completedImage, 'utf8')).toBe('complete')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
