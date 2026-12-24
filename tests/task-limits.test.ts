import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AndroidAuditStore } from '../src/core/android-audit'
import { createSettingsStore } from '../src/core/android/settings'
import { createDefaultSettings } from '../src/core/pure-engine'
import { StorageManager } from '../src/main/storage'
import { evaluateToolAuthorization } from '../src/shared/capability-policy'
import { importSafeConfigTemplate, stripSecretsForExport } from '../src/shared/safe-config'
import { desktopBudgetFromDisk, taskLimits } from '../src/shared/task-limits'

const getPath = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ app: { getPath }, safeStorage: undefined }))
afterEach(() => vi.unstubAllGlobals())

const legacy = { maxToolCallsPerTask: 30, maxImagesPerTask: 10 }
const request = {
  controlMode: 'auto_generate' as const, toolName: 'generate_image', allowedBuiltInTools: ['generate_image'],
  isMcpTool: false, toolCallsThisTurn: 230, generatedImagesThisTurn: 200
}

describe('optional per-task budgets', () => {
  it('removes only the exact old global defaults, leaving partial and customized budgets in place', () => {
    expect(desktopBudgetFromDisk({ budgetLimits: legacy })).toBeUndefined()
    expect(desktopBudgetFromDisk({ budgetLimits: legacy, budgetLimitsVersion: 1 })).toEqual(legacy)
    for (const budgetLimits of [
      { ...legacy, maxImagesPerTask: 25 }, { ...legacy, maxCostPerSession: 50 },
      { maxToolCallsPerTask: 30 }, { maxImagesPerTask: 10 }
    ]) expect(desktopBudgetFromDisk({ budgetLimits })).toEqual(budgetLimits)
  })

  it('migrates existing desktop configs and retains intentional 30/10 limits across restart', () => {
    const root = mkdtempSync(join(tmpdir(), 'aritsia-budgets-'))
    try {
      getPath.mockReturnValue(root)
      writeFileSync(join(root, 'bootstrap.json'), JSON.stringify({ storageRoot: root }))
      writeFileSync(join(root, 'config.json'), JSON.stringify({ budgetLimits: legacy }))
      const storage = new StorageManager()
      expect(storage.getSettings().budgetLimits).toBeUndefined()
      storage.updateSettings({ budgetLimits: { maxToolCallsPerTask: 30 } })
      storage.updateSettings({ budgetLimits: { maxImagesPerTask: 10 } })
      expect(new StorageManager().getSettings().budgetLimits).toEqual(legacy)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('saves independent Android limits and clears a single limit without affecting the other', async () => {
    const files = new Map<string, string>()
    vi.stubGlobal('window', {
      AritsiaNative: { invoke(id: string, method: string, raw: string) {
        const { path, content } = JSON.parse(raw)
        queueMicrotask(() => {
          if (method === 'fs.writeText') files.set(path, content)
          const data = method === 'fs.readText' ? files.get(path) ?? null : true
          window.__aritsiaNativeResolve!(id, true, JSON.stringify(data))
        })
      } }
    })
    const open = () => createSettingsStore(async () => ({
      storageRoot: '/app', cacheDir: '/cache', generatedDir: '/gen', psdLayerCacheDir: '/layers', apiLevel: 35, deviceModel: 'test'
    }), new AndroidAuditStore(async () => '/app')).settings
    const settings = open()
    expect((await settings.get()).budgetLimits).toBeUndefined()
    await Promise.all([
      settings.update({ budgetLimits: { maxToolCallsPerTask: 30 } }),
      settings.update({ budgetLimits: { maxImagesPerTask: 10 } })
    ])
    expect((await open().get()).budgetLimits).toEqual(legacy)
    await settings.update({ budgetLimits: { maxImagesPerTask: 0 } })
    expect(taskLimits((await open().get()).budgetLimits)).toMatchObject({ maxImagesPerTask: undefined, maxToolCallsPerTask: 30 })
  })

  it('round trips explicit limits without raising or clearing an existing budget on import', () => {
    const settings = createDefaultSettings('/app')
    const template = stripSecretsForExport({ ...settings, budgetLimits: legacy })
    expect(importSafeConfigTemplate(template, settings).patch.budgetLimits).toEqual(legacy)
    const current = { ...settings, budgetLimits: { maxImagesPerTask: 2, maxCostPerSession: 15 } }
    expect(importSafeConfigTemplate(template, current).patch.budgetLimits)
      .toEqual({ maxToolCallsPerTask: 30, maxImagesPerTask: 2, maxCostPerSession: 15 })
    for (const limits of [undefined, {}, { maxImagesPerTask: 0, maxToolCallsPerTask: '300' }]) {
      expect(importSafeConfigTemplate({ ...template, budgetLimits: limits }, current).patch).not.toHaveProperty('budgetLimits')
    }
  })

  it('enforces just the nonzero configured ceilings regardless of task size', () => {
    expect(evaluateToolAuthorization(request).allowed).toBe(true)
    for (const budgetLimits of [{ maxToolCallsPerTask: 0 }, { maxImagesPerTask: 0 }, { maxImagesPerTask: 201 }]) {
      expect(evaluateToolAuthorization({ ...request, budgetLimits }).allowed).toBe(true)
    }
    for (const budgetLimits of [{ maxToolCallsPerTask: 230 }, { maxImagesPerTask: 200 }]) {
      expect(evaluateToolAuthorization({ ...request, budgetLimits }).circuitBreakerTripped).toBe(true)
    }
    expect(taskLimits(legacy, { maxImagesPerTask: 25 })).toEqual({ ...legacy, maxImagesPerTask: 25 })
    expect(taskLimits(legacy, { maxToolCallsPerTask: 0 })).toEqual(legacy)
  })
})
