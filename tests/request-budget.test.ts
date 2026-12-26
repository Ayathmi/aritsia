import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttachmentItem, TextApiType, TimelineItem } from '../src/shared/types'
import { prepareConversation } from '../src/core/conversation-prompt'
import { analyzeNextContext, compactionDecision } from '../src/core/context-tokens'
import { buildTranscriptForCompaction, createDefaultSettings } from '../src/core/pure-engine'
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
  it('replays user answers, older tool outcomes and file names without hidden reasoning or arbitrary logs', async () => {
    const history: TimelineItem[] = [
      item('first', 'Use an indigo night sky'),
      { ...item('prior', '', 'assistant'), blocks: [
        { id: 'q', type: 'ask', ask: { askId: 'q', question: 'Which frame?', options: [],
          answer: 'frame 137', status: 'answered', createdAt: 1 } },
        { id: 'answer', type: 'text', text: 'Substitute the background' }
      ], toolCalls: [
        { id: 'page', name: 'list_workspace_files', argsSummary: 'filter: sky', status: 'completed',
          resultSummary: 'next_offset=256', outputLog: JSON.stringify({ files: [
            { relativePath: 'Assets/sky.png', path: '/private/full/path.png' }
          ] }) },
        ...Array.from({ length: 18 }, (_, n) => ({ id: String(n), name: 'inspect_art_file',
          status: 'completed' as const, argsSummary: 'layer-' + n, resultSummary: 'checked-' + n, outputLog: 'do not replay' }))
      ] },
      item('last', 'Continue')
    ]
    const request = await prepareConversation(history, model, settings, options, protocol, baseUrl)
    const json = JSON.stringify(request.initialInput)
    for (const text of ['indigo night sky', 'frame 137', 'Substitute the background', 'Assets/sky.png',
      'next_offset=256', 'checked-0', 'checked-17', 'Continue']) expect(json).toContain(text)
    expect(json).not.toMatch(/private\/full|do not replay/)
    expect(json.indexOf('frame 137')).toBeLessThan(json.indexOf('[Tool activity]'))
  })
  it('retains text and tool outcomes stored only in interleaved blocks, including during compaction', async () => {
    const history: TimelineItem[] = [item('u', 'inspect'), { ...item('a', '', 'assistant'), blocks: [
      { id: 'b', type: 'text', text: 'Final artifact' },
      { id: 'call', type: 'tool', toolCall: { id: 'call', name: 'inspect_art_file', status: 'completed',
        argsSummary: 'art.png', resultSummary: 'indigo sky' } },
      { id: 'r', type: 'reasoning', text: 'hidden reasoning' }
    ] }, item('cur', 'resume')]
    const request = await prepareConversation(history, model, settings, options, protocol, baseUrl)
    for (const text of [JSON.stringify(request.initialInput), buildTranscriptForCompaction(history)]) {
      expect(text).toContain('Final artifact')
      expect(text).toContain('indigo sky')
      expect(text).not.toContain('hidden reasoning')
    }
  })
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

it('does not discard small turns just because the timeline passed 96 messages', async () => {
  const history = Array.from({ length: 110 }, (_, i) => item(String(i), 'hi', i % 2 ? 'assistant' : 'user'))
  expect(await compactionDecision([...history, item('latest', 'next')], model, config(), options)).toBe('keep')
})

it('shortens older tool results before evicting the earlier user instruction or breaking any call pairs', () => {
  const messages = [
    { role: 'user', content: 'Use only navy' }, { role: 'assistant', content: 'Understood' },
    { role: 'user', content: 'Continue' }, { role: 'assistant', tool_calls: [{ id: 'first' }] },
    { role: 'tool', tool_call_id: 'first', content: JSON.stringify({ ok: true, text: 'large '.repeat(3000) }) },
    { role: 'assistant', tool_calls: [{ id: 'second' }] },
    { role: 'tool', tool_call_id: 'second', content: '{"ok":true,"text":"Keep the latest result"}' }
  ]
  const fitted = fitRequest({ messages }, model, s => s.length, 8192, 3, 5)
  const input = fitted.request.messages as {content: string}[]
  expect(input).toHaveLength(7)
  expect(input[0]).toEqual(messages[0])
  expect(JSON.parse(input[4].content)).toMatchObject({ ok: true, truncated: true })
  expect(input.slice(-2)).toEqual(messages.slice(-2))
  expect(fitted.over).toBe(false)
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
