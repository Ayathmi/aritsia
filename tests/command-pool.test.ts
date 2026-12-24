import { describe, expect, it, vi } from 'vitest'
import { CommandPool, pythonCommandResources } from '../src/core/command-pool'
import { commandScope } from '../src/main/command-scope'
import { McpClientManager } from '../src/main/mcp-manager'
import { PythonRuntimeManager } from '../src/main/python-runtime'
import type { McpServerConfig } from '../src/shared/types'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))

describe('native command execution', () => {
  it('runs unrelated work together without overtaking an overlapping multi-resource command', async () => {
    const pool = new CommandPool(3)
    const order: string[] = []
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const jobs = [
      pool.run(['doc'], async () => { order.push('doc'); await hold }),
      pool.run(['doc', 'export'], async () => { order.push('copy') }),
      pool.run(['export'], async () => { order.push('read') }),
      pool.run(['psd'], async () => { order.push('psd') })
    ]
    expect(order).toEqual(['doc', 'psd'])
    release()
    await Promise.all(jobs)
    expect(order).toEqual(['doc', 'psd', 'copy', 'read'])
  })

  it('can cancel only the queued command and frees the slot on a failed job', async () => {
    const pool = new CommandPool(1)
    const controller = new AbortController()
    const run = vi.fn(async () => 1)
    const first = pool.run(['a'], async () => { throw new Error('host failed') })
    const second = pool.run(['b'], run, controller.signal)
    const third = pool.run(['c'], run)
    controller.abort()
    await expect(first).rejects.toThrow('host failed')
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    expect(await third).toBe(1)
    expect(run).toHaveBeenCalledOnce()
  })

  it('locks Office working-copy IDs against reads by file path, leaving other copies free', () => {
    const id = 'a'.repeat(32)
    const edit = pythonCommandResources('edit_office_working_document', { working_copy_id: id })
    const read = pythonCommandResources('read_office_structure', {
      file_path: 'C:\\Data\\Aritsia Office\\' + id + '\\output.docx'
    })
    expect(edit).toEqual(read)
    expect(edit[0]).toBe('copy:' + id)
    expect(pythonCommandResources('edit_office_working_document', { working_copy_id: 'b'.repeat(32) })).not.toEqual(edit)
  })

  it('isolates a Python RPC failure from other slots and continues serving commands', async () => {
    const python = new PythonRuntimeManager()
    try {
      const answers = await Promise.allSettled([python.call('ping'), python.call('unknown_op'), python.call('ping')])
      expect(answers[0]).toMatchObject({ status: 'fulfilled', value: { ok: true } })
      expect(answers[1]).toMatchObject({ status: 'rejected', reason: { message: 'Unknown method: unknown_op' } })
      expect(answers[2]).toMatchObject({ status: 'fulfilled', value: { ok: true } })
      expect(await python.call('ping')).toMatchObject({ ok: true })
    } finally {
      python.stop()
    }
  })

  it('routes out-of-order MCP replies, cancels by request ID and separates colliding server slugs', async () => {
    // This stdio fixture only answers the first two calls once both have arrived.
    const fixture = [
      'const waiting = []; let canceled;',
      'const reply = (id, result) => console.log(JSON.stringify({jsonrpc:"2.0", id, result}));',
      'const answer = (id, text) => reply(id, {content:[{type:"text",text}]});',
      'require("node:readline").createInterface({input:process.stdin}).on("line", raw => {',
      'const {id, method, params} = JSON.parse(raw);',
      'if(method==="initialize") reply(id,{});',
      'if(method==="tools/list") reply(id,{tools:[{name:"read",annotations:{readOnlyHint:true}}]});',
      'if(method==="notifications/cancelled") canceled=params.requestId;',
      'if(method!=="tools/call") return;',
      'const text = params.arguments.text;',
      'if(text==="hold"){ waiting.push(id); return; }',
      'if(text==="check"){ answer(id,canceled===waiting[0]?"cancelled":"missing");return; }',
      'waiting.push([id,text]);',
      'if(waiting.length===2){answer(...waiting.pop()); answer(...waiting.pop());}',
      '});'
    ].join('\n')
    const config = (id: string, trustLevel: 'trusted' | 'restricted'): McpServerConfig => ({
      id, name: id, source: 'custom', command: process.execPath, enabled: true, trustLevel,
      args: [{ id: 'arg', option: '-e', value: fixture }], env: []
    })
    const manager = new McpClientManager()
    try {
      const servers = await manager.syncServers([
        config('test_123456789012345A', 'trusted'),
        config('test_123456789012345B', 'restricted')
      ])
      expect(servers.map((s) => s.connected)).toEqual([true, true])
      const [first, second] = manager.getAllDiscoveredTools()
      expect(first.readOnlyHint).toBe(true)
      expect(second.readOnlyHint).toBe(false)
      expect(first.qualifiedName).not.toBe(second.qualifiedName)
      const call = (text: string) => manager.callTool(first.qualifiedName, { text })
      const [a, b] = await Promise.all([call('left'), call('right')])
      expect([a.summary, b.summary]).toEqual(['left', 'right'])
      const ctrl = new AbortController()
      const blocked = commandScope.run(ctrl.signal, () => call('hold'))
      ctrl.abort()
      await expect(blocked).rejects.toMatchObject({ name: 'AbortError' })
      expect((await call('check')).summary).toBe('cancelled')
    } finally {
      manager.stopAll()
    }
  })
})
