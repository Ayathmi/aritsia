import { describe, expect, it } from 'vitest'
import { taskSummary, type AgentTask, type TaskOperation } from '../src/shared/agent-task'
import type { GeneratedImageItem } from '../src/shared/types'

function task(operations: TaskOperation[]): AgentTask {
  return {
    id: 'task', sessionId: 's', workspaceId: 'w', agentId: 's', userItemId: 'u', title: '制作模型素材',
    model: 'test', imageModel: 'image', mode: 'auto_generate', status: 'running',
    plan: { targetImages: 200, excluded: ['mcp'] }, limits: { maxToolCallsPerTask: 10000 },
    operations, calls: operations.length, images: 100, tokens: 12345, estimatedUSD: 2, createdAt: 1, updatedAt: 2
  }
}

function operation(id: string, state: TaskOperation['state'] = 'done'): TaskOperation {
  return {
    id, agentId: 's', name: 'generate_image', state, label: 'Face ' + id, assetId: 'part-' + id,
    fingerprint: 'private', startedAt: 1, requested: 1, assets: [{ id: 'img-' + id, path: 'local-path' }]
  }
}

function image(id: string, index: number, preview = false): GeneratedImageItem {
  return {
    id, path: 'local-path',
    receipt: { requestId: 'req', attempt: 1, model: 'image', event: 'test', stage: preview ? 'preview' : 'final',
      index, receivedAt: 1 },
    geminiLayer: { groupId: 'group', index, count: 12 }
  }
}

describe('bounded task progress sent on resume and batch rollover', () => {
  it('counts delivered units separately from previews and layers and keeps the local ledger intact', () => {
    const partial = operation('partial', 'unknown')
    partial.requested = 2
    partial.assets = [image('preview', 0, true), ...Array.from({ length: 12 }, (_, i) => image('layer-' + i, i))]
    const ledger = task([partial, operation('done')])
    const before = structuredClone(ledger)
    const raw = taskSummary(ledger)
    expect(ledger).toEqual(before)
    expect(raw).not.toMatch(/preview|private|local-path/)
    expect(JSON.parse(raw)).toMatchObject({
      calls: 2, images: 100, target: 200, tokens: 12345, limits: ledger.limits, excluded: ['mcp'],
      counts: { done: 1, unknown: 1 }, omittedSteps: 0, omittedCompletedAssetIds: 0,
      steps: [
        { operationId: 'partial', requested: 2, delivered: 1, imageIds: expect.arrayContaining(['layer-0', 'layer-9']),
          omittedImageIds: 2 },
        { assetId: 'part-done', imageIds: ['img-done'] }
      ]
    })
  })

  it('preserves all short completed asset IDs for a 200-image plan without all prompts', () => {
    const operations = Array.from({ length: 200 }, (_, i) => operation(String(i)))
    const summary = JSON.parse(taskSummary(task(operations)))
    const ids = [...summary.steps.map((op: TaskOperation) => op.assetId), ...summary.otherCompletedAssetIds]
    expect(ids.sort()).toEqual(operations.map(op => op.assetId).sort())
    expect(summary.omittedSteps).toBeGreaterThan(0)
    expect(summary.omittedCompletedAssetIds).toBe(0)
  })

  it('bounds escaped UTF-8 bytes at 10,000 calls and keeps outstanding decisions ahead of recent successes', () => {
    const waiting = operation('approval', 'running')
    waiting.pending = {
      args: 'secret script', mode: 'auto_generate',
      ask: { askId: 'q', question: 'confirm', createdAt: 1, options: [], status: 'pending' }
    }
    const operations = [
      waiting, operation('uncertain', 'unknown'), operation('rejected', 'denied'), operation('error', 'failed'),
      ...Array.from({ length: 9996 }, (_, i) => ({ ...operation(String(i)), label: '中😀"\\\n'.repeat(30) }))
    ]
    const raw = taskSummary(task(operations))
    expect(new TextEncoder().encode(JSON.stringify(raw)).byteLength).toBeLessThanOrEqual(12 * 1024)
    expect(raw).not.toContain('secret script')
    const summary = JSON.parse(raw)
    expect(summary.counts).toEqual({ waiting: 1, unknown: 1, denied: 1, failed: 1, done: 9996, running: 0, queued: 0 })
    expect(summary.pending).toEqual(['generate_image'])
    expect(summary.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationId: 'approval', state: 'waiting' }),
      expect.objectContaining({ operationId: 'uncertain', state: 'unknown' }),
      expect.objectContaining({ operationId: 'rejected', state: 'denied' }),
      expect.objectContaining({ operationId: 'error', state: 'failed' }),
      expect.objectContaining({ assetId: 'part-9995', state: 'done', imageIds: ['img-9995'] })
    ]))
    expect(summary.omittedSteps + summary.steps.length).toBe(10000)
    expect(summary.omittedCompletedAssetIds + summary.otherCompletedAssetIds.length +
      summary.steps.filter((step: TaskOperation) => step.state === 'done').length).toBe(9996)
  })
})
