import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AndroidAuditStore } from '../src/core/android-audit'
import type { ToolContext } from '../src/core/android/tool-context'
import { createToolExecutor } from '../src/core/android/tool-executor'
import { createDefaultSettings, resolveUserAsk } from '../src/core/pure-engine'
import { runTextTurn } from '../src/core/text-turn'
import { modeApprovalEvent, rejectedToolAudit } from '../src/core/tool-audit'
import { executeSafeAgentTool, type AgentToolContext } from '../src/main/agent-executor'
import { AuditLogManager } from '../src/main/audit-log'
import type { AuditLogEntry, ControlMode, TextStreamEvent } from '../src/shared/types'

const cleanup: string[] = []
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(platform: 'desktop' | 'android', answer = 'Deny') {
  const dir = mkdtempSync(join(tmpdir(), 'aritsia-tool-audit-'))
  cleanup.push(dir)
  const file = join(dir, 'audit.jsonl')
  const desktop = new AuditLogManager(() => file)
  let journal = ''
  const android = new AndroidAuditStore(async () => '/data', async <T>(method: string, params = {} as Record<string, unknown>) => {
    if (method === 'fs.readText') return journal as T
    if (method !== 'fs.appendText') throw new Error(method)
    journal += params.content
    return true as T
  })
  const controller = new AbortController()
  const emitText = (ev: TextStreamEvent) => {
    const ask = ev.type === 'ask_prompt' && ev.ask
    if (ask) setTimeout(() => {
      if (answer === 'interrupt') controller.abort()
      else resolveUserAsk(ask.askId, answer, answer === 'skip')
    }, 0)
  }
  const ctx = {
    settings: { ...createDefaultSettings(dir), locale: 'en_US', twoPhaseWorkspaceWrites: true },
    requestId: 'subrequest', sessionId: 'root', agentId: 'child', itemId: 'item', workspaceId: 'ws',
    controlMode: 'auto_generate' as ControlMode, history: [], generatedImages: new Map(), generatedCountThisTurn: 0,
    generatedDir: dir, signal: controller.signal, emitText, auditLog: desktop, logAudit: android.append.bind(android),
    storage: { getWorkspace: () => undefined, getStorageRoot: () => dir, getPsdLayerCacheDir: () => dir }
  }
  const execute = createToolExecutor({
    getEnv: async () => ({ storageRoot: '/data', cacheDir: '/cache', psdLayerCacheDir: '/layers' }),
    loadWorkspaces: async () => [], tasks: { emitText, notifyAndroid: vi.fn() }, appendTraceEvent: vi.fn()
  } as unknown as Parameters<typeof createToolExecutor>[0])
  return {
    ctx, list: async () => platform === 'desktop' ? desktop.list() : android.list(),
    stored: () => platform === 'desktop' ? readFileSync(file, 'utf8') : journal,
    run: (name: string, args = '{}') => platform === 'desktop'
      ? executeSafeAgentTool('call-7', name, args, ctx as unknown as AgentToolContext)
      : execute('call-7', name, args, ctx as unknown as ToolContext)
  }
}

describe.each(['desktop', 'android'] as const)('agent request audit on %s', (platform) => {
  it('correlates a successful call to the child, redacts secrets, keeps body previews out of the journal', async () => {
    const { run, list, stored } = setup(platform)
    await run('list_generated_images', '{"offset":2,"api_key":"fixture-secret"}')
    const items = await list()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      category: 'tool_call', outcome: 'allowed', requestId: 'subrequest', action: 'list_generated_images',
      durationMs: expect.any(Number), detail: expect.stringContaining('agent=child · call=call-7')
    })
    expect(JSON.parse(items[0].requestBody!)).toEqual({ offset: 2, api_key: '[REDACTED]' })
    expect(JSON.parse(items[0].responseBody!).ok).toBe(true)
    expect(JSON.stringify(items)).not.toContain('fixture-secret')
    expect(stored()).not.toMatch(/offset|fixture-secret|requestBody|responseBody/)
  })

  it.each(['Deny', 'skip', 'Approve once', 'interrupt'])('logs one permission decision and one tool result for %s', async (answer) => {
    const { run, list } = setup(platform, answer)
    const request = run('copy_generated_image_to_workspace', '{"image_id":"missing"}')
    if (answer === 'interrupt' && platform === 'desktop') {
      await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    } else expect((await request).ok).toBe(false)
    const entries = await list()
    const approved = answer === 'Approve once'
    expect(entries).toHaveLength(2)
    expect(entries[1]).toMatchObject({
      category: 'approval_request', outcome: approved ? 'confirmed' : 'blocked', requestId: 'subrequest'
    })
    expect(entries[0]).toMatchObject({
      category: 'tool_call', outcome: approved ? 'error' : 'blocked', requestId: 'subrequest',
      error: approved ? expect.stringContaining('workspace') : expect.stringMatching(/declined|denied|abort/i)
    })
    expect(entries[0].requestBody).toEqual(entries[1].requestBody)
  })

  it('records policy denials and invalid arguments before tool execution', async () => {
    const { run, list, ctx } = setup(platform)
    await run('list_generated_images', '{"password":"broken')
    ctx.controlMode = 'read_only'
    await run('list_generated_images')
    const [denied, invalid] = await list()
    expect(denied).toMatchObject({ outcome: 'blocked', error: expect.stringMatching(/Read-Only|read_only/) })
    expect(invalid).toMatchObject({ outcome: 'error', error: 'Invalid JSON arguments' })
    expect(invalid.requestBody).not.toContain('broken')
  })

  it('keeps sandbox classification without duplicating the tool row', async () => {
    const { run, list } = setup(platform)
    const directory = platform === 'desktop' ? tmpdir() : '/other'
    await run('list_workspace_files', JSON.stringify({ directory }))
    const items = await list()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ category: 'out_of_workspace_blocked', outcome: 'blocked' })
  })

  it('keeps the answer to an ordinary question out of the audit log', async () => {
    const { run, list } = setup(platform, 'private answer')
    await run('ask_user', '{"question":"Proceed?"}')
    const items = await list()
    expect(items).toHaveLength(1)
    expect(items[0].outcome).toBe('allowed')
    expect(JSON.stringify(items)).not.toContain('private answer')
  })
})

it('records malformed and over-budget calls rejected by the text protocol without executing them', async () => {
  const { ctx } = setup('desktop')
  const events: Partial<AuditLogEntry>[] = []
  const executeTool = vi.fn()
  const request = vi.fn()
    .mockResolvedValueOnce(JSON.stringify({ choices: [{ message: { tool_calls: [
      { id: 'first', function: { name: 'foo', arguments: 'invalid' } },
      { id: 'second', function: { name: 'bar', arguments: '{}' } }
    ] }, finish_reason: 'tool_calls' }] }))
    .mockResolvedValueOnce(JSON.stringify({ choices: [{ message: { content: 'Finished.' }, finish_reason: 'stop' }] }))
  await runTextTurn({
    ...ctx, protocol: 'chat_completions', model: 'test', request, emit: vi.fn(),
    initialInput: [], tools: [], requestFields: {}, fallbackInputTokens: 0, maxToolCalls: 1, executeTool,
    onToolRejected: rejectedToolAudit(ctx, (entry) => events.push(entry))
  })
  expect(executeTool).not.toHaveBeenCalled()
  expect(events.map((event) => [event.action, event.outcome])).toEqual([['foo', 'error'], ['bar', 'blocked']])
})

it('accepts only approval decisions for known high-permission modes', () => {
  const event = { from: 'fill_prompt', to: 'unrestricted', approved: false, durationMs: 850 } as const
  expect(modeApprovalEvent(event)).toMatchObject({ category: 'approval_request', outcome: 'blocked' })
  expect(modeApprovalEvent({ ...event, approved: true }).outcome).toBe('confirmed')
  expect(() => modeApprovalEvent({ ...event, to: 'read_only' })).toThrow()
})
