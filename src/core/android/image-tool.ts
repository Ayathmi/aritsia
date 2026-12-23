import { finalImageCount, toolImages } from '../image-delivery'
import { incompleteImageResult } from '../generated-image-tools'
import type { AttachmentItem } from '@shared/types'
import { describeGeneratedImage, resolveImageEditReferences, type GeneratedImageContext } from '../generated-image-tools'
import { agentLayerMode, isLocalOnlyAttachment } from '../pure-engine'
import { readImageDimensions } from './environment'
import type { ModelRequests } from './model-requests'
import type { Tasks } from './tasks'
import type { ToolArgs, ToolContext, ToolResult } from './tool-context'
import type { RecordUsage } from './usage'

export function createImageTool(
  requestImage: ModelRequests['requestImage'],
  { emitText, emitImage }: Tasks,
  recordUsage: RecordUsage
) {
  return async (args: ToolArgs, ctx: ToolContext, imageContext: GeneratedImageContext): Promise<ToolResult> => {
    const prompt = String(args.prompt || '').trim()
    if (!prompt) throw new Error('prompt cannot be empty')
    if (ctx.controlMode === 'accelerate' && ctx.generatedCountThisTurn >= 1) {
      return {
        ok: false,
        summary: 'Awaiting user review',
        payload: {
          ok: false,
          error: 'Already generated one round this turn. Present the result to the user for review.'
        }
      }
    }

    // Collect latest sendable (non-PSD) attachments
    const model = ctx.imageModel || ctx.settings.defaultImageModel
    const geminiLayerMode = agentLayerMode(ctx.settings, model, ctx.imageProviderId, args.layer_mode, ctx.imageDefaults.geminiLayerMode)
    const explicitReferences = await resolveImageEditReferences(args, imageContext)
    let refAtts: AttachmentItem[] = []
    const useSource = args.use_source_images ?? args.use_latest_attachments ?? !explicitReferences.length
    if (useSource) {
      for (let i = ctx.history.length - 1; i >= 0; i--) {
        const it = ctx.history[i]
        if (it.role === 'user' && it.attachments && it.attachments.length > 0) {
          const sendable = it.attachments.filter((a) => !isLocalOnlyAttachment(a))
          if (sendable.length > 0) {
            refAtts = sendable
            break
          }
        }
      }
    }
    const imgParams = {
      model,
      geminiLayerMode,
      prompt,
      size: typeof args.size === 'string' && args.size ? args.size : ctx.imageDefaults.size,
      quality:
        (args.quality as 'auto' | 'low' | 'medium' | 'high' | undefined) ||
        ctx.imageDefaults.quality,
      background:
        (args.background as 'auto' | 'transparent' | 'opaque' | undefined) ||
        ctx.imageDefaults.background,
      n:
        typeof args.n === 'number'
          ? Math.max(1, Math.min(10, Math.round(args.n)))
          : ctx.imageDefaults.n,
      attachments: [...refAtts, ...explicitReferences]
    }
    const { images, problem } = await toolImages(requestImage({
      requestId: `${ctx.requestId}_img_${Date.now()}`,
      sessionId: ctx.sessionId,
      itemId: `msg_img_${Date.now()}`,
      settings: ctx.settings,
      providerId: ctx.imageProviderId,
      params: imgParams,
      generatedDir: ctx.generatedDir,
      signal: ctx.signal,
      emit: (imgEv) => {
        if (imgEv.type === 'partial_image' || imgEv.type === 'retry') {
          emitText({
            ...imgEv,
            type: imgEv.type,
            imageReceipt: imgEv.images?.at(-1)?.receipt,
            requestId: ctx.requestId,
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
            itemId: ctx.itemId
          })
        } else {
          emitImage(imgEv)
        }
      }
    }))
    for (const img of images) {
      await readImageDimensions(img)
      ctx.generatedImages.set(img.id, img)
    }
    ctx.generatedCountThisTurn += 1
    const nextRound = ctx.currentGoal ? ctx.currentGoal.currentRound + 1 : undefined
    if (!problem && ctx.currentGoal && nextRound) {
      ctx.currentGoal = {
        ...ctx.currentGoal,
        currentRound: nextRound,
        status: 'awaiting_review',
        updatedAt: Date.now()
      }
      emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        itemId: ctx.itemId,
        type: 'goal_updated',
        goal: ctx.currentGoal
      })
    }
    emitText({
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      agentId: ctx.agentId,
      itemId: ctx.itemId,
      type: 'agent_image_generated',
      generatedResult: {
        itemId: `msg_img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        model: imgParams.model,
        images,
        params: imgParams,
        error: problem?.message,
        interrupted: problem?.name === 'AbortError',
        iterationRound: problem ? undefined : nextRound
      }
    })
    await recordUsage({
      kind: 'image',
      workspaceId: ctx.workspaceId,
      sessionId: ctx.sessionId,
      model: imgParams.model,
      success: !problem,
      error: problem?.message,
      imageCount: finalImageCount(images)
    })
    if (problem) return incompleteImageResult(images, problem)
    return {
      ok: true,
      previewImages: images.map((im) => im.path),
      summary: `Generated ${finalImageCount(images)} image(s)`,
      payload: { ok: true, count: finalImageCount(images), images: images.map(describeGeneratedImage) }
    }
  }
}

export type ImageTool = ReturnType<typeof createImageTool>
