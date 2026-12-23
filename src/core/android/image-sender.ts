import { retainedImages, finalImageCount } from '../image-delivery'
import type { AritsiaBridge } from '@shared/bridge-types'
import type { GeneratedImageItem, AttachmentItem } from '@shared/types'
import { extname, joinPath, sanitizeFsName } from '../path-utils'
import { isAbortError, isLocalOnlyAttachment } from '../pure-engine'
import { callPython, readImageDimensions } from './environment'
import type { GenerationServices } from './generation-services'
import type { ModelRequests } from './model-requests'

export function createImageSender(
  { getEnv, loadSettings, tasks, appendTraceEvent, recordUsage }: GenerationServices,
  requestImage: ModelRequests['requestImage']
): AritsiaBridge['openai']['generateImage'] {
  const { emitImage, notifyAndroid } = tasks
  return async (payload) => {
    const settings = await loadSettings()
    const env = await getEnv()
    const generatedDir = joinPath(env.generatedDir, sanitizeFsName(payload.workspaceId, 'ws'))
    const { signal, finish } = tasks.start(
      payload.requestId,
      settings.locale === 'zh_CN' ? 'Aritsia 正在生图' : 'Aritsia Generating Image',
      payload.params.model
    )
    let images: GeneratedImageItem[] = []
    const startedAt = Date.now()
    try {
      await appendTraceEvent(payload.sessionId, {
        id: `tr_img_usr_${startedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'point',
        agentId: payload.sessionId,
        pointType: 'user_input',
        timestamp: startedAt,
        label: `Image Prompt (${payload.params.model})`,
        detail: (payload.params.prompt || '').slice(0, 8000)
      })

      const normalizedAttachments: AttachmentItem[] = []
      for (const att of payload.params.attachments || []) {
        if (isLocalOnlyAttachment(att)) continue
        const targetPath =
          att.selection?.submissionMode === 'inpaint_mask'
            ? att.path
            : att.selection?.extractedPath || att.path
        const ext = extname(targetPath || '').toLowerCase()
        if (targetPath && (ext === '.bmp' || ext === '.gif')) {
          const convOut = joinPath(
            env.cacheDir,
            `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`
          )
          await callPython('convert_to_png', { source_path: targetPath, output_path: convOut })
          normalizedAttachments.push({ ...att, path: convOut })
        } else {
          normalizedAttachments.push(att)
        }
      }

      images = await requestImage({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        itemId: payload.itemId,
        settings,
        providerId: payload.providerId,
        params: { ...payload.params, attachments: normalizedAttachments },
        generatedDir,
        signal,
        emit: emitImage
      })

      for (const image of images) await readImageDimensions(image)

      await recordUsage({
        kind: 'image',
        workspaceId: payload.workspaceId,
        sessionId: payload.sessionId,
        model: payload.params.model,
        success: true,
        imageCount: finalImageCount(images),
        durationMs: Date.now() - startedAt
      })

      emitImage({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        itemId: payload.itemId,
        type: 'done',
        images
      })

      const doneAt = Date.now()
      await appendTraceEvent(payload.sessionId, {
        id: `tr_img_span_${doneAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'span',
        agentId: payload.sessionId,
        phase: 'tool',
        startAt: startedAt,
        endAt: Math.max(startedAt + 80, doneAt),
        label: `Image Gen (${payload.params.model})`,
        detail: `Prompt: ${payload.params.prompt}\nSize: ${payload.params.size} · Count: ${finalImageCount(images)}`,
        finalResult: `Generated ${finalImageCount(images)} image(s)`,
        previewImages: images.map((i) => i.path)
      })

      notifyAndroid(
        settings.locale === 'zh_CN' ? 'Aritsia 图像生成完成' : 'Aritsia Image Ready',
        `${finalImageCount(images)} image(s) · ${payload.params.model}`,
        true,
        payload.sessionId,
        null
      )
      return { ok: true, images }
    } catch (err) {
      const aborted = signal.aborted || isAbortError(err)
      const errMsg = err instanceof Error ? err.message : String(err)
      images = retainedImages(err, images, aborted)
      if (!aborted) {
        await recordUsage({
          kind: 'image',
          workspaceId: payload.workspaceId,
          sessionId: payload.sessionId,
          model: payload.params.model,
          success: false,
          imageCount: finalImageCount(images),
          durationMs: Date.now() - startedAt,
          error: errMsg
        })
        await appendTraceEvent(payload.sessionId, {
          id: `tr_img_err_${Date.now()}`,
          kind: 'point',
          agentId: payload.sessionId,
          pointType: 'error',
          timestamp: Date.now(),
          label: `Image Gen Failed (${payload.params.model})`,
          detail: errMsg
        })
        notifyAndroid(
          settings.locale === 'zh_CN' ? 'Aritsia 生图失败' : 'Aritsia Image Failed',
          errMsg.slice(0, 140),
          false,
          payload.sessionId,
          null
        )
      }
      emitImage({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        itemId: payload.itemId,
        type: 'error',
        images,
        error: aborted ? 'ABORTED' : errMsg
      })
      return { ok: false, ...(images.length && { images }), error: aborted ? 'ABORTED' : errMsg }
    } finally {
      finish()
    }
  }
}
