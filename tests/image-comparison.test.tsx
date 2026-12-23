import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttachmentItem, ImageGenerationParams, SelectionExtractInfo, Session } from '../src/shared/types'
import type { GenerateImageRequest } from '../src/shared/bridge-types'
import { createDefaultSettings } from '../src/core/pure-engine'
import { comparisonSourcePath } from '../src/renderer/components/Chat/ImageComparison'
import { useAppStore } from '../src/renderer/store/useAppStore'

const initialState = useAppStore.getState()
afterEach(() => {
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
})

const reference: AttachmentItem = {
  id: 'style', kind: 'image', name: 'style.png', path: 'style.png', sourcePath: 'style.png', mimeType: 'image/png'
}
const selection: SelectionExtractInfo = {
  submissionMode: 'extract', extractedPath: 'crop.png', inpaintMaskPath: 'mask.png',
  width: 32, height: 24, sourceWidth: 256, sourceHeight: 256,
  bbox: { left: 10, top: 20, right: 42, bottom: 44, width: 32, height: 24 }
}
const selected: AttachmentItem = {
  ...reference, id: 'edit', name: 'round2.png', path: 'round2.png', sourcePath: 'round2.png', selection
}

function imageParams(...attachments: AttachmentItem[]): ImageGenerationParams {
  return { model: 'model', prompt: 'edit', n: 1, size: 'auto', quality: 'auto', background: 'auto', attachments }
}

describe('original image in generated image comparisons', () => {
  it.each(['extract', 'inpaint_mask'] as const)('uses the selected source for %s, leaving request files intact', (submissionMode) => {
    const params = imageParams(reference, { ...selected, selection: { ...selection, submissionMode } })
    expect(comparisonSourcePath({ imageParams: params })).toBe('round2.png')
    expect(params.attachments[1].selection).toEqual({ ...selection, submissionMode })
  })

  it('keeps distinct sources after saving a manual edit followed by an agent edit of a bitmap', async () => {
    const generateImage = vi.fn<(request: GenerateImageRequest) => void>()
    const snapshots: Session[] = []
    const save = (session: Session) => snapshots.push(JSON.parse(JSON.stringify(session)))
    vi.stubGlobal('window', { aritsia: { session: { save }, openai: { generateImage } } })
    const task = { requestId: 'agent', sessionId: 's', itemId: 'reply', liveTokensPerSecond: 0 }
    useAppStore.setState({
      settings: createDefaultSettings('test'), activeSessionId: 's', activeTextTasks: { s: task },
      sessions: [{
        id: 's', workspaceId: 'w', kind: 'chat', title: 'Edit', folderName: 'test', status: 'active',
        stage: 'b', started: true, unreadDone: false, hasError: false, contextUsedTokens: 0,
        selectedTextModel: 'text', selectedImageModel: 'image', createdAt: 0, updatedAt: 0,
        items: [{ id: 'reply', role: 'assistant', mode: 'text', content: '', createdAt: 0 }]
      }]
    })
    const { sendImageGeneration, handleImageEvent, handleTextEvent } = useAppStore.getState()
    await sendImageGeneration({ prompt: 'edit', attachments: [reference, selected] })
    const [request] = generateImage.mock.calls[0]
    expect(request.params.attachments[1].selection).toEqual(selection)
    handleImageEvent({ ...request, type: 'done', images: [{ id: 'manual', path: 'out.png' }] })

    const converted = { ...selected, sourcePath: 'original.bmp', path: 'conv_123.png' }
    handleTextEvent({
      ...task, type: 'agent_image_generated',
      generatedResult: {
        itemId: 'result', model: 'image', params: imageParams(converted), images: [{ id: 'agent', path: 'out2.png' }]
      }
    })
    const results = snapshots.at(-1)!.items.filter((item) => item.role === 'image_result')
    expect(results.map(comparisonSourcePath)).toEqual(['round2.png', 'original.bmp'])
  })

  it.each([
    ['gif_frame', 'animation.gif', 'frame-3.png'],
    ['psd_layer', 'art.psd', 'layer-2.png']
  ] as const)('keeps the editable %s image as the source for a saved attachment', (kind, sourcePath, path) => {
    expect(comparisonSourcePath({ attachments: [{ ...selected, kind, path, sourcePath }] })).toBe(path)
  })

  it('preserves the first ordinary reference and hides comparison for text-only requests', () => {
    expect(comparisonSourcePath({ imageParams: imageParams(reference, { ...selected, selection: undefined }) })).toBe(reference.path)
    expect(comparisonSourcePath({ imageParams: imageParams() })).toBeUndefined()
  })
})
