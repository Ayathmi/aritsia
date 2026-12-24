import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttachmentItem, TextApiType, TimelineItem } from '../src/shared/types'
import { prepareConversation } from '../src/core/conversation-prompt'
import { analyzeNextContext, compactionDecision } from '../src/core/context-tokens'
import { createDefaultSettings } from '../src/core/pure-engine'
import { boundToolOutput, fitRequest, isContextOverflow, wireBytes } from '../src/core/request-budget'
import { loadTokenCounter } from '../src/core/tokenizer'
import { contextTotal, measureRequest } from '../src/core/token-usage'
import { compactTextHistory } from '../src/main/ipc/auto-compaction'

const model = 'synthetic-model'
const baseUrl = 'https://proxy.example.test/v1'
function config(apiType: TextApiType = 'chat_completions') {
  const settings = createDefaultSettings('/test')
  settings.textApi = { apiType, apiKey: 'test-key', useCustomBaseUrl: true, customBaseUrl: baseUrl }
  settings.compactionStrategy = { keepRecentTurns: 4, preserveImages: true, preserveCodeBlocks: true, preservePinned: true }
  return settings
}
const item = (id: string, content: string, role: TimelineItem['role'] = 'user'): TimelineItem =>
  ({ id, role, content, mode: 'text', createdAt: 1 })
const image = (id: string): AttachmentItem => ({
  id, name: id + '.png', path: '/' + id, sourcePath: '/' + id, kind: 'image', mimeType: 'image/png', width: 320, height: 320
})
const options = { controlMode: 'fill_prompt' as const }
const protocols: TextApiType[] = ['chat_completions', 'responses', 'gemini']
afterEach(() => vi.unstubAllGlobals())

describe.each(protocols)('%s outbound context', protocol => {
  const settings = config(protocol)
  const key = protocol === 'gemini' ? 'contents' : protocol === 'responses' ? 'input' : 'messages'
  it('estimates the actual categories, sends current attachments and keeps older media by reference', async () => {
    const history: TimelineItem[] = [
      { ...item('u1', 'first'), attachments: [image('old')] },
      { ...item('a1', 'answer ![](data:image/png;base64,QUJD)', 'assistant'), reasoning: 'hidden-reasoning',
        toolCalls: [{ id: 'tool', name: 'prepare_image_prompt', status: 'completed', argsSummary: '',
          rawCommand: 'script-body', outputLog: 'massive-log', resultSummary: 'success' }] },
      { ...item('art', 'old artwork', 'image_result'), images: [{ id: 'saved-id', path: '/old-art' }] },
      { ...item('u2', 'latest'), attachments: [image('new1'), image('new2')] }
    ]
    const loadImage = vi.fn(async () => 'data:image/png;base64,' + 'Z'.repeat(8192))
    const prepared = await prepareConversation(history, model, settings, options, protocol, baseUrl, loadImage)
    expect(loadImage.mock.calls).toEqual([['/new1', false], ['/new2', false]])
    const body = { ...prepared.requestFields, [key]: prepared.initialInput, tools: prepared.tools }
    const encoded = JSON.stringify(body)
    expect(encoded).toContain('saved-id')
    expect(encoded).toContain('old.png')
    expect(encoded).toContain('latest')
    expect(encoded).not.toMatch(/massive-log|script-body|hidden-reasoning|QUJD/)
    expect(JSON.stringify(prepared.initialInput.at(-1))).not.toContain('old artwork')
    const forecast = await analyzeNextContext(history, model, settings, options)
    expect(forecast).toEqual(measureRequest(body, model, await loadTokenCounter(model)))
    for (const value of Object.values(forecast)) expect(value).toBeGreaterThan(0)
  })

  it('checks projected UTF-8 bytes even before enough messages exist for the keep count', async () => {
    const long = item('large', '墨色画布 '.repeat(16000), 'assistant')
    const history = [item('old', 'one'), long, item('current', 'two')]
    expect(await compactionDecision(history, model, settings, options)).toBe('force')
    expect(await compactionDecision(history, model, { ...settings, autoCompactionEnabled: false }, options)).toBe('keep')
    expect(await compactionDecision([item('current', long.content)], model, settings, options)).toBe('keep')
    const checkpoint: TimelineItem = { ...item('checkpoint', 'summary', 'system'),
      compactionSummary: { beforeItemId: 'current', summary: 'summary', compactedCount: 2, estimatedSavedTokens: 100 } }
    expect(await compactionDecision([...history.slice(0, -1), checkpoint, history[2]], model, settings, options)).toBe('keep')
  })

  it('protects the original prompt and attachments when resuming after an image delivery', async () => {
    const history: TimelineItem[] = [
      { ...item('request', 'original task'), attachments: [image('original')] },
      item('partial', 'progress '.repeat(9000), 'assistant'),
      { ...item('art', 'generated', 'image_result'), images: [{ id: 'saved-id', path: '/result' }] }
    ]
    const loadImage = vi.fn(async () => 'data:image/png;base64,QUJD')
    const { requestFields, initialInput, currentUserIndex } = await prepareConversation(
      history, model, settings, { ...options, currentUserId: 'request' }, protocol, baseUrl, loadImage)
    expect(loadImage.mock.calls).toEqual([['/original', false]])
    const body = { ...requestFields, [key]: initialInput }
    const fitted = fitRequest(body, model, text => text.length, 16384, initialInput.length, initialInput.length, { currentUserIndex })
    const request = JSON.stringify(fitted.request)
    expect(request).toContain('original task')
    expect(request).toContain('QUJD')
    expect(request).not.toContain('progress '.repeat(100))
  })
})

it('rolls a large prior exchange into bounded requests and sends the original follow-up exactly once', async () => {
  const settings = config()
  const history = [item('old', 'project X'), item('large', 'earlier material '.repeat(14000), 'assistant'), item('now', 'new question')]
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    requests.push(String(init.body))
    return Response.json({ choices: [{ message: { content: 'Remember project X' } }] })
  }))
  const emit = vi.fn()
  const effective = await compactTextHistory({
    history, requestId: 'req', itemId: 'a', sessionId: 's', workspaceId: 'w', model
  }, settings, new AbortController().signal, 's', emit, vi.fn())
  expect(requests.length).toBeGreaterThan(1)
  for (const request of requests) {
    expect(Buffer.byteLength(request)).toBeLessThanOrEqual(65536)
    expect(request).not.toContain('new question')
  }
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'compaction_done' }))
  expect(effective.map(it => it.content)).toEqual(['Remember project X', 'new question'])
  const { initialInput } = await prepareConversation(effective, model, settings, options, 'chat_completions', baseUrl)
  expect(JSON.stringify(initialInput).match(/new question/g)).toHaveLength(1)
  expect(JSON.stringify(initialInput)).not.toContain('earlier material')
  expect(history[1].content.length).toBeGreaterThan(200000)
})

it('keeps many tiny turns bounded without feeding the same active checkpoint back in', async () => {
  const history = Array.from({ length: 110 }, (_, i) => item(String(i), 'hi', i % 2 ? 'assistant' : 'user'))
  expect(await compactionDecision([...history, item('latest', 'next')], model, config(), options)).toBe('compact')
})

it('keeps the latest signed Gemini call and all siblings under context pressure', () => {
  const user = { role: 'user', parts: [{ text: 'latest' }] }
  const signed = { role: 'model', parts: ['a', 'b'].map(id => ({ functionCall: { id, name: 'test', args: {} }, thoughtSignature: id + '-sig' })) }
  const results = { role: 'user', parts: ['a', 'b'].map(id => ({ functionResponse: { id, name: 'test', response: { ok: true, id } } })) }
  const contents = [{ role: 'user', parts: [{ text: 'past '.repeat(10000) }] }, user, signed, results]
  const fitted = fitRequest({ contents }, model, text => text.length, 8192, 2, 2, { rejectedBytes: wireBytes(contents) })
  expect((fitted.request.contents as unknown[]).slice(-3)).toEqual([user, signed, results])
  expect(contextTotal(fitted.breakdown)).toBeLessThan(8192)
  expect(fitted.reduced).toBe(true)
  expect(contents[0].parts[0]).toEqual({ text: 'past '.repeat(10000) })
})

it('bounds replayable tool outputs while keeping identifiers and outcomes readable', () => {
  const output = boundToolOutput(JSON.stringify({ ok: true, image_id: 'art', data: 'A'.repeat(900000), status: 'ready' }))
  expect(wireBytes(output)).toBeLessThan(65536)
  expect(JSON.parse(output)).toMatchObject({ ok: true, image_id: 'art', status: 'ready', truncated: true })
  expect(output).not.toContain('A'.repeat(1000))
  expect(isContextOverflow({ status: 400, message: 'context_length_exceeded' })).toBe(true)
  expect(isContextOverflow({ status: 403, message: 'request too large' })).toBe(false)
})

it('retains the task goal and resume ledger when older tool groups and partial replies are too large', () => {
  const goal = { role: 'user', content: 'Draw all 200 layers.' }
  const ledger = { role: 'user', content: 'Do not repeat the 120 completed assets.' }
  const last = [
    { role: 'assistant', tool_calls: [{ id: 'latest', function: { name: 'generate_image', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'latest', content: '{"ok":true}' }
  ]
  const messages = [
    { role: 'system', content: 'system' }, goal, { role: 'assistant', content: 'partial '.repeat(18000) },
    ledger, { role: 'assistant', tool_calls: [{ id: 'old' }] }, { role: 'tool', tool_call_id: 'old', content: 'prior result' },
    ...last
  ]
  const fitted = fitRequest({ messages }, model, text => text.length, 8192, 3, 6, { currentUserIndex: 1 })
  expect(fitted.request.messages).toEqual([messages[0], goal, ledger, ...last])
  expect(fitted.over).toBe(false)
})

it('does not protect a giant historical answer as the next user prompt when the composer is empty', async () => {
  const history = [item('u', 'old'), item('a', 'past '.repeat(120000), 'assistant')]
  const breakdown = await analyzeNextContext(history, model, config(), options)
  expect(breakdown.conversation).toBeLessThan(5000)
  expect(history[1].content.length).toBe(600000)
})
