import { retainedImages, finalImageCount } from '../../core/image-delivery'
import { ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import type { GeneratedImageItem, AttachmentItem, ImageGenEvent, ImageInspectResult, TraceEvent } from '@shared/types'
import type { GenerateImageRequest } from '@shared/bridge-types'
import { runImageGenerationWithRetry } from '../openai-service'
import { isAbortError, isLocalOnlyAttachment } from '../../core/pure-engine'
import type { IpcServices } from './services'
import { sendToRenderer } from './windows'

type ImageServices = Pick<
  IpcServices,
  | 'storage'
  | 'usageStore'
  | 'python'
  | 'subAgentManager'
  | 'notifyUser'
  | 'audit'
  | 'historyStore'
  | 'activeAbortControllers'
>

export function registerImageHandlers(services: ImageServices): void {
  const {
    storage,
    usageStore,
    python,
    subAgentManager,
    notifyUser,
    audit,
    historyStore,
    activeAbortControllers
  } = services

  ipcMain.handle(
    'openai:generateImage',
    async (_ev, payload: GenerateImageRequest) => {
      const settings = storage.getSettings()
      const ws = storage.getWorkspace(payload.workspaceId)
      const generatedDir = ws ? storage.getWorkspaceGeneratedDir(ws) : storage.getCacheDir()

      const controller = new AbortController()
      activeAbortControllers.set(payload.requestId, controller)
      subAgentManager.markAgentRunning(payload.sessionId)
      let images: GeneratedImageItem[] = []
      const startedAt = Date.now()
      let batchOutputDir: string | undefined
      let batchCommitted = false
      const emit = (ev: ImageGenEvent) => sendToRenderer('openai:imageEvent', ev)
      const onImageTrace = (tr: TraceEvent) =>
        subAgentManager.appendTraceEvent(payload.sessionId, tr)

      // Item 1: Record direct user-initiated image generation prompt in trajectory trace
      const attSummary =
        payload.params.attachments && payload.params.attachments.length > 0
          ? `\n[Attachments: ${payload.params.attachments.map((a) => a.name).join(', ')}]`
          : ''
      onImageTrace({
        id: `tr_img_usr_${startedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'point',
        agentId: payload.sessionId,
        pointType: 'user_input',
        timestamp: startedAt,
        label: `Image Prompt (${payload.params.model})`,
        detail: `${(payload.params.prompt || '').slice(0, 8000)}${attSummary}`.trim()
      })

      try {
        if (payload.purpose === 'batch') {
          batchOutputDir = fs.mkdtempSync(path.join(generatedDir, 'batch-'))
        }
        const normalizedAttachments: AttachmentItem[] = []
        for (const att of payload.params.attachments || []) {
          controller.signal.throwIfAborted()
          // Item #4: Raw PSD attachments only apply locally and are NEVER sent to remote models
          if (isLocalOnlyAttachment(att)) continue
          const targetPath =
            att.selection?.submissionMode === 'inpaint_mask'
              ? att.path
              : att.selection?.extractedPath || att.path
          const ext = path.extname(targetPath || '').toLowerCase()
          if (targetPath && (ext === '.bmp' || ext === '.gif')) {
            const convOut = path.join(
              batchOutputDir ?? storage.getCacheDir(),
              `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`
            )
            await python.call('convert_to_png', {
              source_path: targetPath,
              output_path: convOut
            })
            normalizedAttachments.push({ ...att, path: convOut })
          } else {
            normalizedAttachments.push(att)
          }
        }

        images = await runImageGenerationWithRetry({
          audit,
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          settings,
          providerId: payload.providerId,
          params: { ...payload.params, attachments: normalizedAttachments },
          generatedDir: batchOutputDir ?? generatedDir,
          signal: controller.signal,
          emit
        })

        for (const img of images) {
          if (batchOutputDir) controller.signal.throwIfAborted()
          try {
            const meta = await python.call<ImageInspectResult>('inspect_image', {
              file_path: img.path
            })
            img.width = meta.width
            img.height = meta.height
          } catch {
            // optional metadata
          }
        }

        if (batchOutputDir) controller.signal.throwIfAborted()

        usageStore.record({
          kind: 'image',
          workspaceId: payload.workspaceId,
          sessionId: payload.sessionId,
          model: payload.params.model,
          success: true,
          imageCount: finalImageCount(images),
          durationMs: Date.now() - startedAt
        })

        // F05: Persist generation record for searchable history & A/B reproducibility
        try {
          const refPaths = normalizedAttachments
            .map((a) => a.selection?.extractedPath || a.path)
            .filter(Boolean)
          const maskAtt = normalizedAttachments.find((a) => a.selection?.inpaintMaskPath)
          historyStore.add({
            sessionId: payload.sessionId,
            workspaceId: payload.workspaceId,
            providerId: payload.providerId,
            model: payload.params.model,
            prompt: payload.params.prompt,
            negativePrompt: payload.params.negativePrompt,
            size: payload.params.size,
            quality: payload.params.quality,
            background: payload.params.background,
            geminiLayerMode: payload.params.geminiLayerMode,
            seed: payload.params.seed,
            requestId: payload.requestId,
            maskPath: maskAtt?.selection?.inpaintMaskPath,
            parentImagePath: refPaths[0],
            referenceImagePaths: refPaths,
            outputPaths: images.map((i) => i.path),
            tags: []
          })
        } catch {
          // non-fatal
        }

        batchCommitted = Boolean(batchOutputDir)
        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          type: 'done',
          images
        })

        // Item 1: Record image generation execution span with preview thumbnails in trajectory trace
        const doneAt = Date.now()
        onImageTrace({
          id: `tr_img_span_${doneAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: payload.sessionId,
          phase: 'tool',
          startAt: startedAt,
          endAt: Math.max(startedAt + 80, doneAt),
          label: `Image Gen (${payload.params.model})`,
          detail: `Prompt: ${payload.params.prompt}\nSize: ${payload.params.size} · Quality: ${payload.params.quality} · Background: ${payload.params.background} · Count: ${finalImageCount(images)}`,
          finalResult: `Generated ${finalImageCount(images)} image(s)`,
          previewImages: images.map((i) => i.path)
        })

        notifyUser(
          settings.locale === 'zh_CN' ? 'Aritsia 图像生成完成' : 'Aritsia Image Ready',
          `${finalImageCount(images)} image(s) · ${payload.params.model}`,
          true
        )

        return { ok: true, images }
      } catch (err) {
        const aborted = controller.signal.aborted || isAbortError(err)
        const errMsg = err instanceof Error ? err.message : String(err)
        images = retainedImages(err, images, aborted)
        if (images.length) batchCommitted = true
        if (!aborted) {
          usageStore.record({
            kind: 'image',
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            model: payload.params.model,
            success: false,
            imageCount: finalImageCount(images),
            durationMs: Date.now() - startedAt,
            error: errMsg
          })
          onImageTrace({
            id: `tr_img_err_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            kind: 'point',
            agentId: payload.sessionId,
            pointType: 'error',
            timestamp: Date.now(),
            label: `Image Gen Failed (${payload.params.model})`,
            detail: errMsg
          })
          notifyUser(
            settings.locale === 'zh_CN' ? 'Aritsia 生图失败' : 'Aritsia Image Generation Failed',
            errMsg.slice(0, 140),
            false
          )
        }
        emit({
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          itemId: payload.itemId,
          type: 'error',
          images,
          error: aborted ? 'ABORTED' : errMsg
        })
        return { ok: false, ...(images.length && { images }), error: aborted ? 'ABORTED' : errMsg }
      } finally {
        if (batchOutputDir && !batchCommitted) {
          try {
            fs.rmSync(batchOutputDir, { recursive: true, force: true })
          } catch (err) {
            console.warn('Could not remove unfinished batch output', err)
          }
        }
        activeAbortControllers.delete(payload.requestId)
        subAgentManager.unmarkAgentRunning(payload.sessionId)
      }
    }
  )
}
