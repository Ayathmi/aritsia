import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImageGenerationParams, Session } from '../src/shared/types'
import { useAppStore } from '../src/renderer/store/useAppStore'
import { dispatchAndroidBack, registerBackHandler } from '../src/renderer/utils/back-navigation'

const initialState = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initialState, true)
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
    expect(useAppStore.getState().activeImageTasks.session.partialImagePath).toBeUndefined()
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
