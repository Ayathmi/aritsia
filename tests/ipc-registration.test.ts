import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { registerIpcHandlers } from '../src/main/ipc'
import { runWithTextFailover } from '../src/main/ipc/text-routing'
import { createDefaultSettings } from '../src/main/storage'
import { aritsiaApi } from '../src/preload'

const { handle, invoke } = vi.hoisted(() => ({ handle: vi.fn(), invoke: vi.fn() }))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcMain: { handle },
  ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() }
}))

it('registers every request exposed by the desktop preload exactly once', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-ipc-'))
  try {
    const storage = {
      getStorageRoot: () => root,
      getAuditLogPath: () => path.join(root, 'audit.jsonl'),
      getCacheDir: () => root,
      getSettings: () => createDefaultSettings(root)
    }
    type Services = Parameters<typeof registerIpcHandlers>
    registerIpcHandlers(
      storage as Services[0], {} as Services[1], {} as Services[2],
      {} as Services[3], {} as Services[4], vi.fn()
    )
    // Exercise the actual wrappers against a mock renderer. Event subscriptions
    // use on/removeListener, so they do not contribute to the request list.
    for (const group of Object.values(aritsiaApi)) {
      if (typeof group !== 'object') continue
      for (const method of Object.values(group)) {
        if (typeof method === 'function') method()
      }
    }
    const channels = handle.mock.calls.map(([name]) => name)
    expect(new Set(channels).size).toBe(channels.length)
    expect(channels.sort()).toEqual(invoke.mock.calls.map(([name]) => name).sort())
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

const request = { providerId: 'primary', model: 'a' }
const routing = {
  failoverTextList: [request, { model: ' ' }, { providerId: 'backup', model: 'b' }],
  failoverText: { providerId: 'last', model: 'c' }
}

it('tries the ordered backups once before the legacy text route', async () => {
  const attempt = vi.fn()
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockRejectedValueOnce(new Error('busy'))
    .mockResolvedValueOnce({ text: 'ok' })
  await expect(runWithTextFailover(request, routing, attempt)).resolves.toEqual({ text: 'ok' })
  expect(attempt.mock.calls).toEqual([['primary', 'a'], ['backup', 'b'], ['last', 'c']])
})

it('does not replay a turn that has progressed on a backup provider', async () => {
  const failure = Object.assign(new Error('interrupted'), { textTurnHasProgress: true })
  const attempt = vi.fn().mockRejectedValueOnce(new Error('busy')).mockRejectedValueOnce(failure)
  await expect(runWithTextFailover(request, routing, attempt)).rejects.toBe(failure)
  expect(attempt).toHaveBeenCalledTimes(2)
})

