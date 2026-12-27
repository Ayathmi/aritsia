import { afterEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { allAnswerItems, changeAnswer, lastSentMessage } from '../src/shared/answer-versions'
import { mergeSessionActivity } from '../src/shared/session-activity'
import { createDefaultSettings } from '../src/core/pure-engine'
import type { Session, TimelineItem, ImageGenerationParams } from '../src/shared/types'
import { useAppStore } from '../src/renderer/store/useAppStore'
import { AnswerPager } from '../src/renderer/components/Chat/AnswerEditing'

const initial = useAppStore.getState()
afterEach(() => {
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

const attachment = { id: 'file', name: 'source.png', path: 'source.png', sourcePath: 'source.png',
  mimeType: 'image/png', kind: 'image' as const }
const params: ImageGenerationParams = { model: 'image', prompt: 'blue sky', negativePrompt: 'red',
  quality: 'high', background: 'auto', n: 3, seed: 42, size: '1536x1024', attachments: [attachment] }
const image: TimelineItem = { id: 'result', role: 'image_result', mode: 'image', content: params.prompt,
  createdAt: 3, imageParams: params, images: [{ id: 'sky', path: 'sky.png' }], imageOrigin: 'tool' }
const first: TimelineItem = { id: 'first', role: 'user', mode: 'text', content: 'Base instructions', createdAt: 0 }
const prompt: TimelineItem = { ...first, id: 'prompt', content: 'Old request', createdAt: 1, attachments: [attachment] }
const reply: TimelineItem = { id: 'reply', role: 'assistant', mode: 'text', content: 'Old answer', createdAt: 2 }
const version = (items: TimelineItem[] = [first, prompt, reply, image]): Session => ({
  id: 'chat', workspaceId: 'ws', title: 'Title', folderName: 'chat', kind: 'chat', stage: 'b',
  started: true, hasError: false, unreadDone: false, status: 'active', contextUsedTokens: 500,
  selectedTextModel: 'text', selectedImageModel: 'image', updatedAt: 1, createdAt: 0, items,
  lastResponseId: 'old-response'
})
function setup(session = version(), child = false) {
  const sendText = vi.fn().mockResolvedValue({ ok: true })
  const generateImage = vi.fn().mockResolvedValue({ ok: true })
  let stored = session
  const save = vi.fn(async (next: Session) => {
    stored = JSON.parse(JSON.stringify(mergeSessionActivity(stored, next)))
    return stored
  })
  vi.stubGlobal('window', { aritsia: { session: { save }, openai: { sendText, generateImage } } })
  useAppStore.setState({ settings: createDefaultSettings('storage'), activeSessionId: session.id,
    sessions: [session], activeAgentBySession: child ? { chat: 'child' } : {},
    composerPrompt: 'Unsent draft', composerAttachments: [{ ...attachment, id: 'draft' }],
    showToast: vi.fn() })
  const st = useAppStore.getState()
  const read = () => useAppStore.getState().sessions[0]
  const reload = () => useAppStore.setState({ sessions: [stored] })
  const finish = (answer: string) => {
    const id = child ? 'child' : 'chat'
    const { itemId, requestId, sessionId } = useAppStore.getState().activeTextTasks[id]
    const event = { itemId, requestId, sessionId, agentId: id }
    st.handleTextEvent({ ...event, type: 'text_delta', delta: answer })
    st.handleTextEvent({ ...event, type: 'done', responseId: answer })
  }
  return { read, reload, finish, st, sendText, generateImage }
}

it('edits the last user request with its attachments and restores hidden images and tasks on reload', async () => {
  const original = version()
  original.agentTasks = [{ agentId: 'chat', sessionId: 'chat', id: 'task', userItemId: 'prompt', title: 'Old task',
    images: 1, model: 'text', imageModel: 'image', workspaceId: 'ws', operations: [], status: 'completed',
    mode: 'read_only', limits: {}, calls: 1, estimatedUSD: 0, tokens: 500, createdAt: 0, updatedAt: 1 }]
  const { read, reload, finish, st, sendText } = setup(original)
  await st.sendTextMessage('Not allowed', [], { editItemId: first.id })
  expect(sendText).not.toHaveBeenCalled()
  await st.sendTextMessage('New request', undefined, { editItemId: prompt.id })
  const sent = sendText.mock.calls[0][0]
  expect(sent.history).toEqual([first, expect.objectContaining({ content: 'New request', attachments: [attachment] })])
  expect(JSON.stringify(sent)).not.toMatch(/Old request|Old answer|sky.png|Unsent draft|old-response/)
  expect(useAppStore.getState()).toMatchObject({ composerPrompt: 'Unsent draft', composerAttachments: [{ id: 'draft' }] })
  const newer = read().items[1].id
  await st.selectAnswer('chat', newer, 0)
  expect(read().items[1].id).toBe(newer) // still streaming
  finish('New answer')
  reload()
  expect(read().agentTasks).toEqual([])
  expect(read().items.at(-1)?.content).toBe('New answer')
  expect(read().lastResponseId).toBe('New answer')
  expect([...allAnswerItems(read())].map(it => it.id)).toHaveLength(6)
  await st.selectAnswer('chat', newer, 0)
  reload()
  expect(read()).toMatchObject({ items: original.items, agentTasks: original.agentTasks, contextUsedTokens: 500,
    lastResponseId: 'old-response' })
  expect(sendText).toHaveBeenCalledOnce()
  await st.sendTextMessage('Continue', [])
  expect(sendText.mock.calls[1][0].history.slice(0, -1)).toEqual(original.items)
  finish('Continuation')
  await st.selectAnswer('chat', prompt.id, 1)
  expect(read().items.at(-1)?.content).toBe('New answer')
  await st.selectAnswer('chat', newer, 0)
  expect(read().items.at(-1)?.content).toBe('Continuation')
  expect(sendText).toHaveBeenCalledTimes(2)
})

it('supports more than two answers, including editing from the first page', async () => {
  const { read, finish, st } = setup()
  await st.sendTextMessage('B', [], { editItemId: prompt.id })
  finish('answer B')
  await st.selectAnswer('chat', read().items[1].id, 0)
  await st.sendTextMessage('C', [], { editItemId: prompt.id })
  finish('answer C')
  const key = read().items[1].id
  const choices = read().answerVersions![key]
  expect(choices.selected).toBe(2)
  const html = renderToStaticMarkup(<AnswerPager locale="zh_CN" choices={choices} disabled={false} onPage={vi.fn()} />)
  expect(html).toContain('3 / 3')
  expect(html).toContain('上一个回答')
  expect(html).toContain('下一个回答')
  expect(changeAnswer(read(), read(), key, { select: 3 })).toBeUndefined()
  await st.selectAnswer('chat', key, 1)
  expect(read().items.at(-1)?.content).toBe('answer B')
})

it('retains image generation parameters and keeps the original selectable after a cancelled edit', async () => {
  const manual: TimelineItem = { ...image, imageOrigin: 'user' }
  const { read, reload, st, generateImage } = setup(version([first, manual]))
  await st.sendImageGeneration({ editItemId: manual.id, prompt: 'sunset', negativePrompt: 'green' })
  expect(read()).toMatchObject({ contextUsedTokens: 500, lastResponseId: 'old-response' })
  const { params: edited, requestId, sessionId, itemId } = generateImage.mock.calls[0][0]
  expect(edited).toEqual({ ...params, prompt: 'sunset', negativePrompt: 'green' })
  st.handleImageEvent({ requestId, sessionId, itemId, type: 'error', error: 'ABORTED' })
  reload()
  expect(read().items.at(-1)).toMatchObject({ id: itemId, content: 'sunset', interrupted: true })
  await st.selectAnswer('chat', itemId, 0)
  expect(read().items).toEqual([first, manual])
  expect(generateImage).toHaveBeenCalledOnce()
  await st.sendImageGeneration({ editItemId: manual.id, prompt: 'night' })
  const sent = generateImage.mock.calls[1][0]
  st.handleImageEvent({ ...sent, type: 'done', images: [{ id: 'night', path: 'night.png' }] })
  expect(read().items.at(-1)?.images?.[0].id).toBe('night')
  await st.selectAnswer('chat', sent.itemId, 0)
  expect(read().items.at(-1)?.images?.[0].id).toBe('sky')
})

it('keeps edited continuable agent messages separate from the parent, including after host merges', async () => {
  const original = version([first])
  original.subAgents = [{ id: 'child', rootSessionId: 'chat', parentId: 'chat', workspaceId: 'ws', mode: 'continuable',
    role: 'Artist', title: 'Child', createdAt: 1, updatedAt: 1, activationCount: 1, selectedTextModel: 'text',
    selectedImageModel: 'image', status: 'completed', contextUsedTokens: 100, items: [prompt, reply] }]
  const { read, reload, finish, st, sendText } = setup(original, true)
  await st.sendTextMessage('new child prompt', [], { editItemId: prompt.id })
  expect(sendText.mock.calls[0][0]).toMatchObject({ agentId: 'child', history: [{ content: 'new child prompt' }] })
  finish('new child answer')
  expect(useAppStore.getState().timelineQueues.chat).toBeUndefined()
  const child = () => read().subAgents![0]
  const delayed = child()
  await st.selectAnswer('chat', child().items[0].id, 0)
  reload()
  expect(child().items).toEqual([prompt, reply])
  expect(child().contextUsedTokens).toBe(100)
  expect(read().items).toEqual([first])
  const update = { requestId: 'host', sessionId: 'chat', agentId: 'child', itemId: '', type: 'subagent_updated' as const }
  st.handleTextEvent({ ...update, subAgent: delayed })
  expect(child().items).toEqual([prompt, reply])
  st.handleTextEvent({ ...update, subAgent: { ...child(), title: 'Updated child', answerVersions: undefined } })
  expect(child().title).toBe('Updated child')
  expect(child().answerVersions![prompt.id].selected).toBe(0)
  await st.selectAnswer('chat', prompt.id, 1)
  reload()
  expect(child().items.map(item => item.content)).toEqual(['new child prompt', 'new child answer'])
})

it('does not edit tool image prompts, model-injected child assignments, or stale users', () => {
  expect(lastSentMessage([prompt, reply, image])).toBe(prompt)
  expect(lastSentMessage([prompt, { ...image, imageOrigin: undefined, id: 'msg_img_agent_123' }])).toBe(prompt)
  expect(lastSentMessage([prompt, { ...prompt, id: 'msg_sub_u_123' }])).toBeUndefined()
  expect(lastSentMessage([prompt, { ...prompt, id: 'msg_su_child' }])).toBeUndefined()
  expect(changeAnswer(version(), version(), first.id, { edit: 'stale' })).toBeUndefined()
})
