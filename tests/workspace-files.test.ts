import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultSettings } from '../src/core/pure-engine'
import { runTextTurn } from '../src/core/text-turn'
import { createToolExecutor } from '../src/core/android/tool-executor'
import type { ToolContext } from '../src/core/android/tool-context'
import { boundToolOutput, fitRequest, wireBytes } from '../src/core/request-budget'
import { workspaceFileQuery } from '../src/core/workspace-files'
import { executeSafeAgentTool, type AgentToolContext } from '../src/main/agent-executor'
import { SAFE_AGENT_TOOL_SPECS } from '../src/shared/agent-tools'
import type { TextStreamEvent } from '../src/shared/types'

const directories: string[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true })
})

const tool = SAFE_AGENT_TOOL_SPECS.list_workspace_files
const names = Array.from({ length: 375 }, (_, i) => `asset-${String(i).padStart(3, '0')}.png`)

function setup(platform: 'desktop' | 'android') {
  const root = platform === 'desktop' ? mkdtempSync(join(tmpdir(), 'aritsia-page-')) : '/data/assets'
  const primary = root + '/art'
  const other = root + '/linked'
  const workspace = { id: 'ws', name: 'Art', primaryFolder: primary, folders: [primary, other] }
  const rows = [
    ...names.map(name => ({ rootFolder: primary, relativePath: name, name })),
    { rootFolder: primary, relativePath: 'a/b/c/d/e/f/g/h/last.PDF', name: 'last.PDF' },
    { rootFolder: other, relativePath: 'linked.docx', name: 'linked.docx' }
  ]
  if (platform === 'desktop') {
    directories.push(root)
    mkdirSync(join(primary, 'a/b/c/d/e/f/g/h'), { recursive: true })
    mkdirSync(other)
    for (const row of rows) writeFileSync(join(row.rootFolder, row.relativePath), 'x')
    writeFileSync(join(primary, '.hidden.png'), 'x')
    writeFileSync(join(primary, 'ignored.txt'), 'x')
  } else {
    const invoke = (id: string, method: string, raw: string) => {
      expect(method).toBe('fs.listArtPage')
      const { roots, query, offset, limit } = JSON.parse(raw)
      expect(roots).toEqual(workspace.folders)
      const matched = rows.filter(row => row.relativePath.toLowerCase().includes(query))
      const files = matched.slice(offset, offset + limit).map(row => ({
        ...row, path: row.rootFolder + '/' + row.relativePath, size: 1, ext: '.' + row.name.split('.').at(-1)
      }))
      window.__aritsiaNativeResolve!(id, true, JSON.stringify({ totalMatched: matched.length, files }))
    }
    vi.stubGlobal('window', { AritsiaNative: { invoke } })
  }
  const completed: TextStreamEvent[] = []
  const emitText = (ev: TextStreamEvent) => { if (ev.type === 'tool_done') completed.push(ev) }
  const ctx = {
    settings: createDefaultSettings(root), controlMode: 'auto_generate', requestId: 'request', sessionId: 'session',
    itemId: 'msg', workspaceId: 'ws', agentId: 'session', history: [], generatedImages: new Map(),
    signal: new AbortController().signal, generatedCountThisTurn: 0, generatedDir: root,
    storage: { getWorkspace: () => workspace, getStorageRoot: () => root, getPsdLayerCacheDir: () => root },
    emitText, logAudit: vi.fn()
  }
  const android = createToolExecutor({
    getEnv: async () => ({ storageRoot: root, cacheDir: root, psdLayerCacheDir: root }),
    loadWorkspaces: async () => [workspace], tasks: { emitText }, appendTraceEvent: vi.fn()
  } as unknown as Parameters<typeof createToolExecutor>[0])
  const executeTool = (id: string, name: string, args: string) => platform === 'desktop'
    ? executeSafeAgentTool(id, name, args, ctx as unknown as AgentToolContext)
    : android(id, name, args, ctx as unknown as ToolContext)
  return { ctx, executeTool, completed }
}

it.each(['desktop', 'android'] as const)('lists all matches beyond the preview cap on %s via complete tool calls', async platform => {
  const { ctx, executeTool, completed } = setup(platform)
  const seen: string[] = []
  let step = 0
  await runTextTurn({
    ...ctx, protocol: 'chat_completions', model: 'test', tools: [tool], emit: vi.fn(),
    initialInput: [{ role: 'user', content: 'Inventory' }], requestFields: {}, executeTool,
    request: async body => {
      let offset = 0
      if (step) {
        const last = (body.messages as { content: string }[]).at(-1)!
        const page = JSON.parse(last.content)
        expect(page).toMatchObject({ ok: true, totalMatched: names.length + 2, offset: seen.length })
        expect(JSON.parse(completed.at(-1)!.toolCall!.outputLog!)).toEqual(page)
        expect(wireBytes(last.content)).toBeLessThanOrEqual(65536)
        if (step === 1) {
          expect(page.files.length).toBeGreaterThan(60)
          expect(last.content.length).toBeGreaterThan(12000)
          expect(completed.at(-1)?.toolCall?.resultSummary).toContain('next_offset=' + page.next_offset)
        }
        seen.push(...page.files.map((f: { name: string }) => f.name))
        if (page.next_offset === undefined) {
          expect(page.files.at(-2)).toMatchObject({ workspace_file: 'a/b/c/d/e/f/g/h/last.PDF' })
          expect(page.files.at(-1)).not.toHaveProperty('workspace_file')
          for (const file of page.files.slice(-2)) expect(file).not.toHaveProperty('path')
          return JSON.stringify({ choices: [{ message: { content: 'Done' }, finish_reason: 'stop' }] })
        }
        expect(page.next_offset).toBe(seen.length)
        offset = page.next_offset
      }
      expect(++step).toBeLessThan(10)
      return JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'page-' + step, type: 'function',
        function: { name: tool.name, arguments: JSON.stringify({ offset }) } }] }, finish_reason: 'tool_calls' }] })
    }
  })
  expect(seen).toEqual([...names, 'last.PDF', 'linked.docx'])
  const filtered = await executeTool('search', tool.name, JSON.stringify({ query: 'LAST.pdf', limit: 1 }))
  expect(filtered.payload).toMatchObject({ totalMatched: 1, files: [{ name: 'last.PDF' }] })
})

it.each(['messages', 'input', 'contents'])('moves next_offset to the last delivered whole record on a smaller %s retry', key => {
  const files = names.map(name => ({ name, path: '资源包/'.repeat(25) + name }))
  const output = boundToolOutput(JSON.stringify({ ok: true, offset: 13, totalMatched: 388, files }))
  const page = JSON.parse(output)
  expect(page.files.length).toBeGreaterThan(60)
  expect(page.files.length).toBeLessThan(files.length)
  expect(page.next_offset).toBe(13 + page.files.length)
  const result = key === 'messages' ? { role: 'tool', content: output }
    : key === 'input' ? { type: 'function_call_output', output }
      : { role: 'user', parts: [{ functionResponse: { name: tool.name, response: page } }] }
  const fitted = fitRequest({ [key]: [result] }, 'test', text => text.length, 128000, 0, 0, { rejectedBytes: 65536 })
  const data = (fitted.request[key] as typeof result[])[0]
  const short = data.parts?.[0].functionResponse.response ?? JSON.parse(data.output ?? data.content!)
  expect(short.files.length).toBeGreaterThan(0)
  expect(short.files.length).toBeLessThan(page.files.length)
  expect(short).toEqual({ ok: true, files: files.slice(0, short.files.length), totalMatched: 388,
    offset: 13, next_offset: 13 + short.files.length })
  expect(wireBytes(JSON.stringify(short))).toBeLessThanOrEqual(4096)
})

it('continues from the accepted page after a 413 without replaying a larger or smaller cursor', async () => {
  const { ctx, executeTool, completed } = setup('android')
  let rejected = false
  const seen: string[] = []
  const cursors = new Map<number, number>()
  await runTextTurn({
    ...ctx, protocol: 'chat_completions', model: 'test', tools: [tool],
    emit: event => { if (event.type === 'retry') throw new Error(JSON.stringify(event)) },
    initialInput: [{ role: 'user', content: 'Inventory' }], requestFields: {}, executeTool,
    request: async body => {
      const pages = (body.messages as { role: string; content: string }[])
        .filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
      if (!rejected && pages.length) {
        rejected = true
        expect(pages[0].files.length).toBeGreaterThan(60)
        throw Object.assign(new Error('Payload too large'), { status: 413 })
      }
      if (pages.length) {
        const page = pages.pop()
        for (const previous of pages) expect(previous.next_offset).toBe(cursors.get(previous.offset))
        expect(page.offset).toBe(seen.length)
        if (!seen.length) expect(page.files.length).toBeLessThan(60)
        seen.push(...page.files.map((entry: { name: string }) => entry.name))
        if (page.next_offset === undefined) {
          return JSON.stringify({ choices: [{ message: { content: 'Done' }, finish_reason: 'stop' }] })
        }
        expect(page.next_offset).toBe(seen.length)
        cursors.set(page.offset, page.next_offset)
      }
      expect(completed.length).toBeLessThan(40)
      return JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'read-' + seen.length, type: 'function',
        function: { name: tool.name, arguments: JSON.stringify({ offset: seen.length }) } }] }, finish_reason: 'tool_calls' }] })
    }
  })
  expect(seen).toEqual([...names, 'last.PDF', 'linked.docx'])
  expect(completed.length).toBe(cursors.size + 1)
})

it('describes the continuation and enforces integer offsets and page lengths', () => {
  expect(tool.description).toContain('next_offset')
  expect(tool.parameters.properties).toMatchObject({ offset: { minimum: 0 }, limit: { maximum: 500 } })
  expect(workspaceFileQuery({})).toEqual({ offset: 0, limit: 256, query: '' })
  for (const args of [{ offset: -1 }, { offset: 2.5 }, { limit: 0 }, { limit: 501 }]) {
    expect(() => workspaceFileQuery(args)).toThrow()
  }
})
