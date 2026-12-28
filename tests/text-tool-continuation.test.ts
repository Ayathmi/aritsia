import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeSafeAgentTool, type AgentToolContext } from '../src/main/agent-executor'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runTextStreamNativeWithRetry } from '../src/core/android-openai'
import { createDefaultSettings } from '../src/core/pure-engine'
import { makeMarkdownAttachment } from '../src/core/markdown-file'
import { auditBody } from '../src/shared/request-audit'
import { activeContextTokens, contextTotal } from '../src/core/token-usage'
import { canFailoverTextTurn, type TextProtocol } from '../src/core/text-turn'
import { runTextStreamWithRetry, type StreamTextParams } from '../src/main/openai-service'

type Host = 'desktop' | 'android'
type Data = Record<string, unknown>
type Reply = { frames?: Array<Data | '[DONE]'>; json?: Data; status?: number; holdOpen?: boolean }

function createHarness(host: Host, protocol: TextProtocol, reply: (body: Data, index: number) => Reply, official = false) {
  const requests: Data[] = []
  const endpoints: Array<{ url: string; headers: Headers }> = []
  const next = (body: string) => {
    const payload = JSON.parse(body) as Data
    requests.push(payload)
    return reply(payload, requests.length - 1)
  }
  if (host === 'desktop') {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      endpoints.push({ url, headers: new Headers(init.headers) })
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
          const params = JSON.parse(encoded) as { body: string; requestId: string; textProtocol: string; url: string; headers: Record<string, string> }
          endpoints.push({ url: params.url, headers: new Headers(params.headers) })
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
  return { endpoints, requests, executeTool, emit, params, run }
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

describe.each(hosts)('%s Markdown uploads', host => {
  const source = '# 星图\r\n\r\n|键|值|\n|--|--|\n|名|Orion|\n\n```ts\n  const n = 42\n```\n'
  const file = makeMarkdownAttachment('md', '星图.md', '/private-not-uploaded/星图.md', new TextEncoder().encode(source), 'zh_CN')
  const success = (protocol: TextProtocol): Reply => protocol === 'gemini'
    ? { frames: [{ candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] }] }
    : answer(protocol)

  it.each(['responses', 'chat_completions', 'gemini'] as const)('sends the selected contents on %s without a local path', async protocol => {
    const system = createHarness(host, protocol, () => success(protocol))
    Object.assign(system.params.history[0], { content: '', attachments: [file] })
    await system.run()
    expect(system.requests).toHaveLength(1)
    const body = system.requests[0]
    const message = ((body.input ?? body.messages ?? body.contents) as Data[]).at(-1)!
    const parts = (message.content ?? message.parts) as Data[]
    expect(message.role).toBe('user')
    expect(JSON.stringify(body)).not.toContain('private-not-uploaded')
    expect(JSON.stringify(parts)).toContain('星图.md')
    const encoded = Buffer.from(source).toString('base64')
    if (protocol === 'responses') {
      expect(parts).toEqual([{ type: 'input_file', filename: file.name, file_data: 'data:text/markdown;base64,' + encoded }])
    } else if (protocol === 'gemini') {
      expect(parts.at(-1)).toEqual({ inlineData: { mimeType: 'text/plain', data: encoded } })
    } else {
      expect(parts[0]).toMatchObject({ type: 'text', text: expect.stringContaining(source) })
      expect(parts[0].text).toContain('source="markdown_document"')
    }
    const audited = auditBody(JSON.stringify(message))
    expect(audited).not.toContain('Orion')
    expect(audited).not.toContain(encoded)
  })

  it.each(['responses', 'gemini'] as const)('sends text once when a %s gateway explicitly rejects document parts', async protocol => {
    const system = createHarness(host, protocol, (_, index) => index === 0
      ? { status: 400, json: { error: { message: 'Unsupported ' + (protocol === 'gemini' ? 'text/plain' : 'input_file') } } }
      : success(protocol))
    system.params.history[0].attachments = [file]
    await system.run()
    expect(system.requests).toHaveLength(2)
    const retry = system.requests[1]
    const message = ((retry.input ?? retry.contents) as Data[]).at(-1)!
    const parts = (message.content ?? message.parts) as Data[]
    expect(parts.filter(part => String(part.text).includes(source))).toHaveLength(1)
    expect(parts[0].text).toBe(system.params.history[0].content)
    expect(JSON.stringify(message)).not.toContain(Buffer.from(source).toString('base64'))
    expect(file.markdownText).toBe(source)
  })
})

it.each(hosts)('waits for valid chat usage after a zero-filled finish frame on %s', async host => {
  const system = createHarness(host, 'chat_completions', () => ({ frames: [
    { choices: [{ delta: { content: 'OK' } }], usage: { prompt_tokens: 1400, completion_tokens: 2 } },
    { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0 } },
    { choices: [], usage: { prompt_tokens: 0, completion_tokens: 11, total_tokens: 1411 } },
    '[DONE]'
  ] }))
  expect((await system.run()).usage).toMatchObject({
    inputTokens: 1400, outputTokens: 11, contextTokens: 1411, totalTokens: 1411, contextEstimated: false
  })
})

it.each(hosts)('keeps separate Gemini input, tool and thinking counts across partial frames on %s', async host => {
  const system = createHarness(host, 'gemini', () => ({ frames: [
    { candidates: [{ content: { parts: [{ text: 'answer' }] } }], usageMetadata: {
      promptTokenCount: 1250, toolUsePromptTokenCount: 325, thoughtsTokenCount: 40, candidatesTokenCount: 8
    } },
    { candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1250, candidatesTokenCount: 20 } },
    { usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0 } }
  ] }))
  const { usage } = await system.run()
  expect(usage).toMatchObject({ inputTokens: 1575, outputTokens: 60, reasoningTokens: 40, contextTokens: 1635 })
  expect(contextTotal(usage.contextBreakdown!)).toBe(1635)
})

it.each(hosts)('estimates missing counts instead of displaying zero for a real response on %s', async host => {
  const system = createHarness(host, 'responses', () => ({ json: {
    status: 'completed', usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'reply' }] }]
  } }))
  const { usage } = await system.run()
  expect(usage.inputTokens).toBeGreaterThan(0)
  expect(usage.outputTokens).toBeGreaterThan(0)
  expect(usage.contextEstimated).toBe(true)
  expect(contextTotal(usage.contextBreakdown!)).toBe(usage.totalTokens)
})

it.each(hosts)('keeps a sanitized request record per failed and recovered text exchange on %s', async (host) => {
  const system = createHarness(host, 'chat_completions', (_, index) => index === 0
    ? { status: 503, json: { error: { message: 'busy test-key', code: 'capacity' } } }
    : answer('chat_completions'))
  const recordNetwork = vi.fn()
  system.params.audit = { recordNetwork }
  expect((await system.run()).text).toBe('Final answer.')
  const rows = recordNetwork.mock.calls.map(([row]) => row)
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({
    requestId: 'turn', kind: 'text', status: 'error', method: 'POST', attempt: 1,
    statusCode: 503, error: expect.stringContaining('busy'), durationMs: expect.any(Number),
    url: 'https://proxy.example.test/v1/chat/completions', responseBody: expect.stringContaining('capacity')
  })
  expect(rows[1]).toMatchObject({ requestId: 'turn', status: 'ok', attempt: 2, statusCode: 200 })
  expect(rows[0].requestBody).toContain('Complete the workflow')
  expect(JSON.stringify(rows)).not.toContain('test-key')
})

describe('desktop chat → generate_image → native Gemini', () => {
  it('uses a raster default, returns all layer IDs, and does not merge a background alone into a PSD', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aritsia-image-layers-'))
    const primaryPsdPath = join(dir, 'original.psd')
    const parts = ['QUJD', 'REVG', 'R0hJ'].map(data => ({ inlineData: { mimeType: 'image/png', data } }))
    const { params, requests } = createHarness('desktop', 'chat_completions', () => ({
      json: { candidates: [{ content: { parts } }] }
    }))
    params.settings.imageApi.apiType = 'gemini'
    const call = vi.fn(async () => ({ width: 1024, height: 1024 }))
    const ctx = {
      ...params, controlMode: 'auto_generate', generatedDir: dir, generatedCountThisTurn: 0, generatedImages: new Map(),
      imageModel: 'gemini-nano-banana-3', primaryPsdPath,
      imageDefaults: { n: 1, size: 'auto', quality: 'auto', background: 'auto', geminiLayerMode: 'raster' },
      storage: { getWorkspace: () => null, getStorageRoot: () => dir, getPsdLayerCacheDir: () => dir },
      emitText: params.emit, usageStore: { record: vi.fn() }, python: { call }
    } as unknown as AgentToolContext
    try {
      writeFileSync(primaryPsdPath, '')
      const response = await executeSafeAgentTool('draw', 'generate_image', '{"prompt":"A lighthouse"}', ctx)
      expect(requests).toHaveLength(1)
      expect(response.payload).toMatchObject({
        ok: true, imageCount: 3,
        images: parts.map((_, index) => ({ image_id: expect.any(String), layer: { count: 3, index } }))
      })
      expect(ctx.generatedImages.size).toBe(3)
      expect(call).not.toHaveBeenCalledWith('merge_image_into_psd', expect.anything())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([200, 403, 503])('routes the selected image provider and handles HTTP %i', async (status) => {
    const dir = mkdtempSync(join(tmpdir(), 'aritsia-image-tool-'))
    const prompt = '水墨风格的江南小镇，清晨薄雾'
    let attempts = 0
    const harness = createHarness('desktop', 'chat_completions', (body, index) => {
      if (index === 0) return { frames: [{ choices: [{ delta: { tool_calls: [{
        index: 0, id: 'draw', type: 'function',
        function: { name: 'generate_image', arguments: JSON.stringify({ prompt, size: '16:9', quality: 'high' }) }
      }] }, finish_reason: 'tool_calls' }] }] }
      if (!body.contents) return answer('chat_completions')
      // A second POST would succeed, exposing any unintended replay after a 403.
      if (++attempts === 1 && status !== 200) return { status, json: { error: { message: '服务拥挤请重试' } } }
      return { json: { candidates: [{ finishReason: 'STOP', content: { parts: [
        { inlineData: { mimeType: 'image/jpeg', data: '/9j/2Q==' } }
      ] } }] } }
    })
    const { params, endpoints, requests } = harness
    params.settings.providers = [{
      id: 'chat', name: 'Chat', apiKey: 'text-key', textApiType: 'chat_completions',
      imageApiType: 'images', useCustomBaseUrl: true, customBaseUrl: 'https://text.example/v1', models: []
    }, {
      id: 'art', name: 'Art', apiKey: 'art-key', textApiType: 'gemini',
      imageApiType: 'gemini', useCustomBaseUrl: true, customBaseUrl: 'https://creative.tokenfree.dev', models: []
    }]
    params.providerId = params.settings.defaultImageProviderId = 'chat'
    params.controlMode = 'auto_generate'
    const ctx = {
      ...params, generatedDir: dir, generatedCountThisTurn: 0, generatedImages: new Map(),
      imageProviderId: 'art', imageModel: 'gemini-3-pro-image',
      imageDefaults: { n: 1, size: 'auto', quality: 'auto', background: 'auto' },
      storage: { getWorkspace: () => null, getStorageRoot: () => dir, getPsdLayerCacheDir: () => dir },
      emitText: params.emit, usageStore: { record: vi.fn() }, python: { call: async () => ({ width: 2048, height: 1152 }) }
    } as unknown as AgentToolContext
    params.executeTool = (id, name, args) => executeSafeAgentTool(id, name, args, ctx)
    try {
      expect((await harness.run()).text).toBe('Final answer.')
      expect(attempts).toBe(status === 503 ? 2 : 1)
      const retries = harness.emit.mock.calls.map(([event]) => event).filter((event) => event.type === 'retry')
      expect(retries).toHaveLength(status === 503 ? 1 : 0)
      if (status === 503) expect(retries[0]).toMatchObject({
        itemId: params.itemId, requestId: params.requestId, retryAttempt: 1, retryLimit: 5,
        error: '503: 服务拥挤请重试'
      })
      expect(endpoints[1].url).toBe('https://creative.tokenfree.dev/v1beta/models/gemini-3-pro-image:generateContent')
      expect(endpoints[1].headers.get('authorization')).toBe('Bearer art-key')
      expect(endpoints[1].headers.get('content-type')).toBe('application/json')
      expect(requests[1]).toMatchObject({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '2K' } }
      })
      expect(endpoints.at(-1)?.url).toBe('https://text.example/v1/chat/completions')
      expect(ctx.generatedImages.size).toBe(status === 403 ? 0 : 1)
      if (status === 403) expect(JSON.stringify(requests.at(-1))).toContain('服务拥挤请重试')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.each(hosts)('%s native Gemini turns', (host) => {
  it('preserves a signed call across a context length rejection', async () => {
    const part = { functionCall: { id: 'image', name: 'prepare_image_prompt', args: {} }, thoughtSignature: 'opaque-signature' }
    const system = createHarness(host, 'gemini', (_, index) => {
      if (!index) return { json: { candidates: [{ content: { parts: [part] }, finishReason: 'STOP' }] } }
      if (index === 1) return { status: 400, json: { error: { message: 'maximum context length exceeded' } } }
      return { json: { candidates: [{ content: { parts: [{ text: 'Done!' }] }, finishReason: 'STOP' }] } }
    })
    system.params.history.unshift(
      { id: 'old', mode: 'text', role: 'user', createdAt: 0, content: 'original request' },
      { id: 'reply', mode: 'text', role: 'assistant', createdAt: 0, content: 'earlier text '.repeat(7000) }
    )
    const outcome = await system.run()
    expect(outcome.text).toBe('Done!')
    expect(system.executeTool).toHaveBeenCalledTimes(1)
    expect(system.requests).toHaveLength(3)
    expect((system.requests[2].contents as Data[]).slice(-2)).toEqual([
      { role: 'model', parts: [part] },
      { role: 'user', parts: [{ functionResponse: { name: 'prepare_image_prompt', id: 'image', response: { ok: true, id: 'image' } } }] }
    ])
  })

  it('uses signed parallel function calls, grouped replies, and the native streaming endpoint', async () => {
    const thought = { thought: true, text: 'Plan.' }
    const first = { functionCall: { id: 'first', name: 'prepare_image_prompt', args: { prompt: 'A' } }, thoughtSignature: 'first-sig' }
    const second = { functionCall: { name: 'prepare_image_prompt', args: { prompt: 'B' } } }
    const signedTail = { thoughtSignature: 'tail-sig' }
    const system = createHarness(host, 'gemini', (_body, index) => index === 0 ? {
      frames: [
        { candidates: [{ content: { parts: [thought, first] } }] },
        { candidates: [{ content: { parts: [second] }, finishReason: 'STOP' }] },
        { candidates: [{ content: { parts: [signedTail] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 25 } }
      ]
    } : {
      json: {
        responseId: 'final-turn',
        candidates: [{ content: { parts: [{ text: 'Done!' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 10 }
      }
    }, true)
    system.params.model = 'models/gemini-3.1-pro-preview'
    system.params.reasoningEffort = 'medium'
    const result = await system.run()
    expect(system.endpoints[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse')
    expect(system.endpoints[0].headers.get('x-goog-api-key')).toBe('test-key')
    expect(system.endpoints[0].headers.has('authorization')).toBe(false)
    expect(system.requests[0]).toMatchObject({
      systemInstruction: { parts: [{ text: expect.any(String) }] },
      generationConfig: { thinkingConfig: { thinkingLevel: 'MEDIUM', includeThoughts: true } },
      tools: [{ functionDeclarations: expect.arrayContaining([
        expect.objectContaining({ name: 'prepare_image_prompt', parametersJsonSchema: expect.any(Object) })
      ]) }]
    })
    expect(system.requests[0]).not.toHaveProperty('messages')
    expect(system.requests[0]).not.toHaveProperty('stream')
    const calls = system.executeTool.mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0][0]).toBe('first')
    expect(calls[1][0]).not.toBe('first')
    expect((system.requests[1].contents as Data[]).slice(-2)).toEqual([
      { role: 'model', parts: [thought, first, second, signedTail] },
      { role: 'user', parts: [
        { functionResponse: { id: 'first', name: 'prepare_image_prompt', response: { ok: true, id: 'first' } } },
        { functionResponse: { name: 'prepare_image_prompt', response: { ok: true, id: calls[1][0] } } }
      ] }
    ])
    expect(result).toMatchObject({
      text: 'Done!', reasoning: 'Plan.', responseId: 'final-turn',
      usage: { inputTokens: 300, outputTokens: 85, reasoningTokens: 25, contextTokens: 210, totalTokens: 385 }
    })
    expect(contextTotal(result.usage.contextBreakdown!)).toBe(210)
  })

  it('ends tool calls at the task limit and preserves the last function response', async () => {
    const system = createHarness(host, 'gemini', (_body, index) => ({
      frames: [{ candidates: [{ finishReason: 'STOP', content: { parts: [
        index === 0 ? { functionCall: { name: 'prepare_image_prompt' } } : { text: 'Complete' }
      ] } }] }]
    }))
    system.params.maxToolCalls = 1
    system.params.model = 'gemini-2.5-flash'
    system.params.reasoningEffort = 'low'
    expect((await system.run()).text).toBe('Complete')
    expect(system.requests[0]).toMatchObject({ generationConfig: { thinkingConfig: { thinkingBudget: 1024 } } })
    expect(system.requests[1]).not.toHaveProperty('tools')
    expect(JSON.stringify(system.requests[1].systemInstruction)).toContain('final answer')
    expect(JSON.stringify((system.requests[1].contents as Data[]).at(-1))).toContain('functionResponse')
    expect(system.executeTool).toHaveBeenCalledTimes(1)
  })

  it('reports a blocked prompt without retrying it or invoking a tool', async () => {
    const system = createHarness(host, 'gemini', () => ({ frames: [{ promptFeedback: { blockReason: 'SAFETY' } }] }))
    await expect(system.run()).rejects.toThrow('SAFETY')
    expect(system.requests).toHaveLength(1)
    expect(system.executeTool).not.toHaveBeenCalled()
  })
})

describe.each(combinations)('$host $protocol text continuation', ({ host, protocol }) => {
  it('keeps the full conversation visible when a relay bills only the short follow-up', async () => {
    const system = createHarness(host, protocol, () => answer(protocol))
    system.params.history.unshift(
      { id: 'first', mode: 'text', role: 'user', createdAt: 0, content: 'Project cobalt: keep the original palette.' },
      { id: 'reply', mode: 'text', role: 'assistant', createdAt: 0, content: 'Layer specifications. '.repeat(1500) }
    )
    const { usage } = await system.run()
    const raw = JSON.stringify(system.requests[0])
    expect(raw).toContain('Project cobalt')
    expect(raw).toContain('Layer specifications.')
    expect(raw).toContain('Complete the workflow')
    expect(usage).toMatchObject({ inputTokens: 250, outputTokens: 20, totalTokens: 270 })
    expect(activeContextTokens(usage)).toBeGreaterThan(3000)
    expect(usage.replayedContext!.conversation).toBeGreaterThan(3000)
  })
  it('shrinks a rejected continuation without repeating parallel tools or dropping their results', async () => {
    const system = createHarness(host, protocol, (_, index) => {
      if (!index) return calls(protocol, ['first', 'second'])
      if (index === 1) return { status: 413, json: { error: { message: 'Request Entity Too Large' } } }
      return answer(protocol)
    })
    system.params.history.unshift(
      { id: 'old', mode: 'text', role: 'user', createdAt: 0, content: 'Keep the heading' },
      { id: 'long', mode: 'text', role: 'assistant', createdAt: 0, content: 'earlier text '.repeat(7000) + 'last detail' }
    )
    const { usage, text } = await system.run()
    expect(text).toBe('Final answer.')
    expect(system.executeTool).toHaveBeenCalledTimes(2)
    expect(system.requests).toHaveLength(3)
    const retry = JSON.stringify(system.requests[2])
    expect(retry.length).toBeLessThan(JSON.stringify(system.requests[1]).length / 2)
    expect(retry).toContain('Complete the workflow')
    expect(retry).toContain('last detail')
    const retryItems = (system.requests[2].input ?? system.requests[2].messages) as Data[]
    expect(retryItems.slice(-2).map(item => item.call_id ?? item.tool_call_id)).toEqual(['first', 'second'])
    expect(usage).toMatchObject({ totalTokens: 500, contextTokens: 270, contextReduced: true })
    expect(contextTotal(usage.contextBreakdown!)).toBe(270)
  })

  it('surfaces a 413 once when only the required input remains', async () => {
    const system = createHarness(host, protocol, () => ({ status: 413, json: { error: { message: 'Too large' } } }))
    await expect(system.run()).rejects.toThrow()
    expect(system.requests).toHaveLength(1)
    expect(system.executeTool).not.toHaveBeenCalled()
  })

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
    expect(result.usage).toMatchObject({ inputTokens: 2650, outputTokens: 380, contextTokens: 270, totalTokens: 3030 })
    expect(contextTotal(result.usage.contextBreakdown!)).toBe(270)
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
    const retries = system.emit.mock.calls.filter(([ev]) => ev.type === 'retry')
    expect(retries).toHaveLength(1)
    expect(retries[0][0]).toMatchObject({ retryAttempt: 1, retryLimit: 5, error: expect.stringMatching(/\S/) })
    expect(retries[0][0]).not.toHaveProperty('retryDelayMs')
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
