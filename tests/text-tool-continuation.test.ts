import { afterEach, describe, expect, it, vi } from 'vitest'
import { runTextStreamNativeWithRetry } from '../src/core/android-openai'
import { createDefaultSettings } from '../src/core/pure-engine'
import { canFailoverTextTurn, type TextProtocol } from '../src/core/text-turn'
import { runTextStreamWithRetry, type StreamTextParams } from '../src/main/openai-service'

type Host = 'desktop' | 'android'
type Data = Record<string, unknown>
type Reply = { frames?: Array<Data | '[DONE]'>; json?: Data; status?: number; holdOpen?: boolean }

function createHarness(host: Host, protocol: TextProtocol, reply: (body: Data, index: number) => Reply, official = false) {
  const requests: Data[] = []
  const next = (body: string) => {
    const payload = JSON.parse(body) as Data
    requests.push(payload)
    return reply(payload, requests.length - 1)
  }
  if (host === 'desktop') {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const result = next(init.body as string)
      if (result.json) return new Response(JSON.stringify(result.json), {
        status: result.status ?? 200, headers: { 'Content-Type': 'application/json' }
      })
      const frames = (result.frames || []).map((data) => 'data: ' + (typeof data === 'string' ? data : JSON.stringify(data)))
      if (result.holdOpen) return new Response(new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode(frames.join('\n\n') + '\n\n'))
      }), { headers: { 'Content-Type': 'text/event-stream' } })
      return new Response(frames.join('\n\n'), { headers: { 'Content-Type': 'text/event-stream' } })
    }))
  } else {
    const window = {
      __aritsiaNativeEvent: undefined as undefined | ((channel: string, json: string) => void),
      __aritsiaNativeResolve: undefined as undefined | ((callId: string, ok: boolean, json: string) => void),
      AritsiaNative: {
        invoke(callId: string, method: string, encoded: string) {
          expect(method).toBe('http.streamSse')
          const params = JSON.parse(encoded) as { body: string; requestId: string; textProtocol: string }
          expect(params.textProtocol).toBe(protocol)
          const result = next(params.body)
          for (const data of result.frames || []) {
            window.__aritsiaNativeEvent?.('http:sse', JSON.stringify({
              requestId: params.requestId, data: typeof data === 'string' ? data : JSON.stringify(data)
            }))
          }
          const status = result.status ?? 200
          window.__aritsiaNativeResolve?.(callId, true, JSON.stringify({
            status, ok: status < 400,
            ...((status < 400 && result.json) ? { isJsonFallback: true, text: JSON.stringify(result.json) } : {}),
            ...(status >= 400 ? { errorText: JSON.stringify(result.json) } : {})
          }))
        }
      }
    }
    vi.stubGlobal('window', window)
  }
  const settings = createDefaultSettings('/test')
  settings.textApi = {
    apiKey: 'test-key', apiType: protocol, useCustomBaseUrl: !official, customBaseUrl: 'https://proxy.example.test/v1'
  }
  const executeTool = vi.fn(async (id: string) => ({ ok: true, summary: id, payload: { ok: true, id } }))
  const emit = vi.fn()
  const params: StreamTextParams = {
    requestId: 'turn', sessionId: 'session', itemId: 'assistant', settings, model: 'synthetic-model',
    controlMode: 'fill_prompt', history: [{
      id: 'user', mode: 'text', role: 'user', createdAt: 1, content: 'Complete the workflow and summarize the result.'
    }], generatedDir: '/test', signal: new AbortController().signal, emit, executeTool
  }
  const run = () => host === 'desktop' ? runTextStreamWithRetry(params) : runTextStreamNativeWithRetry(params)
  return { requests, executeTool, emit, params, run }
}

function calls(protocol: TextProtocol, ids: string[]): Reply {
  if (protocol === 'responses') {
    const toolItems = ids.map((id) => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name: 'prepare_image_prompt', arguments: '{}' }))
    return { frames: [
      ...toolItems.flatMap((item, i) => [
        { type: 'response.output_item.added', output_index: i + 1, item: { ...item, arguments: '' } },
        { type: 'response.function_call_arguments.delta', item_id: item.id, delta: '{' },
        { type: 'response.function_call_arguments.done', item_id: item.id, arguments: '{}' },
        { type: 'response.output_item.done', output_index: i + 1, item }
      ]),
      { type: 'response.completed', response: {
        id: `resp_${ids[0]}`, status: 'completed', usage: { input_tokens: 200, output_tokens: 30 },
        output: [{ type: 'reasoning', id: `rs_${ids[0]}`, summary: [], encrypted_content: 'reasoning-state' }, ...toolItems]
      } }
    ] }
  }
  const tool_calls = ids.map((id, index) => ({ index, id, type: 'function', function: { name: 'prepare_image_prompt', arguments: '{}' } }))
  return { frames: [
    { choices: [{ delta: { reasoning_content: 'Work through the next step.', tool_calls }, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 200, completion_tokens: 30 } },
    { choices: [], usage: { prompt_tokens: 200, completion_tokens: 30 } },
    '[DONE]'
  ] }
}

function answer(protocol: TextProtocol): Reply {
  return protocol === 'responses' ? { json: {
    status: 'completed', id: 'resp_final', usage: { input_tokens: 250, output_tokens: 20 },
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Final answer.' }] }]
  } } : { frames: [
    { choices: [{ delta: { content: 'Final answer.' }, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
    { usage: { prompt_tokens: 250, completion_tokens: 20 }, choices: [] }
  ] }
}

const hosts: Host[] = ['desktop', 'android']
const protocols: TextProtocol[] = ['responses', 'chat_completions']
const combinations = hosts.flatMap((host) => protocols.map((protocol) => ({ host, protocol })))

afterEach(() => vi.unstubAllGlobals())

describe.each(combinations)('$host $protocol text continuation', ({ host, protocol }) => {
  it('completes more than ten tool rounds and retains each provider’s continuation state', async () => {
    const totalCalls = 12
    const system = createHarness(host, protocol, (body, index) => {
      if (index > 0) {
        const input = (body.input || body.messages) as Data[]
        const lastId = `call_${index - 1}`
        expect(input.at(-1)).toMatchObject(protocol === 'responses'
          ? { type: 'function_call_output', call_id: lastId }
          : { role: 'tool', tool_call_id: lastId })
        expect(input.at(-2)).toMatchObject(protocol === 'responses'
          ? { type: 'function_call', call_id: lastId }
          : { role: 'assistant', reasoning_content: 'Work through the next step.' })
        if (protocol === 'responses') expect(input.at(-3)).toMatchObject({ type: 'reasoning', id: `rs_${lastId}` })
      }
      return index < totalCalls ? calls(protocol, [`call_${index}`]) : answer(protocol)
    })
    const result = await system.run()
    expect(result.text).toBe('Final answer.')
    expect(result.usage).toMatchObject({ inputTokens: 250, outputTokens: 380 })
    expect(system.executeTool).toHaveBeenCalledTimes(totalCalls)
  })

  it('retries a truncated tool stream before execution and never replays previous tools', async () => {
    const system = createHarness(host, protocol, (_body, index) => {
      if (index === 0) return calls(protocol, ['first'])
      if (index === 1) return { frames: protocol === 'responses' ? [{
        type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_partial', call_id: 'partial' }
      }] : [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'partial', function: { arguments: '{' } }] } }] }] }
      if (index === 2) return calls(protocol, ['second'])
      return answer(protocol)
    })
    expect((await system.run()).text).toBe('Final answer.')
    expect(system.requests[1]).toEqual(system.requests[2])
    expect(system.executeTool.mock.calls.map(([id]) => id)).toEqual(['first', 'second'])
    expect(system.emit.mock.calls.filter(([ev]) => ev.type === 'retry')).toHaveLength(1)
  })

  it('uses a final answer round after the configured tool call limit', async () => {
    const system = createHarness(host, protocol, (body, index) => {
      if (index === 0) return calls(protocol, ['one', 'two', 'three'])
      expect(body.tools).toBeUndefined()
      const input = (body.input || body.messages) as Data[]
      expect(input.at(-1)?.content).toContain('final answer')
      expect(JSON.stringify(input.at(-2))).toContain('Tool call limit reached')
      return answer(protocol)
    })
    system.params.maxToolCalls = 2
    expect((await system.run()).text).toBe('Final answer.')
    expect(system.executeTool.mock.calls.map(([id]) => id)).toEqual(['one', 'two'])
  })

  it('surfaces an EOF after visible output and blocks whole-turn retry and failover', async () => {
    const system = createHarness(host, protocol, (_body, index) => index === 0 ? calls(protocol, ['once']) : {
      frames: protocol === 'responses'
        ? [{ type: 'response.output_text.delta', delta: 'Unfinished answer' }]
        : [{ choices: [{ delta: { content: 'Unfinished answer' }, finish_reason: null }] }]
    })
    const failure: unknown = await system.run().catch((error) => error)
    expect(failure).toMatchObject({ message: expect.stringContaining('closed before'), partialUsage: expect.any(Object) })
    expect(canFailoverTextTurn(failure)).toBe(false)
    expect(system.executeTool).toHaveBeenCalledTimes(1)
    expect(system.requests).toHaveLength(2)
  })
})

it.each(hosts)('falls back to manual Responses replay if the stored response is rejected on %s', async (host) => {
  const system = createHarness(host, 'responses', (body, index) => {
    if (index === 0) return calls('responses', ['once'])
    if (index === 1) {
      expect(body.previous_response_id).toBe('resp_once')
      expect(body.input).toMatchObject([{ type: 'function_call_output', call_id: 'once' }])
      return { status: 404, json: { error: { message: 'previous_response_id not found' } } }
    }
    expect(body.previous_response_id).toBeUndefined()
    expect((body.input as Data[]).at(-2)).toMatchObject({ type: 'function_call', call_id: 'once' })
    return answer('responses')
  }, true)
  expect((await system.run()).text).toBe('Final answer.')
  expect(system.executeTool).toHaveBeenCalledTimes(1)
})

it.each(hosts)('reports an explicit Responses incomplete status on %s', async (host) => {
  const system = createHarness(host, 'responses', () => ({ frames: [{
    type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }
  }] }))
  await expect(system.run()).rejects.toThrow('max_output_tokens')
  expect(system.requests).toHaveLength(1)
  expect(system.executeTool).not.toHaveBeenCalled()
})

it.each(hosts)('retains tool output when a Chat gateway rejects the reasoning_content extension on %s', async (host) => {
  const system = createHarness(host, 'chat_completions', (body, index) => {
    if (index === 0) return calls('chat_completions', ['once'])
    const input = body.messages as Data[]
    expect(input.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'once' })
    if (index === 1) {
      expect(input.at(-2)).toHaveProperty('reasoning_content')
      return { status: 400, json: { error: { message: 'Unknown parameter reasoning_content' } } }
    }
    expect(input.at(-2)).not.toHaveProperty('reasoning_content')
    return answer('chat_completions')
  })
  expect((await system.run()).text).toBe('Final answer.')
  expect(system.executeTool).toHaveBeenCalledTimes(1)
})

it('does not wait indefinitely after Chat emits an explicit finish without closing the stream', async () => {
  vi.useFakeTimers()
  try {
    const system = createHarness('desktop', 'chat_completions', () => ({
      frames: answer('chat_completions').frames?.slice(0, 2), holdOpen: true
    }))
    const pending = system.run()
    await vi.advanceTimersByTimeAsync(2_010)
    await expect(pending).resolves.toMatchObject({ text: 'Final answer.' })
  } finally {
    vi.useRealTimers()
  }
})
