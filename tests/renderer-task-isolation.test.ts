import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImageGenerationParams, Session } from '../src/shared/types'
import { createDefaultSettings } from '../src/core/pure-engine'
import type { AgentTask } from '../src/shared/agent-task'
import { useAppStore } from '../src/renderer/store/useAppStore'
import { dispatchAndroidBack, registerBackHandler } from '../src/renderer/utils/back-navigation'

const initialState = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initialState, true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function makeSession(): Session {
  return {
    id: 'session', workspaceId: 'workspace', kind: 'chat', title: 'Test', folderName: 'test',
    status: 'active', stage: 'b', started: true, unreadDone: false, hasError: false,
    selectedTextModel: 'text-model', selectedImageModel: 'image-model', contextUsedTokens: 0,
    createdAt: 0, updatedAt: 0, items: [
      { id: 'text-item', role: 'assistant', mode: 'text', createdAt: 0, content: '', isStreaming: true },
      { id: 'image-item', role: 'image_result', mode: 'image', createdAt: 0, content: 'Image', isStreaming: true }
    ]
  }
}

describe('renderer request isolation', () => {
  it('queues only the first late decision, resumes once, and preserves the draft and current session', async () => {
    const settings = createDefaultSettings('storage')
    const session = makeSession()
    session.controlMode = 'auto_generate'
    session.items.unshift({ id: 'user', role: 'user', content: 'Create layers', createdAt: 0, mode:'text' })
    const task: AgentTask = {
      id:'long', agentId:session.id, sessionId:session.id, workspaceId:'workspace',
      mode:'auto_generate', userItemId:'user', model:session.selectedTextModel, imageModel:session.selectedImageModel,
      limits:{}, calls:1, tokens:2, estimatedUSD:0, images:0, status:'running', createdAt:0, updatedAt:1, title:'Test',
      operations:[{ id:'operation', name:'edit_office_document', label:'Test', startedAt:0, state:'waiting',
        agentId:session.id, fingerprint:'abc', pending:{ args:'{}', mode:'auto_generate', ask:{
          askId:'ask',kind:'confirmation',question:'Confirm?',options:['Yes','No'],status:'pending',createdAt:1
        }} }]
    }
    session.agentTasks = [task]
    const sendText = vi.fn().mockResolvedValue({ok:true})
    vi.stubGlobal('window', { aritsia:{ session:{ save:vi.fn(async s => s) }, openai:{ sendText },
      agent:{answerAsk:vi.fn().mockResolvedValue(false)} } })
    const identity = { requestId:'active', sessionId:session.id, agentId:session.id, itemId:'text-item' }
    useAppStore.setState({ settings, sessions:[session], activeSessionId:'other', composerPrompt:'my draft',
      activeTextTasks:{ [session.id]:{ ...identity, liveTokensPerSecond:0 } } })
    const { answerAskQuestion, handleTextEvent } = useAppStore.getState()
    await answerAskQuestion('ask','Yes',false)
    await answerAskQuestion('ask','No',false)
    expect(useAppStore.getState().queuedDecisions).toEqual(['ask'])
    expect(sendText).not.toHaveBeenCalled()
    handleTextEvent({ ...identity, type:'task_update', task:{...task,status:'waiting'} })
    handleTextEvent({ ...identity, type:'done' })
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledOnce())
    expect(sendText.mock.calls[0][0].taskRun.decision).toMatchObject({ askId:'ask', approved:true })
    expect(useAppStore.getState()).toMatchObject({ composerPrompt:'my draft',activeSessionId:'other',queuedDecisions:[] })
    expect(useAppStore.getState().sessions[0].items.filter(i => i.role === 'user')).toHaveLength(1)
  })
  it('retains received previews and finals through retries without duplicating cumulative events', () => {
    vi.stubGlobal('window', { aritsia: { session: { save: vi.fn() } } })
    const id = { requestId: 'image', sessionId: 'session', itemId: 'image-item' }
    const params: ImageGenerationParams = {
      model: 'image-model', prompt: 'Image', n: 2, size: 'auto', quality: 'auto', background: 'auto', attachments: []
    }
    useAppStore.setState({ sessions: [makeSession()], activeImageTasks: { session: { ...id, params, startedAt: 0 } } })
    const { handleImageEvent } = useAppStore.getState()
    const first = { id: 'a', path: 'first.png' }
    const second = { id: 'b', path: 'second.png' }
    handleImageEvent({ ...id, type: 'partial_image', images: [first], imagePath: first.path })
    handleImageEvent({ ...id, type: 'retry', retryAttempt: 1, retryLimit: 3, error: 'busy' })
    handleImageEvent({ ...id, type: 'partial_image', images: [first, second], imagePath: second.path })
    handleImageEvent({ ...id, type: 'partial_image', images: [second] })
    const state = useAppStore.getState()
    expect(state.activeImageTasks.session.liveImages).toEqual([first, second])
    expect(state.sessions[0].items[1].images).toEqual([first, second])
    expect(state.activeImageTasks.session.retry).toBeUndefined()
  })

  it('finishing a parallel image tool keeps the other tool browsable and queues only its own results', () => {
    vi.stubGlobal('window', { aritsia: { session: { save: vi.fn() } } })
    const id = { requestId: 'main', sessionId: 'session', itemId: 'text-item' }
    const params: ImageGenerationParams = {
      model: 'image-model', prompt: 'Image', n: 1, size: 'auto', quality: 'auto', background: 'auto', attachments: []
    }
    useAppStore.setState({
      sessions: [makeSession()],
      activeTextTasks: { session: { ...id, liveTokensPerSecond: 0 } },
      timelineQueues: { session: { phase: 'outputting', pendingImages: [] } }
    })
    const { handleTextEvent } = useAppStore.getState()
    const assistant = () => useAppStore.getState().sessions[0].items[0]
    const receipt = { model: params.model, attempt: 1, stage: 'preview' as const, event: 'test', index: 1, receivedAt: 0 }
    const preview = { id: 'a', path: 'first.png', receipt: { ...receipt, requestId: 'a' } }
    const second = { id: 'b', path: 'second.png', receipt: { ...receipt, requestId: 'b' } }
    const final = { id: 'c', path: 'final.png', receipt: { ...receipt, stage: 'final' as const, requestId: 'a' } }
    handleTextEvent({ ...id, type: 'partial_image', images: [preview], imagePath: preview.path })
    handleTextEvent({ ...id, type: 'partial_image', images: [second], imagePath: second.path })
    handleTextEvent({ ...id, type: 'partial_image', images: [preview, final], imagePath: final.path })
    expect(assistant().liveImages).toEqual([preview, second, final])
    handleTextEvent({ ...id, type: 'agent_image_generated', generatedResult: {
      itemId: 'result-a', model: params.model, params, images: [final]
    } })
    expect(assistant().liveImages).toEqual([second])
    expect(useAppStore.getState().timelineQueues.session.pendingImages).toMatchObject([{ images: [final] }])
    handleTextEvent({ ...id, type: 'done' })
    expect(assistant().liveImages).toBeUndefined()
    expect(useAppStore.getState().sessions[0].items.at(-1)?.images).toEqual([final])
  })

  it.each(['ABORTED', 'timeout'])('keeps received files on %s even if the terminal event contains no images', (error) => {
    const save = vi.fn()
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    const ids = { requestId: 'image', itemId: 'image-item', sessionId: 'session' }
    const params: ImageGenerationParams = {
      model: 'image-model', prompt: 'Image', n: 2, size: 'auto', quality: 'auto', background: 'auto', attachments: []
    }
    useAppStore.setState({ sessions: [makeSession()], activeImageTasks: { session: { ...ids, params, startedAt: 0 } } })
    const { handleImageEvent } = useAppStore.getState()
    const images = [{ id: 'image', path: 'received.png' }]
    handleImageEvent({ ...ids, type: 'partial_image', imagePath: 'received.png', images })
    handleImageEvent({ ...ids, type: 'error', error })
    const session = useAppStore.getState().sessions[0]
    expect(session.items.at(-1)).toMatchObject({ images, interrupted: error === 'ABORTED' })
    expect(useAppStore.getState().activeImageTasks.session).toBeUndefined()
    expect(save).toHaveBeenLastCalledWith(session)
  })

  it('shows each retry reason on its own request and clears it on progress or completion', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { aritsia: { session: { save: vi.fn() } } })
    const text = { requestId: 'text', sessionId: 'session', itemId: 'text-item' }
    const image = { requestId: 'image', sessionId: 'session', itemId: 'image-item' }
    useAppStore.setState({
      sessions: [makeSession()],
      activeTextTasks: { session: { ...text, liveTokensPerSecond: 0 } },
      activeImageTasks: {
        session: {
          ...image, startedAt: 0,
          params: { model: 'img', prompt: 'image', size: 'auto', quality: 'auto', background: 'auto', n: 1, attachments: [] }
        }
      }
    })
    const { handleTextEvent, handleImageEvent } = useAppStore.getState()
    const assistant = () => useAppStore.getState().sessions[0].items[0]
    const imageTask = () => useAppStore.getState().activeImageTasks.session
    const first = { type: 'retry' as const, retryAttempt: 1, retryLimit: 3, error: 'HTTP 503' }
    handleTextEvent({ ...text, ...first })
    handleImageEvent({ ...image, ...first, error: 'HTTP 429' })
    handleImageEvent({ ...image, ...first, requestId: 'old' })
    expect(assistant().retry).toEqual({ attempt: 1, limit: 3, reason: 'HTTP 503' })
    expect(assistant().error).toBeUndefined()
    expect(imageTask().retry).toEqual({ attempt: 1, limit: 3, reason: 'HTTP 429' })
    handleTextEvent({ ...text, ...first, retryAttempt: 2, error: 'socket closed' })
    expect(assistant().retry).toEqual({ attempt: 2, limit: 3, reason: 'socket closed' })
    handleTextEvent({ ...text, type: 'text_delta', delta: 'Recovered' })
    handleImageEvent({ ...image, type: 'partial_image', imagePath: 'preview.png' })
    expect(assistant().retry).toBeUndefined()
    expect(imageTask().retry).toBeUndefined()
    handleTextEvent({ ...text, ...first })
    handleTextEvent({ ...text, type: 'error', error: 'HTTP 403' })
    expect(assistant().error).toBe('HTTP 403')
    expect(assistant().retry).toBeUndefined()
    handleImageEvent({ ...image, ...first })
    handleImageEvent({ ...image, type: 'done', images: [{ id: 'img', path: 'done.png' }] })
    expect(imageTask()).toBeUndefined()
    expect(useAppStore.getState().sessions[0].items.at(-1)?.retry).toBeUndefined()
  })

  it('does not let a batch result or a stale preview change an active image request', () => {
    const save = vi.fn()
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    const params: ImageGenerationParams = {
      model: 'image-model', prompt: 'Image', n: 1, size: 'auto', quality: 'auto', background: 'auto', attachments: []
    }
    useAppStore.setState({
      sessions: [makeSession()],
      activeImageTasks: {
        session: { requestId: 'current', sessionId: 'session', itemId: 'image-item', params, startedAt: 0 }
      }
    })
    const { handleImageEvent } = useAppStore.getState()

    handleImageEvent({
      type: 'partial_image', sessionId: 'session', itemId: 'image-item', requestId: 'stale', imagePath: 'stale.png'
    })
    handleImageEvent({
      type: 'done', sessionId: 'session', itemId: 'batch-item', requestId: 'batch', images: [{ id: 'batch', path: 'batch.png' }]
    })
    expect(useAppStore.getState().activeImageTasks.session).toMatchObject({ requestId: 'current' })
    expect(useAppStore.getState().activeImageTasks.session.liveImages).toBeUndefined()
    expect(save).not.toHaveBeenCalled()

    handleImageEvent({
      type: 'done', sessionId: 'session', itemId: 'image-item', requestId: 'current', images: [{ id: 'image', path: 'current.png' }]
    })
    expect(useAppStore.getState().activeImageTasks.session).toBeUndefined()
    expect(useAppStore.getState().sessions[0].items).toContainEqual(expect.objectContaining({
      id: 'image-item', content: 'Image', images: [{ id: 'image', path: 'current.png' }]
    }))
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps a live text request running when an older request completes', () => {
    const save = vi.fn()
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    useAppStore.setState({
      sessions: [makeSession()],
      activeTextTasks: {
        session: { requestId: 'current', sessionId: 'session', itemId: 'text-item', liveTokensPerSecond: 0 }
      }
    })
    const { handleTextEvent } = useAppStore.getState()

    handleTextEvent({ type: 'done', sessionId: 'session', itemId: 'text-item', requestId: 'stale' })
    expect(useAppStore.getState().activeTextTasks.session.requestId).toBe('current')
    expect(save).not.toHaveBeenCalled()

    handleTextEvent({ type: 'done', sessionId: 'session', itemId: 'text-item', requestId: 'current' })
    expect(useAppStore.getState().activeTextTasks.session).toBeUndefined()
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('finishes an aborted child without consuming the parent image queue or its text task', () => {
    vi.useFakeTimers()
    const save = vi.fn()
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    const session = makeSession()
    const queued = session.items.pop()!
    session.subAgents = [{
      id: 'child', parentId: session.id, rootSessionId: session.id, workspaceId: session.workspaceId,
      title: 'Child', role: 'artist', mode: 'continuable', status: 'running', activationCount: 1,
      selectedTextModel: 'text-model', selectedImageModel: 'image-model', contextUsedTokens: 0, createdAt: 0, updatedAt: 0,
      items: [{ ...session.items[0], id: 'child-item' }]
    }]
    const root = { sessionId: session.id, itemId: 'text-item', requestId: 'parent' }
    const child = { sessionId: session.id, itemId: 'child-item', requestId: 'nested', agentId: 'child' }
    useAppStore.setState({
      sessions: [session],
      activeTextTasks: {
        session: { ...root, liveTokensPerSecond: 0 },
        child: { ...child, liveTokensPerSecond: 0 }
      },
      timelineQueues: { session: { phase: 'outputting', pendingImages: [queued] } }
    })
    const { handleTextEvent } = useAppStore.getState()
    handleTextEvent({ ...root, type: 'text_delta', delta: 'first' })
    handleTextEvent({ ...child, type: 'reasoning_delta', delta: 'planning' })
    handleTextEvent({ ...child, type: 'retry', retryAttempt: 1, retryLimit: 5, error: 'HTTP 503' })
    expect(useAppStore.getState().sessions[0].subAgents![0].items[0].retry?.reason).toBe('HTTP 503')
    handleTextEvent({ ...child, type: 'error', error: 'ABORTED' })
    expect(useAppStore.getState().sessions[0].subAgents![0].items[0].retry).toBeUndefined()
    const midway = useAppStore.getState()
    expect(midway.activeTextTasks.session).toMatchObject(root)
    expect(midway.activeTextTasks.child).toBeUndefined()
    expect(midway.timelineQueues.session.pendingImages).toEqual([queued])
    expect(midway.sessions[0].subAgents?.[0]).toMatchObject({
      status: 'stopped', items: [{ isStreaming: false, blocks: [{ active: false, text: 'planning' }] }]
    })
    expect(save).toHaveBeenCalledOnce()
    handleTextEvent({ ...root, type: 'text_delta', delta: ' second' })
    handleTextEvent({ ...root, type: 'done' })
    vi.advanceTimersByTime(1500)
    const final = useAppStore.getState()
    expect(final.sessions[0].items).toMatchObject([{ content: 'first second', isStreaming: false }, queued])
    expect(final.timelineQueues.session).toEqual({ phase: 'idle', pendingImages: [] })
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith(final.sessions[0])
  })
})

describe('Android navigation', () => {
  it('keeps the settings detail handler ahead of a newly registered root fallback', () => {
    const detail = vi.fn(() => true)
    const fallback = vi.fn(() => true)
    const removeDetail = registerBackHandler(detail)
    const removeFallback = registerBackHandler(fallback, true)
    try {
      expect(dispatchAndroidBack()).toBe(true)
      expect(detail).toHaveBeenCalledOnce()
      expect(fallback).not.toHaveBeenCalled()
    } finally {
      removeDetail()
      removeFallback()
    }
  })

  it('blocks the workflow editor on Android phones and keeps it on tablets with the keyboard open', () => {
    vi.stubGlobal('window', {
      aritsia: { platform: 'android' }, screen: { width: 780, height: 390 }, innerWidth: 780, innerHeight: 390
    })
    useAppStore.getState().openWorkflowEditor('template')
    expect(useAppStore.getState().mainView).toBe('workspace')

    vi.stubGlobal('window', {
      aritsia: { platform: 'android' }, screen: { width: 900, height: 620 }, innerWidth: 900, innerHeight: 320
    })
    useAppStore.getState().openWorkflowEditor('template')
    expect(useAppStore.getState()).toMatchObject({ mainView: 'workflow_editor', editingWorkflowId: 'template' })
  })
})

describe('renderer session save acknowledgements', () => {
  it('retains a streamed reply and a pin while status and merge saves are pending', async () => {
    vi.useFakeTimers()
    const save = vi.fn(async (snapshot: Session) => structuredClone(snapshot))
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    const root = { sessionId: 'session', itemId: 'text-item', requestId: 'current' }
    useAppStore.setState({
      sessions: [makeSession()], activeTextTasks: { session: { ...root, liveTokensPerSecond: 0 } }
    })
    const state = useAppStore.getState()
    const status = state.setSessionStatus('session', 'completed')
    const merge = state.recordMergeOnItem('session', 'image-item', { mode: 'save_as', outputPath: 'art.psd' })
    state.handleTextEvent({ ...root, type: 'text_delta', delta: 'still here' })
    const pinned = state.togglePinMessage('session', 'image-item')
    await Promise.all([status, merge, pinned])
    state.handleTextEvent({ ...root, type: 'done' })
    expect(useAppStore.getState().sessions[0]).toMatchObject({
      status: 'completed', stage: 'h',
      items: [
        { id: 'text-item', content: 'still here', isStreaming: false },
        { id: 'image-item', pinned: true, mergedHistory: [{ mode: 'save_as', outputPath: 'art.psd' }] }
      ]
    })
  })

  it('keeps the current goal and streaming text after an older end-goal save returns', async () => {
    vi.useFakeTimers()
    const save = vi.fn(async (snapshot: Session) => structuredClone(snapshot))
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    const root = { sessionId: 'session', itemId: 'text-item', requestId: 'current' }
    const session = makeSession()
    session.iterationGoal = { title: 'old', currentRound: 1, status: 'active', criteria: [], updatedAt: 1 }
    useAppStore.setState({ sessions: [session], activeTextTasks: { session: { ...root, liveTokensPerSecond: 0 } } })
    const state = useAppStore.getState()
    const ending = state.endIterationGoal(session.id)
    const goal = { ...session.iterationGoal, title: 'new', updatedAt: 2 }
    state.handleTextEvent({ ...root, type: 'goal_updated', goal })
    state.handleTextEvent({ ...root, type: 'text_delta', delta: 'new reply' })
    await ending
    state.handleTextEvent({ ...root, type: 'done' })
    const current = useAppStore.getState().sessions[0]
    expect(current.iterationGoal).toEqual(goal)
    expect(current.items[0].content).toBe('new reply')
  })

  it('inserts the compaction checkpoint without removing a concurrently completed response', async () => {
    vi.useFakeTimers()
    const { createDefaultSettings } = await import('../src/core/pure-engine')
    const save = vi.fn(async (snapshot: Session) => structuredClone(snapshot))
    const compactContext = vi.fn(async () => ({
      beforeItemId: 'text-item', compactedCount: 1, estimatedSavedTokens: 42, summary: 'previous conversation'
    }))
    vi.stubGlobal('window', { aritsia: { session: { save }, agent: { compactContext } } })
    const root = { sessionId: 'session', itemId: 'text-item', requestId: 'current' }
    useAppStore.setState({
      sessions: [makeSession()], settings: createDefaultSettings('/app'),
      activeTextTasks: { session: { ...root, liveTokensPerSecond: 0 } }
    })
    const state = useAppStore.getState()
    const compact = state.compactSessionContext('session')
    await Promise.resolve()
    expect(save).toHaveBeenCalledOnce()
    state.handleTextEvent({ ...root, type: 'text_delta', delta: 'complete' })
    state.handleTextEvent({ ...root, type: 'done', responseId: 'latest-response' })
    await compact
    expect(save).toHaveBeenLastCalledWith(useAppStore.getState().sessions[0])
    expect(useAppStore.getState().sessions[0]).toMatchObject({
      lastResponseId: 'latest-response',
      items: [
        { role: 'system', content: 'previous conversation' },
        { id: 'text-item', content: 'complete', isStreaming: false },
        { id: 'image-item' }
      ]
    })
  })

  it('does not commit a failed status change or discard the previous state', async () => {
    const session = makeSession()
    const save = vi.fn().mockRejectedValue(new Error('storage full'))
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    useAppStore.setState({ sessions: [session] })
    await expect(useAppStore.getState().setSessionStatus(session.id, 'completed')).rejects.toThrow('storage full')
    expect(useAppStore.getState().sessions[0]).toBe(session)
  })

  it('does not send the user back to a previous workspace when a draft move finishes', async () => {
    const session = { ...makeSession(), started: false, items: [] }
    const save = vi.fn(async (snapshot: Session) => structuredClone(snapshot))
    vi.stubGlobal('window', { aritsia: { session: { save } } })
    useAppStore.setState({ sessions: [session], activeWorkspaceId: session.workspaceId, activeSessionId: session.id })
    const moving = useAppStore.getState().switchSessionWorkspaceIfUnstarted(session.id, 'target')
    useAppStore.setState({ activeWorkspaceId: 'another', activeSessionId: null })
    await moving
    expect(useAppStore.getState().activeWorkspaceId).toBe('another')
    expect(useAppStore.getState().sessions[0].workspaceId).toBe('target')
  })

  it('merges a stop notification without replacing live sibling output or dropping trace events', async () => {
    vi.useFakeTimers()
    const session = makeSession()
    session.subAgents = ['target', 'sibling'].map((id) => ({
      id, parentId: session.id, rootSessionId: session.id, workspaceId: session.workspaceId,
      title: id, role: 'artist', mode: 'continuable', status: 'running', activationCount: 1,
      selectedTextModel: 'text-model', selectedImageModel: 'image-model', contextUsedTokens: 0,
      createdAt: 0, updatedAt: 0, items: [{ ...session.items[0], id: id + '-item' }]
    }))
    const disk = structuredClone(session)
    disk.subAgents![0].status = 'stopped'
    disk.items.push({ id: 'notice', role: 'system', mode: 'text', createdAt: 1, content: 'Stopped' })
    disk.traceEvents = [{ id: 'stop', kind: 'point', agentId: 'target', pointType: 'agent_stop', timestamp: 1, label: 'Stop' }]
    const save = vi.fn()
    vi.stubGlobal('window', { aritsia: {
      session: { save, list: vi.fn().mockResolvedValue([disk]) },
      agent: { stopSubAgent: vi.fn().mockResolvedValue({ ok: true }) }
    } })
    const child = { sessionId: 'session', itemId: 'sibling-item', requestId: 'sibling-turn', agentId: 'sibling' }
    useAppStore.setState({ sessions: [session], activeTextTasks: { sibling: { ...child, liveTokensPerSecond: 0 } } })
    const state = useAppStore.getState()
    const stopping = state.stopSubAgent('session', 'target')
    state.handleTextEvent({
      ...child, agentId: 'target', itemId: 'target-item', requestId: 'target-turn', type: 'text_delta', delta: 'final chunk'
    })
    state.handleTextEvent({ ...child, type: 'text_delta', delta: 'live output' })
    state.handleTextEvent({
      ...child, type: 'trace_event',
      traceEvent: { id: 'live', kind: 'point', agentId: 'sibling', pointType: 'user_input', timestamp: 2, label: 'Live trace' }
    })
    await stopping
    state.handleTextEvent({ ...child, type: 'done' })
    const current = useAppStore.getState().sessions[0]
    expect(current.items.at(-1)?.id).toBe('notice')
    expect(current.subAgents?.[0]).toMatchObject({
      status: 'stopped', items: [{ content: 'final chunk', isStreaming: false }]
    })
    expect(current.subAgents?.[1].items[0].content).toBe('live output')
    expect(current.traceEvents?.map((ev) => ev.id).sort()).toEqual(['live', 'stop'])
  })
})
