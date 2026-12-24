import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultSettings } from '../src/core/pure-engine'
import { generateChatTitle } from '../src/core/chat-title'
import { textInstructions, workspaceInstructions } from '../src/shared/agent-instructions'
import { useAppStore } from '../src/renderer/store/useAppStore'
import { agentLayerMode, supportsGeminiLayers } from '../src/core/pure-engine'
import type { Session } from '../src/shared/types'

const state = useAppStore.getState
const reset = () => useAppStore.setState(useAppStore.getInitialState(), true)
afterEach(() => {
  reset()
  vi.unstubAllGlobals()
})

async function setup() {
  const storage: Record<string, string> = {}
  vi.stubGlobal('localStorage', Object.assign(storage, {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => { storage[key] = value },
    removeItem: (key: string) => { delete storage[key] }
  }))
  const sessions = new Map<string, Session>()
  const settings = {
    ...createDefaultSettings('/home'),
    defaultTextProviderId: 'p1', defaultImageProviderId: 'p1',
    defaultTextModel: 'main', defaultImageModel: 'img',
    providers: [{ id: 'p1' }, { id: 'p2' }]
  }
  let finishTitle!: (title: string) => void
  const title = new Promise<string>((resolve) => { finishTitle = resolve })
  const api = {
    platform: 'win32',
    workspace: { list: () => [{ id: 'a' }, { id: 'b' }] },
    python: { status: () => null },
    settings: {
      get: () => settings,
      migrateStorage: async (storageRoot: string) => Object.assign(settings, { storageRoot })
    },
    openai: { sendText: vi.fn(), generateImage: vi.fn(), generateTitle: vi.fn(() => title) },
    session: {
      list: () => Array.from(sessions.values()),
      delete: async (id: string) => sessions.delete(id),
      save: vi.fn(async (item: Session) => {
        sessions.set(item.id, structuredClone(item))
        return item
      })
    }
  }
  vi.stubGlobal('window', { aritsia: api })
  await state().bootstrap()
  return { api, sessions, storage, finishTitle, settings }
}

describe('Composer drafts', () => {
  it('keeps Gemini output mode through reload, retry and text defaults without leaking to other models', async () => {
    const { api, settings } = await setup()
    const model = 'models/gemini-nano-banana-3'
    Object.assign(settings.providers[1], { imageApiType: 'gemini' })
    state().openDraft('a')
    state().setComposerMode('image')
    state().setComposerPrompt('Split the scene into layers')
    await state().setSessionModels(null, { selectedImageProviderId: 'p2', selectedImageModel: model })
    state().setImageOptions({ geminiLayerMode: 'raster', n: 2, seed: 123 })
    reset()
    await state().bootstrap()
    expect(state().geminiLayerMode).toBe('raster')
    await state().sendImageGeneration()
    expect(api.openai.generateImage.mock.calls[0][0].params).toMatchObject({ geminiLayerMode: 'raster', n: 2 })
    expect(api.openai.generateImage.mock.calls[0][0].params).not.toHaveProperty('seed')
    const first = state().sessions[0].items[0]
    useAppStore.setState({ activeImageTasks: {} })
    state().setImageOptions({ geminiLayerMode: 'svg' })
    await state().retryImageResult(first, 'f')
    expect(api.openai.generateImage.mock.calls[1][0].params.geminiLayerMode).toBe('raster')
    await state().sendTextMessage('Generate an editable poster')
    expect(api.openai.sendText.mock.calls[0][0].imageDefaults.geminiLayerMode).toBe('svg')
    useAppStore.setState({ activeImageTasks: {} })
    await state().setSessionModels(state().activeSessionId, { selectedImageModel: 'gemini-3-pro-image' })
    await state().sendImageGeneration({ prompt: 'A flat poster' })
    expect(api.openai.generateImage.mock.calls[2][0].params).not.toHaveProperty('geminiLayerMode')
    expect(api.openai.generateImage.mock.calls[2][0].params.seed).toBe(123)
    state().setImageOptions({ geminiLayerMode: undefined, background: 'transparent' })
    expect(state().geminiLayerMode).toBeUndefined()
  })

  it('limits explicit layer requests to Google generateContent on Nano Banana 3', () => {
    const settings = createDefaultSettings('/home')
    const model = 'gemini-nano-banana-3'
    settings.imageApi.apiType = 'images'
    expect(supportsGeminiLayers(settings, model)).toBe(false)
    expect(() => agentLayerMode(settings, model, undefined, 'svg')).toThrow('generateContent')
    settings.imageApi.apiType = 'gemini'
    expect(agentLayerMode(settings, model, undefined, 'raster', 'svg')).toBe('raster')
    expect(agentLayerMode(settings, model, undefined, undefined, 'svg')).toBe('svg')
    expect(agentLayerMode(settings, model, undefined, 'standard', 'raster')).toBeUndefined()
    expect(agentLayerMode(settings, 'other-image', undefined, undefined, 'raster')).toBeUndefined()
  })

  it('restores one unsent draft, including its original workspace and image and reasoning controls', async () => {
    const { api, storage } = await setup()
    state().openDraft('b')
    state().setComposerMode('image')
    state().setComposerPrompt('雨天的玻璃温室')
    state().setAdvancedImageOptions(true)
    state().setImageOptions({ size: '1024x1024', quality: 'high', seed: 12, negativePrompt: '水印', n: 2 })
    await state().setSessionModels(null, { selectedImageModel: 'render', selectedReasoningEffort: 'high' })
    state().openDraft()
    state().openDraft()
    expect(api.session.save).not.toHaveBeenCalled()
    expect(state().sessions).toHaveLength(0)
    expect(JSON.stringify(storage)).toContain('雨天的玻璃温室')
    reset()
    await state().bootstrap()
    expect(state()).toMatchObject({
      activeWorkspaceId: 'b', activeSessionId: null, composerMode: 'image', composerPrompt: '雨天的玻璃温室',
      imageQuality: 'high', imageSeed: 12, imageNegativePrompt: '水印', imageCount: 2,
      advancedImageOptions: true, draftModels: { selectedImageModel: 'render', selectedReasoningEffort: 'high' }
    })
    await state().sendImageGeneration()
    expect(api.openai.generateTitle).not.toHaveBeenCalled()
    expect(api.openai.generateImage).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'b', params: expect.objectContaining({ model: 'render', n: 2 })
    }))
    expect(state().sessions).toHaveLength(1)
    state().openDraft()
    expect(state()).toMatchObject({ composerPrompt: '', imageNegativePrompt: '', imageCount: 2, imageQuality: 'high' })
  })

  it('keeps the draft across storage migration and filters legacy empty chats during reload', async () => {
    const { sessions } = await setup()
    state().setComposerPrompt('new prompt')
    sessions.set('empty', { id: 'empty', items: [], started: false } as unknown as Session)
    await state().migrateStorage('/moved')
    expect(state().sessions).toHaveLength(0)
    reset()
    await state().bootstrap()
    expect(state().composerPrompt).toEqual('new prompt')
  })

  it('separates new draft, chat, and subagent inputs, and removes deleted chat drafts', async () => {
    const { storage } = await setup()
    await state().sendTextMessage('First request')
    const first = state().activeSessionId!
    state().setComposerPrompt('main draft')
    state().setActiveSubAgent(first, 'child')
    expect(state().composerPrompt).toBe('')
    state().setComposerPrompt('agent draft')
    state().openDraft('b')
    state().setComposerPrompt('new draft')
    state().selectSession(first)
    expect(state().composerPrompt).toBe('agent draft')
    state().setActiveSubAgent(first, null)
    expect(state().composerPrompt).toBe('main draft')
    state().openDraft()
    expect(state()).toMatchObject({ activeWorkspaceId: 'b', composerPrompt: 'new draft' })
    reset()
    await state().bootstrap()
    state().selectSession(first)
    expect(state().composerPrompt).toBe('main draft')
    await state().deleteSession(first)
    expect(JSON.stringify(storage)).not.toContain(first)
  })

  it('does not carry attachments or an elevated session permission to another workspace', async () => {
    const { storage } = await setup()
    state().addAttachments([{ id: 'ref', kind: 'image', path: '/home/secret.png', sourcePath: '/home/secret.png', mimeType: 'image/png', name: 'secret.png' }])
    await state().setControlMode('unrestricted')
    state().setComposerPrompt('brief')
    expect(JSON.stringify(storage)).not.toMatch(/secret.png|unrestricted/)
    state().openDraft('b')
    expect(state()).toMatchObject({ composerPrompt: 'brief', composerAttachments: [], draftControlMode: undefined })
  })

  it('starts one chat and one independent summary with the selected provider and model', async () => {
    const { api, sessions, finishTitle } = await setup()
    await state().setSessionModels(null, { selectedTextProviderId: 'p2', selectedTextModel: 'chosen' })
    state().setComposerPrompt('做一套游戏封面')
    await Promise.all([state().sendTextMessage(), state().sendTextMessage()])
    const id = state().activeSessionId!
    expect(api.openai.sendText).toHaveBeenCalledOnce()
    expect(api.openai.generateTitle).toHaveBeenCalledOnce()
    expect(api.openai.generateTitle).toHaveBeenCalledWith({ model: 'chosen', providerId: 'p2', prompt: '做一套游戏封面' })
    state().openDraft()
    state().setComposerPrompt('second')
    finishTitle('游戏封面设计')
    await vi.waitFor(() => expect(sessions.get(id)?.title).toBe('游戏封面设计'))
    expect(state()).toMatchObject({ activeSessionId: null, composerPrompt: 'second' })
    expect(sessions.size).toBe(1)
  })

  it.each(['renamed', 'deleted'])('ignores a late title for a %s session', async (action) => {
    const { sessions, finishTitle } = await setup()
    await state().sendTextMessage('request')
    const id = state().activeSessionId!
    if (action === 'deleted') await state().deleteSession(id)
    else await state().renameSession(id, 'my title')
    finishTitle('late')
    await Promise.resolve()
    expect(sessions.get(id)?.title).toBe(action === 'deleted' ? undefined : 'my title')
  })

  it('returns from full-screen tasks to the originating view and retains the composer draft', async () => {
    await setup()
    state().setComposerPrompt('Cover illustrations')
    for (const origin of ['workspace', 'stats'] as const) {
      state().setMainView(origin)
      state().setMainView('tasks')
      expect(state()).toMatchObject({ mainView: 'tasks', previousMainView: origin })
      state().setMainView(state().previousMainView)
      expect(state()).toMatchObject({ mainView: origin, composerPrompt: 'Cover illustrations' })
    }
    state().setMainView('workspace')
    state().setMainView('task_plan')
    expect(state()).toMatchObject({ mainView: 'task_plan', previousMainView: 'workspace', composerPrompt: 'Cover illustrations' })
    await state().sendTextMessage(undefined, undefined, { taskPlan: { targetImages: 3 } })
    state().setMainView(state().previousMainView)
    const session = state().sessions.find(s => s.id === state().activeSessionId)
    expect(session?.items[0].content).toBe('Cover illustrations')
    state().setMainView('tasks')
    state().selectSession(session!.id)
    expect(state().mainView).toBe('workspace')
  })

  it('retains the draft when visiting the workflow editor and returns to workflow settings', async () => {
    await setup()
    state().setComposerPrompt('notes')
    state().openWorkflowEditor()
    expect(state().mainView).toBe('workflow_editor')
    state().closeWorkflowEditor()
    expect(state()).toMatchObject({ mainView: 'settings', workflowReturnPending: true, composerPrompt: 'notes' })
  })
})

describe('Text instructions and titles', () => {
  it('appends workspace context to the stable Aritsia role', () => {
    const instructions = textInstructions(workspaceInstructions({ systemPrompt: 'Director', artStyleGuide: 'Ink', glossary: 'A = B' }))
    expect(instructions.startsWith(textInstructions())).toBe(true)
    expect(instructions).toMatch(/Director[\s\S]+Ink[\s\S]+A = B/)
  })

  it.each(['responses', 'chat_completions', 'gemini'] as const)('generates a clean title with %s', async apiType => {
    const text = '标题：“车厢灯光设计”\nunused'
    const title = await generateChatTitle({ apiType, apiKey: 'key', baseUrl: 'https://example.com/v1' },
      { model: 'example', prompt: '一起设计车厢灯光' }, async ({ body }) => {
        expect(body).toContain('一起设计车厢灯光')
        expect(body).not.toContain('tools')
        return {
          output_text: text, choices: [{ message: { content: text } }],
          candidates: [{ content: { parts: [{ text }] } }]
        }
      })
    expect(title).toBe('车厢灯光设计')
  })
})
