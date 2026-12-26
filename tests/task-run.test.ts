import { describe, expect, it, vi } from 'vitest'
import type { Session, TextStreamEvent, AskQuestionState } from '../src/shared/types'
import { createDefaultSettings, resolveUserAsk } from '../src/core/pure-engine'
import { outputFolder, recoverTask } from '../src/shared/agent-task'
import { TaskRun, taskEndpointScope, awaitQuestion, imageRequestId, recordAsset, shareTask, replayContext, taskGrant } from '../src/core/task-run'
import { runTextTurn, TextRequestError, type TextTurnOptions } from '../src/core/text-turn'
import { ToolAudit } from '../src/core/tool-audit'
import { recoverInterruptedSession } from '../src/shared/session-recovery'
import { scheduleTools } from '../src/core/tool-scheduler'

const payload = {
  requestId: 'req', sessionId: 's', itemId: 'item', agentId: 's', workspaceId: 'w',
  controlMode: 'auto_generate' as const, imageModel: 'test-image', model: 'test',
  history: [{ id:'msg', createdAt:1, role:'user' as const, mode:'text' as const, content:'Produce assets' }]
}
const chat = (tools: {id: string; name: string; args?: unknown}[] = []) => JSON.stringify({ choices: [{
  message: tools.length ? { tool_calls: tools.map(t => ({ id: t.id, type: 'function',
    function: { name: t.name, arguments: JSON.stringify(t.args ?? {}) } })) } : { content: 'End batch.' },
  finish_reason: tools.length ? 'tool_calls' : 'stop'
}] })
function setup(options: Partial<ConstructorParameters<typeof TaskRun>[0]> = {}) {
  const controller = new AbortController()
  const settings = { ...createDefaultSettings('/local'), approvalTimeoutSeconds: 1, toolConcurrency: 2 }
  const events: TextStreamEvent[] = []
  const run = new TaskRun({ ...payload, ...options }, settings, settings.budgetLimits, controller.signal, ev => events.push(ev))
  const turn: TextTurnOptions = { ...payload, signal: controller.signal, protocol: 'chat_completions',
    initialInput: [{ role:'user', content:'Produce assets' }], tools: [{}], requestFields: {},
    emit: () => {}, request: async () => chat() }
  return { run, controller, events, turn }
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const call = (id: string, name = 'generate_image', args: unknown = { prompt: id }) => ({ id, name, arguments: JSON.stringify(args) })
function save(signal: AbortSignal, id: string, count = 1) {
  const requestId = imageRequestId(signal, id, 'req')
  for (let index = 0; index < count; index++) {
    const image = { id: id + '_' + index, path: id + '.png',
      receipt: { requestId, stage: 'final' as const, attempt: 1, index, event: 'test', receivedAt: Date.now(), model: 'img' } }
    recordAsset(signal, requestId, image)
    recordAsset(signal, requestId, image)
  }
  return { payload: { ok: true } }
}

describe('saving live task quotas', () => {
  it('persists only the latest save and raises the shared tool limit after the current step', async () => {
    const { run, turn, events } = setup({ taskPlan: { maxCalls: 1, batchSize: 8, outputFolder: 'art', excluded: ['adobe'] } })
    const executeTool = vi.fn(async (id: string) => {
      if (id === 'first') {
        run.savePlan({ maxCalls: 3 })
        run.savePlan({ maxCalls: 4, batchSize: 2, outputFolder: 'other', excluded: [], allowImageCopies: true })
      }
      return { payload: { ok: true } }
    })
    let round = 0
    const requests: string[][] = []
    await runTextTurn({ ...turn, executeTool, request: async body => {
      requests.push((body.messages as { content: string }[]).map(message => message.content))
      return ++round === 3 ? chat() : chat([{ id: round === 1 ? 'first' : 'second', name: 'list_workspace_files' }])
    } })
    expect(executeTool).toHaveBeenCalledTimes(2)
    const pending = events.find(e => e.task?.pendingLimits?.maxToolCallsPerTask === 4)!.task!
    expect(pending).toMatchObject({ calls: 1, limits: { maxToolCallsPerTask: 1 },
      plan: { maxCalls: 4, outputFolder: 'art', excluded: ['adobe'] } })
    expect(pending.plan?.allowImageCopies).toBeUndefined()
    expect(recoverTask(pending, 100)).toMatchObject({ status: 'paused', limits: { maxToolCallsPerTask: 4 } })
    expect(requests[1].at(-1)).toContain('"maxToolCallsPerTask":4')
    expect(requests[1].at(-1)).toContain('Updated task quotas')
    expect(run.remaining).toBe(2)
    expect(run.batch).toBe(2)
    expect(events.at(-1)?.task?.pendingLimits).toBeUndefined()
    run.finish()
    expect(run.task.status).toBe('completed')
    expect(run.savePlan({ maxCalls: 9 })).toBe(false)
  })

  it('passes a changed plan through a stored Responses continuation without replaying calls', async () => {
    const { run, turn } = setup({ taskPlan: { maxCalls: 1 } })
    const request = vi.fn().mockResolvedValueOnce(JSON.stringify({
      id: 'resp', output: [{ type: 'function_call', call_id: 'op', name: 'list_workspace_files', arguments: '{}' }]
    })).mockResolvedValueOnce(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }]
    }))
    const executeTool = vi.fn(async () => {
      run.savePlan({ maxCalls: 10 })
      return { payload: { ok: true } }
    })
    await runTextTurn({ ...turn, protocol: 'responses', preferPreviousResponseId: true, executeTool, request })
    expect(executeTool).toHaveBeenCalledOnce()
    expect(request.mock.calls[1][0]).toMatchObject({ previous_response_id: 'resp', input: [
      { type: 'function_call_output', call_id: 'op' }, { role: 'user', content: expect.stringContaining('"maxToolCallsPerTask":10') }
    ] })
  })

  it('continues after a budget increase received during the last summary, without repeating the first tool', async () => {
    const { run, turn } = setup({ taskPlan: { maxCalls: 1 } })
    const request = vi.fn()
      .mockResolvedValueOnce(chat([{ id: 'first', name: 'list_workspace_files' }]))
      .mockImplementationOnce(async () => {
        run.savePlan({ maxCalls: 4 })
        return chat()
      })
      .mockResolvedValueOnce(chat([{ id: 'next', name: 'list_generated_images' }]))
      .mockResolvedValueOnce(chat())
    const executeTool = vi.fn(async (_id: string) => ({ payload: { ok: true } }))
    await runTextTurn({ ...turn, request, executeTool })
    expect(request.mock.calls[1][0].tools).toBeUndefined()
    expect(request.mock.calls[2][0].tools).toBeDefined()
    expect(executeTool.mock.calls.map(([id]) => id)).toEqual(['first', 'next'])
    expect(run.remaining).toBe(2)
  })

  it('uses the new budget before dispatching subsequent tools and retains manual pauses', async () => {
    const { run, turn } = setup()
    const executeTool = vi.fn(async () => {
      run.savePlan({ maxCalls: 1 })
      return { payload: { ok: true } }
    })
    const request = vi.fn().mockResolvedValueOnce(chat([{ id: 'a', name: 'export_office_document' },
      { id: 'b', name: 'export_office_document' }])).mockResolvedValueOnce(chat())
    await runTextTurn({ ...turn, request, executeTool })
    expect(executeTool).toHaveBeenCalledOnce()
    expect(request.mock.calls[1][0].tools).toBeUndefined()
    expect(run.task.reason).toBe('tool_budget')
    run.savePlan({ maxCalls: 5 })
    run.completeStep()
    expect(run.exhausted).toBe(false)
    run.pause()
    run.savePlan({ maxCalls: 10 })
    run.finish()
    expect(run.task).toMatchObject({ reason: 'manual_pause', status: 'paused', limits: { maxToolCallsPerTask: 10 } })
  })

  it('applies a save made during inference before executing the returned tools', async () => {
    const { run, turn } = setup({ taskPlan: { maxCalls: 5 } })
    const executeTool = vi.fn(async () => ({ payload: { ok: true } }))
    const request = vi.fn().mockImplementationOnce(async () => {
      run.savePlan({ maxCalls: 1 })
      expect(run.remaining).toBe(5)
      return chat(['a', 'b'].map(id => ({ id, name: 'list_workspace_files' })))
    }).mockResolvedValueOnce(chat())
    await runTextTurn({ ...turn, request, executeTool })
    expect(executeTool).toHaveBeenCalledOnce()
    expect(run.remaining).toBe(0)
  })

  it('keeps the original grant and price for parallel work, including its unbilled reservation', async () => {
    const { run, turn } = setup({ taskPlan: { targetImages: 5, perImageUSD: 0.5 } })
    const child = new AbortController()
    shareTask(turn.signal, child.signal)
    let release!: () => void, started!: () => void
    const ready = new Promise<void>(r => { started = r })
    const blocked = new Promise<void>(r => { release = r })
    let originalGrant = false
    const slow = run.perform(child.signal, 'child', call('old'), async () => {
      started()
      await blocked
      originalGrant = taskGrant(child.signal, 'old', 'generate_image')
      return save(child.signal, 'old')
    })
    await ready
    await run.perform(turn.signal, 's', call('change', 'list_workspace_files'), async () => {
      run.savePlan({ perImageUSD: 0.1, maxUSD: 0.6 })
      return { payload: { ok: true } }
    })
    const tooMany = await run.perform(turn.signal, 's', call('over', 'generate_image', { n: 2 }),
      async () => save(turn.signal, 'over', 2))
    const current = await run.perform(turn.signal, 's', call('new'), async () => {
      const granted = taskGrant(turn.signal, 'new', 'generate_image')
      return { payload: { ...save(turn.signal, 'new').payload, granted } }
    })
    release()
    await slow
    expect(tooMany).toMatchObject({ reason: 'cost_budget', executed: false })
    expect(current).toMatchObject({ ok: true, granted: false })
    expect(originalGrant).toBe(true)
    expect(run.task.images).toBe(2)
    expect(run.task.estimatedUSD).toBeCloseTo(0.6)
  })

  it('restores inherited limits when clearing overrides and refuses invalid quota saves', () => {
    const run = new TaskRun({ ...payload, taskPlan: { maxCalls: 20, maxTokens: 3000, targetImages: 10 } },
      createDefaultSettings('/local'), { maxToolCallsPerTask: 7, maxTokensPerTask: 400 }, new AbortController().signal, vi.fn())
    expect(run.savePlan({})).toBe(true)
    expect(run.savePlan({ maxCalls: -1 })).toBe(false)
    expect(run.savePlan({ perImageUSD: NaN })).toBe(false)
    expect(run.savePlan({ batchSize: 51 })).toBe(false)
    run.completeStep()
    expect(run.task.limits).toMatchObject({ maxToolCallsPerTask: 7, maxTokensPerTask: 400 })
    expect(run.task.limits.maxImagesPerTask).toBeUndefined()
  })
})

describe('concurrent calls within a single provider turn', () => {
  it('retains the last complete tool exchange and its continuation cursor across task batches', async () => {
    const { run, turn } = setup({ taskPlan: { batchSize: 1 } })
    const request = vi.fn()
      .mockResolvedValueOnce(chat([{ id: 'page', name: 'list_workspace_files' }]))
      .mockResolvedValueOnce(chat([{ id: 'next', name: 'list_workspace_files', args: { offset: 256 } }]))
      .mockResolvedValueOnce(chat())
    await runTextTurn({ ...turn, request, executeTool: async id => ({
      payload: { ok: true, files: [{ name: id + '.png' }], offset: id === 'page' ? 0 : 256,
        next_offset: id === 'page' ? 256 : undefined, totalMatched: 257 }
    }) })
    const messages = request.mock.calls[2][0].messages
    expect(messages.slice(-4).map((m: {role: string}) => m.role)).toEqual(['assistant', 'tool', 'assistant', 'tool'])
    expect(JSON.parse(messages.at(-3).content)).toMatchObject({ next_offset: 256 })
    expect(JSON.parse(run.task.operations[0].result!)).toEqual({ offset: 0, totalMatched: 257 })
    expect(messages.at(-1).content).toContain('next.png')
  })
  it.each(['s', 'child'])('runs independent calls together and restores tool order on %s', async agentId => {
    const { turn } = setup()
    const child = new AbortController()
    shareTask(turn.signal, child.signal)
    const started: string[] = [], done: string[] = []
    const request = vi.fn().mockResolvedValueOnce(chat([
      { id:'slow', name:'list_workspace_files' }, { id:'fast', name:'list_generated_images' }
    ])).mockResolvedValueOnce(chat())
    await runTextTurn({ ...turn, request, agentId, signal: agentId === 's' ? turn.signal : child.signal,
      executeTool: async id => {
        started.push(id)
        if (id === 'slow') await delay(40)
        done.push(id)
        return { payload: { ok:true, id } }
      } })
    expect(started.sort()).toEqual(['fast','slow'])
    expect(done).toEqual(['fast','slow'])
    const results = request.mock.calls[1][0].messages.filter((m: {role:string}) => m.role === 'tool')
    expect(results.map((m: {tool_call_id:string}) => m.tool_call_id)).toEqual(['slow','fast'])
  })

  it('serializes conflicting documents, limits parallelism and aborts queued commands', async () => {
    const ctrl = new AbortController()
    const edits = ['a','b','A','d'].map(id => call(id, 'edit_office_document', {working_copy_id:id}))
    const active = new Set<string>()
    let peak = 0
    await scheduleTools(edits, 2, ctrl.signal, async c => {
      const key = c.id.toLowerCase()
      expect(active.has(key)).toBe(false)
      active.add(key)
      peak = Math.max(active.size, peak)
      await delay(1)
      active.delete(key)
    })
    expect(peak).toBe(2)
    const start = vi.fn(async () => { await delay(1); ctrl.abort() })
    await expect(scheduleTools(edits, 2, ctrl.signal, start)).rejects.toMatchObject({ name:'AbortError' })
    expect(start).toHaveBeenCalledTimes(2)
  })
})

describe('durable operation ledger', () => {
  it('keeps an unplanned task and its child running beyond the former tool and image defaults', async () => {
    const { run, turn } = setup()
    const child = new AbortController()
    shareTask(turn.signal, child.signal)
    for (const [agentId, signal] of [['s', turn.signal], ['child', child.signal]] as const) {
      let step = 0
      await runTextTurn({ ...turn, agentId, signal,
        request: async body => {
          expect(body.tools).toBeDefined()
          expect((body.messages as unknown[]).length).toBeLessThan(32)
          const id = agentId + step++
          return step <= (agentId === 's' ? 15 : 130) ?
            chat([{ id, name: 'generate_image', args: { prompt: id } }]) : chat()
        },
        executeTool: async id => save(signal, id) })
    }
    run.finish()
    expect(run.task).toMatchObject({ status: 'completed', images: 145, calls: 145 })
    expect(run.remaining).toBe(Infinity)
  }, 20000)

  it.each([undefined, 0, 145])('does not silently cap a direct tool loop at 30 or 128 calls (configured %s)', async maxToolCalls => {
    const { turn } = setup()
    const executeTool = vi.fn(async () => ({ payload: { ok: true } }))
    let step = 0
    await runTextTurn({ ...turn, signal: new AbortController().signal, maxToolCalls, executeTool,
      request: async body => {
        expect(body.tools).toBeDefined()
        if (step === 140) return chat()
        return chat(Array.from({ length: 5 }, () => ({ id: String(step++), name: 'list_workspace_files' })))
      }
    })
    expect(executeTool).toHaveBeenCalledTimes(140)
  })

  it('honors explicit large targets and tool budgets without substituting shorter hidden limits', () => {
    const { run } = setup({ taskPlan: { targetImages: 6000, maxCalls: 20000 } })
    expect(run.task.limits).toMatchObject({ maxImagesPerTask: 6000, maxToolCallsPerTask: 20000 })
    expect(run.remaining).toBe(20000)
  })

  it('does not restore retired tool groups on the next direct call after a successful short retry', async () => {
    const { turn } = setup()
    const messages: string[] = []
    const executeTool = vi.fn(async (id: string) => ({ payload: { ok: true, text: id === 'first' ? 'x'.repeat(2000) : id } }))
    await runTextTurn({ ...turn, signal: new AbortController().signal, executeTool, request: async body => {
      messages.push(JSON.stringify(body.messages))
      if (messages.length === 3) throw new TextRequestError(413, 'Too large')
      if (messages.length === 5) return chat()
      return chat([{ id: ['first', 'second', '', 'third'][messages.length - 1], name: 'list_workspace_files' }])
    } })
    expect(messages[2]).toContain('first')
    for (const body of messages.slice(3)) {
      expect(body).not.toContain('first')
      expect(body).toContain('second')
      expect(body).toContain('Produce assets')
    }
    expect(messages[4]).toContain('third')
    expect(executeTool).toHaveBeenCalledTimes(3)
  })

  it('returns cached results to a provider that repeats only completed call IDs and asks it to finish', async () => {
    const { turn } = setup()
    const executeTool = vi.fn(async () => ({ payload: { ok: true, summary: 'cached' } }))
    const repeat = chat([{ id: 'same', name: 'list_workspace_files' }])
    const request = vi.fn().mockResolvedValueOnce(repeat).mockResolvedValueOnce(repeat).mockResolvedValueOnce(chat())
    await runTextTurn({ ...turn, executeTool, request })
    expect(executeTool).toHaveBeenCalledOnce()
    expect(request.mock.calls[2][0].tools).toBeUndefined()
    expect(request.mock.calls[2][0].messages.at(-2).content).toContain('cached')
    expect(request.mock.calls[2][0].messages.at(-1).content).toContain('IDs have already been completed')
  })

  it('keeps one parent/child reservation for n images and deduplicates deliveries', async () => {
    const { run, turn } = setup({ taskPlan: { targetImages: 3, perImageUSD: 0.2, maxUSD: 0.6 } })
    const child = new AbortController()
    shareTask(turn.signal, child.signal)
    const result = await Promise.all([turn.signal, child.signal].map((signal,i) =>
      run.perform(signal, i ? 'child' : 's', call(String(i), 'generate_image', {prompt: String(i), n:2}), async () => {
        expect(taskGrant(signal, String(i), 'generate_image')).toBe(true)
        await delay(8)
        return save(signal, String(i), 2)
      })))
    expect(result.find(r => !r.ok)).toMatchObject({ executed:false, reason:'image_budget' })
    expect(run.task.images).toBe(2)
    expect(run.task.estimatedUSD).toBeCloseTo(0.4)
    expect(run.task.calls).toBe(1)
    run.finish()
    expect(run.task.status).toBe('paused')
  })

  it('rolls Gemini tool history past 128 calls without ID reuse, regenerating assets, or cutting off a 200 image plan', async () => {
    const { run, turn } = setup({ taskPlan: { targetImages: 200, maxCalls: 230, batchSize: 12 } })
    let count = 0
    const ids = new Set<string>()
    let batches = 0
    await runTextTurn({ ...turn, protocol:'gemini', requestFields:{systemInstruction:{parts:[{text:'Test'}]}},
      initialInput:[{role:'user',parts:[{text:'test'}]}],
      request: async body => {
        const contents = body.contents as unknown[]
        expect(contents.length).toBeLessThan(32)
        const stop = count === 200 || (count === 80 && batches++ === 0)
        const parts = stop ? [{text:'Checkpoint'}] : [{functionCall:{name:'generate_image',args:{prompt:'asset '+count++}}}]
        return JSON.stringify({candidates:[{content:{role:'model',parts},finishReason:'STOP'}]})
      }, executeTool: async id => {
        ids.add(id)
        return save(turn.signal, id)
      } })
    run.finish()
    expect(ids.size).toBe(200)
    expect(run.task).toMatchObject({ status:'completed', images:200, calls:200 })
  }, 20000)

  it('returns a deferred result, replans, restores late approval once, and keeps the original budget', async () => {
    const { run, turn } = setup({ taskPlan:{ maxCalls:2 } })
    const ask: AskQuestionState = {askId:'ask', kind:'confirmation', options:['Yes','No'], question:'Confirm',
      status:'pending', createdAt:Date.now(), reviewDigest:'matching'}
    const request = vi.fn().mockResolvedValueOnce(chat([{ id:'op',name:'adobe_run_jsx',args:{script:'test'} }]))
      .mockResolvedValueOnce(chat([{id:'safe',name:'list_generated_images'}])).mockResolvedValueOnce(chat())
    const approved = vi.fn()
    await runTextTurn({ ...turn, request, executeTool: async (id,name,raw) => {
      if (id === 'op') {
        const audit = new ToolAudit({...payload,signal:turn.signal}, id,name,raw,() => {})
        if ((await audit.approval(ask,'Yes','reason')).approved) approved()
      }
      return { payload: { ok:true } }
    } })
    run.finish()
    expect(approved).not.toHaveBeenCalled()
    expect(request.mock.calls[1][0].messages.find((m: {tool_call_id?: string}) => m.tool_call_id === 'op').content).toContain('deferred_awaiting_user')
    expect(run.task.status).toBe('waiting')
    expect(resolveUserAsk('ask','Yes',false)).toBe(false)
    const restarted = setup({ taskRun:{task:run.task, decision:{askId:'ask', approved:true}} })
    const present = vi.fn()
    await runTextTurn({ ...restarted.turn, executeTool: async (id,name,raw) => {
      const ctx = replayContext({...payload,signal:restarted.turn.signal}, id)
      const audit = new ToolAudit(ctx,id,name,raw,() => {})
      if ((await audit.approval({...ask, askId:'next'},'Yes','reason',present)).approved) approved()
      return {payload:{ok:true}}
    } })
    expect(present).not.toHaveBeenCalled()
    expect(approved).toHaveBeenCalledOnce()
    expect(restarted.run.task.calls).toBe(2)
    expect(restarted.run.task.operations[0]).toMatchObject({state:'done'})
  })

  it('pauses between commands without executing or billing the queued work', async () => {
    const { turn, run } = setup()
    const request = vi.fn().mockResolvedValueOnce(chat([{id:'a',name:'list_generated_images'}, {id:'b',name:'export_office_document'}]))
    const executor = vi.fn(async () => {
      run.pause()
      return { payload: { ok: true } }
    })
    await runTextTurn({ ...turn, request, executeTool: executor })
    run.finish()
    expect(run.task).toMatchObject({calls:1, status:'paused',reason:'manual_pause'})
    expect(executor).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledOnce()
  })

  it('bounds output to one subfolder, rejects excluded actions and detects a changed gateway', async () => {
    for (const bad of ['../escape', 'C:\\temp', 'nested/output', 'CON', '/home']) expect(() => outputFolder(bad)).toThrow()
    expect(outputFolder('角色 2')).toEqual('角色 2')
    const { run, turn } = setup({ taskPlan: { excluded:['mcp','adobe','office','image'] } })
    const executor = vi.fn()
    for (const name of ['generate_image','edit_office_document','mcp__a__test','adobe_run_jsx']) {
      const result = await run.perform(turn.signal, 's', call(name,name),executor)
      expect(result.executed).toBe(false)
    }
    expect(executor).not.toHaveBeenCalled()
    const settings = createDefaultSettings('/local')
    settings.providers = []
    const scope = await taskEndpointScope(payload, settings)
    settings.textApi.useCustomBaseUrl = true
    settings.textApi.customBaseUrl = 'https://relay.example/v1'
    expect(await taskEndpointScope(payload, settings)).not.toBe(scope)
  })

  it('keeps a late clarification as data, never as a tool approval', async () => {
    const { run, turn } = setup()
    await run.perform(turn.signal, 's', call('ask','ask_user',{question:'Which layer?'}), async () => {
      const result = await awaitQuestion({...payload, signal:turn.signal},'ask',{
        question:'Which layer?', options:['Face'], askId:'q', createdAt:Date.now(), status:'pending'
      })
      return {payload:{ok:true, ...result}}
    })
    run.finish()
    const next = setup({taskRun:{task:run.task,decision:{askId:'q',answer:'Background',approved:false}}})
    const execute = vi.fn()
    const note = await next.run.resume(next.turn.signal, execute)
    expect(note).toContain('Background')
    expect(execute).not.toHaveBeenCalled()
    expect(next.run.task.operations[0].state).toBe('done')
  })

  it('restores on-disk images when the timeline was still buffered and never retries an unknown charge by itself', async () => {
    const { run, turn, events } = setup()
    await run.perform(turn.signal,'s',call('one'),async () => save(turn.signal,'one'))
    await run.perform(turn.signal,'s',call('two'),async () => {
      imageRequestId(turn.signal,'two','req')
      return {payload:{ok:false,error:'network interrupted'}}
    })
    const {session} = recoverInterruptedSession({id:'s', items:[] as Session['items'],agentTasks:[events.at(-1)!.task!]} as Session)
    expect(session.items[0].images?.[0]?.id).toBe('one_0')
    expect(session.agentTasks?.[0].status).toBe('paused')
    const repeat = vi.fn()
    await run.perform(turn.signal,'s',call('two'),repeat)
    expect(repeat).not.toHaveBeenCalled()
    const paused = session.agentTasks![0]
    const next = setup({taskRun:{task:paused,acknowledgeUnknown:[paused.operations[1].id]}})
    await next.run.perform(next.turn.signal,'s',call('two'),async () => save(next.turn.signal,'two'))
    expect(next.run.task.images).toBe(2)
    next.controller.abort()
    next.run.finish()
    expect(next.run.task.status).toBe('stopped')
  })
})
