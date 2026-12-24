import { describe, expect, it, vi } from 'vitest'
import {
  buildGeneratedImageContext,
  executeGeneratedImageTool,
  resolveImageEditReferences,
  type GeneratedImageContext
} from '../src/core/generated-image-tools'
import { executeOfficeAgentTool } from '../src/core/office-tools'
import { runTextTurn } from '../src/core/text-turn'
import type { GeneratedImageItem, TimelineItem, ToolCallRecord } from '../src/shared/types'

const workspaceRoot = '/active/workspace'
const copyId = 'a'.repeat(32)
const current: GeneratedImageItem = {
  id: 'img_current', path: '/private/aritsia/current-art.png', width: 1024, height: 768
}
const prior: GeneratedImageItem = {
  id: 'img_prior', path: 'D:\\Private Cache\\older-art.jpg', width: 512, height: 512
}
const inline: GeneratedImageItem = {
  id: 'img_inline', path: '/private/aritsia/inline.png'
}

function timeline(role: TimelineItem['role'], id: string, images: GeneratedImageItem[] = []): TimelineItem {
  return { role, id, mode: role === 'image_result' ? 'image' : 'text', content: '', createdAt: 1, images }
}

function createContext(
  options: Partial<Omit<GeneratedImageContext, 'callPython'>> = {},
  reply: (method: string, params: Record<string, unknown>) => unknown = (method) => {
    throw new Error(`Unexpected worker method: ${method}`)
  }
) {
  const worker = vi.fn(async (method: string, params: Record<string, unknown>) => reply(method, params))
  return {
    worker,
    context: {
      history: [],
      workspaceRoot,
      ...options,
      callPython: async <T>(method: string, params: Record<string, unknown>): Promise<T> =>
        await worker(method, params) as T
    }
  }
}

function officeContext(context: GeneratedImageContext) {
  return {
    ...context,
    outputDir: '/private/aritsia/previews',
    saveToDevice: async () => false,
    renderPdf: async () => { throw new Error('Unexpected PDF render') }
  }
}

describe('Generated image references shared by desktop and Android Agent tools', () => {
  it('lists current-turn and prior conversation result IDs without exposing local paths', async () => {
    const userImage = { id: 'ignored-user-image', path: '/private/input/attachment.png' }
    const { context, worker } = createContext({
      history: [timeline('user', 'user', [userImage]), timeline('image_result', 'old', [prior]),
        timeline('assistant', 'assistant', [inline])],
      generatedImages: new Map([[current.id, current]])
    })

    const listed = await executeGeneratedImageTool('list_generated_images', {}, context)
    expect(listed.payload.images).toEqual([
      { image_id: current.id, fileName: 'current-art.png', width: 1024, height: 768 },
      { image_id: inline.id, fileName: 'inline.png', width: undefined, height: undefined },
      { image_id: prior.id, fileName: 'older-art.jpg', width: 512, height: 512 }
    ])
    expect(JSON.stringify(listed)).not.toMatch(/Private Cache|\/private|ignored-user-image/i)
    const next = await executeGeneratedImageTool('list_generated_images', { offset: 2 }, context)
    expect(next.payload.images).toEqual([expect.objectContaining({ image_id: prior.id })])
    expect(worker).not.toHaveBeenCalled()

    const completeCopy: ToolCallRecord = {
      id: 'save', name: 'copy_generated_image_to_workspace', argsSummary: '', status: 'completed',
      outputLog: JSON.stringify({ image_id: prior.id, relativePath: 'Cover.jpg', sourcePath: prior.path })
    }
    const restored = buildGeneratedImageContext({
      ...timeline('assistant', 'with-copy', [prior, inline]),
      toolCalls: [
        completeCopy,
        { ...completeCopy, id: 'failed', status: 'error', outputLog: JSON.stringify({ relativePath: 'Failed copy.jpg' }) },
        { ...completeCopy, id: 'invalid', outputLog: JSON.stringify({ relativePath: prior.path }) }
      ]
    })
    expect(restored).toContain(JSON.stringify([prior.id, inline.id]))
    expect(restored).toContain('Cover.jpg')
    expect(restored).not.toContain('Failed copy.jpg')
    expect(restored).not.toContain('Private Cache')
  })

  it('rejects raw source paths and unknown IDs before calling the copy worker', async () => {
    const { context, worker } = createContext({
      generatedImages: new Map([[current.id, current]])
    }, () => ({ name: 'Final.png', relativePath: 'Final.png', mimeType: 'image/png' }))

    for (const args of [
      { source_path: current.path },
      { image_id: current.path },
      { image_id: 'img_does_not_exist', source_path: current.path }
    ]) {
      await expect(executeGeneratedImageTool('copy_generated_image_to_workspace', args, context))
        .rejects.toThrow(/generated image/i)
    }
    expect(worker).not.toHaveBeenCalled()

    const copied = await executeGeneratedImageTool('copy_generated_image_to_workspace', {
      image_id: current.id, output_name: 'Final'
    }, context)
    expect(worker).toHaveBeenCalledExactlyOnceWith('copy_generated_image_to_workspace', {
      workspace_root: workspaceRoot, source_path: current.path, target_name: 'Final'
    })
    expect(copied.payload).toMatchObject({ image_id: current.id, relativePath: 'Final.png' })
    expect(JSON.stringify(copied)).not.toContain(current.path)
  })

  it('reuses a saved workspace-relative result in Office insertions and image-generation references', async () => {
    const savedName = 'Character.png'
    const savedPath = `${workspaceRoot}/${savedName}`
    const { context, worker } = createContext({
      generatedImages: new Map([[current.id, current]])
    }, (method, params) => {
      if (method === 'copy_generated_image_to_workspace') {
        expect(params.source_path).toBe(current.path)
        return { name: savedName, relativePath: savedName, mimeType: 'image/png' }
      }
      if (method === 'resolve_workspace_image') {
        expect(params).toEqual({ workspace_root: workspaceRoot, workspace_file: savedName })
        return { path: savedPath, mimeType: 'image/png' }
      }
      if (method === 'edit_office_working_document') {
        return { name: 'Style guide.docx', workingCopyId: copyId, operationsApplied: 2 }
      }
      if (method === 'inspect_image') {
        expect(params.file_path).toBe(current.path)
        return { format: 'PNG', width: 1024, height: 768 }
      }
      throw new Error(`Unexpected worker method: ${method}`)
    })

    const copy = await executeGeneratedImageTool('copy_generated_image_to_workspace', {
      image_id: current.id, output_name: savedName
    }, context)
    const savedRef = (copy.payload as { relativePath?: string }).relativePath
    expect(savedRef).toBe(savedName)

    const office = await executeOfficeAgentTool('edit_office_document', {
      working_copy_id: copyId,
      operations: [
        { action: 'insert_image', paragraph: 1, workspace_image: savedRef },
        { action: 'insert_image', paragraph: 2, image_id: current.id }
      ]
    }, officeContext(context))
    const officeWrite = worker.mock.calls.find(([method]) => method === 'edit_office_working_document')?.[1]
    expect(officeWrite).toMatchObject({
      workspace_root: workspaceRoot, working_copy_id: copyId,
      operations: [{ action: 'insert_image', paragraph: 1 }, { action: 'insert_image', paragraph: 2 }]
    })
    const operations = officeWrite?.operations as Array<{ image_attachment_id: string }>
    const imageSources = officeWrite?.image_sources as Record<string, string>
    expect(new Set(operations.map((operation) => operation.image_attachment_id)).size).toBe(2)
    expect(operations.map((operation) => imageSources[operation.image_attachment_id])).toEqual([savedPath, current.path])
    for (const operation of operations) {
      expect(operation).not.toHaveProperty('workspace_image')
      expect(operation).not.toHaveProperty('image_id')
      expect(operation.image_attachment_id).not.toMatch(/[\\/]/)
    }
    expect(JSON.stringify(office)).not.toMatch(/\/private|\/active/)

    const references = await resolveImageEditReferences({
      reference_image_ids: [current.id, current.id],
      workspace_image_files: [savedRef, savedRef]
    }, context)
    expect(references).toEqual([
      expect.objectContaining({ id: current.id, kind: 'image', path: current.path, mimeType: 'image/png' }),
      expect.objectContaining({ id: `workspace_image:${savedName}`, kind: 'image', path: savedPath, mimeType: 'image/png' })
    ])
    expect(worker.mock.calls.filter(([method]) => method === 'resolve_workspace_image')).toHaveLength(2)
  })

  it('does not resolve generated IDs inherited from an unrelated session or a missing file', async () => {
    const unrelated = createContext()
    await expect(executeGeneratedImageTool('copy_generated_image_to_workspace', {
      image_id: prior.id
    }, unrelated.context)).rejects.toThrow(/not found in this conversation/)
    await expect(executeOfficeAgentTool('edit_office_document', {
      working_copy_id: copyId,
      operations: [{ action: 'insert_image', image_id: prior.id }]
    }, officeContext(unrelated.context))).rejects.toThrow(/not found in this conversation/)
    await expect(resolveImageEditReferences({ reference_image_ids: [prior.id] }, unrelated.context))
      .rejects.toThrow(/not found in this conversation/)
    for (const ref of ['/tmp/source.png', 'D:\\workspace\\source.png', '../outside.png']) {
      await expect(resolveImageEditReferences({ workspace_image_files: [ref] }, unrelated.context))
        .rejects.toThrow(/relative to the active workspace/)
    }
    expect(unrelated.worker).not.toHaveBeenCalled()

    const stale = createContext({ history: [timeline('image_result', 'earlier', [prior])] }, () => {
      throw new Error(`Image not found: ${prior.path}`)
    })
    const error: unknown = await resolveImageEditReferences({ reference_image_ids: [prior.id] }, stale.context)
      .catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).not.toContain(prior.path)
    expect(stale.worker).toHaveBeenCalledExactlyOnceWith('inspect_image', { file_path: prior.path })
  })

  it('registers native inline image results before executing tools in the same text round', async () => {
    const generatedImages = new Map<string, GeneratedImageItem>()
    const { context } = createContext({ generatedImages })
    const emit = vi.fn()
    const saveInlineImage = vi.fn(async () => inline.path)
    const request = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({
        id: 'response-one', status: 'completed', output: [
          { type: 'image_generation_call', id: 'native-image', result: 'fake-image-base64' },
          { type: 'function_call', id: 'native-call', call_id: 'find-image', name: 'list_generated_images', arguments: '{}' }
        ]
      }))
      .mockResolvedValueOnce(JSON.stringify({
        id: 'response-two', status: 'completed', output: [
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Image ready.' }] }
        ]
      }))

    const outcome = await runTextTurn({
      protocol: 'responses', model: 'test', requestId: 'turn-inline', sessionId: 'session', itemId: 'item',
      initialInput: [], tools: [{ type: 'function', name: 'list_generated_images' }], requestFields: {},
      signal: new AbortController().signal, emit, request, saveInlineImage,
      generatedImages, executeTool: async (_id, tool, args) => executeGeneratedImageTool(tool, JSON.parse(args), context)
    })

    expect(saveInlineImage).toHaveBeenCalledExactlyOnceWith('fake-image-base64')
    expect(request).toHaveBeenCalledTimes(2)
    const [image] = outcome.inlineImages
    expect(generatedImages.get(image.id)).toEqual(image)
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'inline_image', imageId: image.id }))
    const secondRequest = request.mock.calls[1][0]
    expect(JSON.stringify(secondRequest)).not.toContain('fake-image-base64')
    expect(secondRequest.input[0].content[0].text).toContain(image.id)
    const toolOutput = secondRequest.input.find((entry: { type: string }) => entry.type === 'function_call_output')
    expect(JSON.parse(toolOutput.output)).toMatchObject({ images: [{ image_id: image.id, fileName: 'inline.png' }] })
    expect(toolOutput.output).not.toContain(inline.path)
  })

  it('opens a fresh stream and saves an inline image after a rejected Responses SSE attempt', async () => {
    const emit = vi.fn()
    const saveInlineImage = vi.fn(async () => inline.path)
    const request = vi.fn()
      .mockImplementationOnce((_body, _requestId, consume) => {
        consume({ data: JSON.stringify({ type: 'response.failed', response: {
          status: 'failed', error: { message: 'context_length_exceeded' }
        } }) })
      })
      .mockImplementationOnce((_body, _requestId, consume) => {
        consume({ data: JSON.stringify({ type: 'response.completed', response: {
          status: 'completed', output: [{ type: 'image_generation_call', id: 'fresh', result: 'fresh-image' }]
        } }) })
      })
    const result = await runTextTurn({
      protocol: 'responses', model: 'test', requestId: 'resume', sessionId: 'session', itemId: 'item',
      initialInput: [{ role: 'user', content: 'earlier '.repeat(10000) }, { role: 'user', content: 'current' }],
      tools: [], requestFields: {}, signal: new AbortController().signal, emit, request, saveInlineImage
    })
    expect(request).toHaveBeenCalledTimes(2)
    expect(saveInlineImage).toHaveBeenCalledExactlyOnceWith('fresh-image')
    expect(result.inlineImages).toHaveLength(1)
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'inline_image', imagePath: inline.path }))
  })
})
