import fs from 'fs'
import path from 'path'
import type {
  AppSettings,
  AttachmentItem,
  ControlMode,
  ImageGenerationParams,
  ImageInspectResult,
  IterationGoal,
  PsdInspectResult,
  TextStreamEvent,
  TimelineItem
} from '@shared/types'
import { getAllowedToolNames } from '@shared/agent-tools'
import type { StorageManager } from './storage'
import type { UsageStore } from './usage-store'
import type { PythonRuntimeManager } from './python-runtime'
import { runImageGenerationWithRetry } from './openai-service'

/**
 * Strictly validates that a candidate file path resides within one of the allowed workspace/session roots.
 * Prevents any directory traversal (e.g. "..\\..\\Windows") outside the workspace sandbox.
 */
export function isPathInsideAllowedRoots(targetPath: string, allowedRoots: string[]): boolean {
  if (!targetPath || allowedRoots.length === 0) return false
  const resolvedTarget = path.resolve(targetPath).toLowerCase()
  for (const root of allowedRoots) {
    if (!root) continue
    const resolvedRoot = path.resolve(root).toLowerCase()
    if (resolvedTarget === resolvedRoot) return true
    const withSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep
    if (resolvedTarget.startsWith(withSep)) return true
  }
  return false
}

export interface AgentToolContext {
  requestId: string
  workspaceId: string
  sessionId: string
  itemId: string
  controlMode: ControlMode
  imageModel: string
  imageDefaults: {
    size: string
    quality: ImageGenerationParams['quality']
    background: ImageGenerationParams['background']
    n: number
  }
  settings: AppSettings
  history: TimelineItem[]
  currentGoal: IterationGoal | null
  generatedDir: string
  signal: AbortSignal
  storage: StorageManager
  usageStore: UsageStore
  python: PythonRuntimeManager
  emitText: (ev: TextStreamEvent) => void
  /** Counter of image generations executed in this user turn (guards Tier 3 to 1 round per review) */
  generatedCountThisTurn: number
}

export interface ToolExecutionOutput {
  ok: boolean
  summary: string
  payload: Record<string, unknown>
}

function collectLatestReferenceAttachments(history: TimelineItem[]): AttachmentItem[] {
  // Search backwards for the most recent user message containing attachments
  for (let i = history.length - 1; i >= 0; i--) {
    const it = history[i]
    if (it.role === 'user' && it.attachments && it.attachments.length > 0) {
      return it.attachments
    }
  }
  return []
}

function summarizeArgs(name: string, args: Record<string, unknown>): string {
  if (name === 'prepare_image_prompt' || name === 'generate_image') {
    const p = String(args.prompt || '').trim()
    return p.length > 90 ? `${p.slice(0, 90)}…` : p
  }
  if (name === 'set_iteration_goal') {
    return String(args.title || '')
  }
  if (name === 'inspect_art_file') {
    return path.basename(String(args.file_path || ''))
  }
  if (name === 'list_workspace_files') {
    return args.query ? `filter: ${String(args.query)}` : '*'
  }
  return ''
}

export async function executeSafeAgentTool(
  toolCallId: string,
  toolName: string,
  rawArgs: string,
  ctx: AgentToolContext
): Promise<ToolExecutionOutput> {
  const allowed = getAllowedToolNames(ctx.controlMode)
  if (!allowed.includes(toolName)) {
    const errMsg = `Permission denied: tool "${toolName}" is not permitted in control mode "${ctx.controlMode}".`
    return { ok: false, summary: errMsg, payload: { ok: false, error: errMsg } }
  }

  let args: Record<string, unknown> = {}
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {}
  } catch {
    return {
      ok: false,
      summary: 'Invalid tool arguments JSON',
      payload: { ok: false, error: 'Invalid JSON arguments' }
    }
  }

  const argsSummary = summarizeArgs(toolName, args)
  ctx.emitText({
    requestId: ctx.requestId,
    sessionId: ctx.sessionId,
    itemId: ctx.itemId,
    type: 'tool_start',
    toolCall: {
      id: toolCallId,
      name: toolName,
      argsSummary,
      status: 'running'
    }
  })

  try {
    const ws = ctx.storage.getWorkspace(ctx.workspaceId)
    const allowedRoots: string[] = [
      ...(ws?.folders || []),
      ctx.generatedDir,
      ctx.storage.getStorageRoot()
    ]

    let output: ToolExecutionOutput

    if (toolName === 'list_workspace_files') {
      const allFiles = ctx.storage.scanWorkspaceFiles(ctx.workspaceId, 300)
      const q = String(args.query || '').trim().toLowerCase()
      const matched = (q
        ? allFiles.filter(
            (f) =>
              f.name.toLowerCase().includes(q) || f.relativePath.toLowerCase().includes(q)
          )
        : allFiles
      ).slice(0, 60)

      output = {
        ok: true,
        summary: `${matched.length} files`,
        payload: {
          ok: true,
          workspaceName: ws?.name || '',
          totalMatched: matched.length,
          files: matched.map((f) => ({
            name: f.name,
            path: f.path,
            relativePath: f.relativePath,
            ext: f.ext,
            sizeBytes: f.size
          }))
        }
      }
    } else if (toolName === 'inspect_art_file') {
      const requested = String(args.file_path || '').trim()
      if (!requested) {
        throw new Error('file_path is required')
      }
      // Support relative path inside workspace primaryFolder
      const candidatePath = path.isAbsolute(requested)
        ? requested
        : path.resolve(ws?.primaryFolder || '', requested)

      if (!isPathInsideAllowedRoots(candidatePath, allowedRoots)) {
        throw new Error('Access denied: file is outside the active workspace sandbox.')
      }
      if (!fs.existsSync(candidatePath)) {
        throw new Error(`File not found: ${candidatePath}`)
      }

      const ext = path.extname(candidatePath).toLowerCase()
      if (ext === '.psd') {
        const psd = await ctx.python.call<PsdInspectResult>('inspect_psd', {
          psd_path: candidatePath,
          thumb_dir: ctx.storage.getCacheDir()
        })
        output = {
          ok: true,
          summary: `PSD ${psd.width}×${psd.height} (${psd.layerCount} layers)`,
          payload: {
            ok: true,
            format: 'PSD',
            width: psd.width,
            height: psd.height,
            colorMode: psd.colorMode,
            depth: psd.depth,
            layerCount: psd.layerCount,
            layers: psd.layers.map((l) => ({
              id: l.id,
              name: l.name,
              isGroup: l.isGroup,
              visible: l.visible,
              hasEffects: l.hasEffects,
              childCount: l.children.length
            }))
          }
        }
      } else {
        const img = await ctx.python.call<ImageInspectResult>('inspect_image', {
          file_path: candidatePath
        })
        output = {
          ok: true,
          summary: `${img.format} ${img.width}×${img.height}`,
          payload: {
            ok: true,
            format: img.format,
            width: img.width,
            height: img.height,
            hasAlpha: img.hasAlpha,
            is8BitPng: img.is8BitPng,
            isAnimated: img.isAnimated,
            frameCount: img.frameCount
          }
        }
      }
    } else if (toolName === 'prepare_image_prompt') {
      const prompt = String(args.prompt || '').trim()
      if (!prompt) throw new Error('prompt cannot be empty')

      const size = typeof args.size === 'string' && args.size.trim() ? args.size.trim() : undefined
      const quality =
        args.quality === 'auto' ||
        args.quality === 'low' ||
        args.quality === 'medium' ||
        args.quality === 'high'
          ? args.quality
          : undefined
      const background =
        args.background === 'auto' ||
        args.background === 'transparent' ||
        args.background === 'opaque'
          ? args.background
          : undefined
      const n =
        typeof args.n === 'number' && Number.isFinite(args.n)
          ? Math.max(1, Math.min(10, Math.round(args.n)))
          : undefined

      const attachmentPaths =
        args.use_latest_attachments !== false
          ? collectLatestReferenceAttachments(ctx.history)
              .map((a) => a.selection?.extractedPath || a.path)
              .filter((p) => p && fs.existsSync(p))
          : undefined

      ctx.emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        itemId: ctx.itemId,
        type: 'fill_image_prompt',
        filledPrompt: {
          prompt,
          size,
          quality,
          background,
          n,
          attachmentPaths
        }
      })

      output = {
        ok: true,
        summary: 'Filled composer in Image Mode (awaiting user send)',
        payload: {
          ok: true,
          status: 'filled_not_sent',
          promptLength: prompt.length,
          note: 'Composer switched to Image Mode with the prompt ready for the user to review/edit and click Generate.'
        }
      }
    } else if (toolName === 'set_iteration_goal') {
      const title = String(args.title || '').trim()
      const criteria = Array.isArray(args.criteria)
        ? args.criteria.map((c) => String(c).trim()).filter(Boolean)
        : []
      if (!title) throw new Error('Goal title is required')

      const nextGoal: IterationGoal = {
        title,
        criteria,
        status: 'active',
        currentRound: ctx.currentGoal?.status === 'ended' ? 0 : ctx.currentGoal?.currentRound || 0,
        updatedAt: Date.now()
      }
      ctx.currentGoal = nextGoal

      ctx.emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        itemId: ctx.itemId,
        type: 'goal_updated',
        goal: nextGoal
      })

      output = {
        ok: true,
        summary: title,
        payload: {
          ok: true,
          goal: nextGoal
        }
      }
    } else if (toolName === 'generate_image') {
      if (ctx.controlMode === 'accelerate' && ctx.generatedCountThisTurn >= 1) {
        const msg =
          'An image has already been generated for this round. Present it to the user for review and wait for their feedback before starting another round.'
        output = { ok: false, summary: msg, payload: { ok: false, error: msg } }
      } else {
        const prompt = String(args.prompt || '').trim()
        if (!prompt) throw new Error('prompt is required')

        const model = ctx.imageModel || ctx.settings.defaultImageModel
        if (!model) {
          throw new Error('No image generation model configured in Settings.')
        }

        const useSource = args.use_source_images !== false
        const sourceAttachments = useSource ? collectLatestReferenceAttachments(ctx.history) : []

        // Normalize BMP/GIF attachments to PNG for OpenAI Images API reliability
        const normalizedAttachments: AttachmentItem[] = []
        for (const att of sourceAttachments) {
          const targetPath =
            att.selection?.submissionMode === 'inpaint_mask'
              ? att.path
              : att.selection?.extractedPath || att.path
          const ext = path.extname(targetPath || '').toLowerCase()
          if (targetPath && (ext === '.bmp' || ext === '.gif')) {
            const convOut = path.join(
              ctx.storage.getCacheDir(),
              `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`
            )
            await ctx.python.call('convert_to_png', {
              source_path: targetPath,
              output_path: convOut
            })
            normalizedAttachments.push({ ...att, path: convOut })
          } else {
            normalizedAttachments.push(att)
          }
        }

        const genParams: ImageGenerationParams = {
          model,
          prompt,
          size:
            typeof args.size === 'string' && args.size.trim()
              ? args.size.trim()
              : ctx.imageDefaults.size || 'auto',
          quality:
            args.quality === 'auto' ||
            args.quality === 'low' ||
            args.quality === 'medium' ||
            args.quality === 'high'
              ? args.quality
              : ctx.imageDefaults.quality || 'auto',
          background:
            args.background === 'auto' ||
            args.background === 'transparent' ||
            args.background === 'opaque'
              ? args.background
              : ctx.imageDefaults.background || 'auto',
          n:
            typeof args.n === 'number' && Number.isFinite(args.n)
              ? Math.max(1, Math.min(10, Math.round(args.n)))
              : ctx.imageDefaults.n || 1,
          attachments: normalizedAttachments
        }

        const imgStartedAt = Date.now()
        const imgItemId = `msg_img_agent_${imgStartedAt}_${Math.random().toString(36).slice(2, 6)}`
        const images = await runImageGenerationWithRetry({
          requestId: `${ctx.requestId}_img_${ctx.generatedCountThisTurn}`,
          sessionId: ctx.sessionId,
          itemId: imgItemId,
          settings: ctx.settings,
          params: genParams,
          generatedDir: ctx.generatedDir,
          signal: ctx.signal,
          emit: (imgEv) => {
            if (imgEv.type === 'partial_image' && imgEv.imagePath) {
              ctx.emitText({
                requestId: ctx.requestId,
                sessionId: ctx.sessionId,
                itemId: ctx.itemId,
                type: 'partial_image',
                imagePath: imgEv.imagePath
              })
            } else if (imgEv.type === 'retry') {
              ctx.emitText({
                requestId: ctx.requestId,
                sessionId: ctx.sessionId,
                itemId: ctx.itemId,
                type: 'retry',
                retryAttempt: imgEv.retryAttempt,
                retryDelayMs: imgEv.retryDelayMs,
                error: imgEv.error
              })
            }
          }
        })

        // Inspect generated dimensions
        for (const img of images) {
          try {
            const meta = await ctx.python.call<ImageInspectResult>('inspect_image', {
              file_path: img.path
            })
            img.width = meta.width
            img.height = meta.height
          } catch {
            // optional metadata
          }
        }

        ctx.usageStore.record({
          kind: 'image',
          workspaceId: ctx.workspaceId,
          sessionId: ctx.sessionId,
          model: genParams.model,
          success: true,
          imageCount: images.length,
          durationMs: Date.now() - imgStartedAt
        })

        ctx.generatedCountThisTurn += 1

        let iterationRound: number | undefined
        if (ctx.controlMode === 'accelerate') {
          const prevGoal = ctx.currentGoal || {
            title: prompt.slice(0, 40),
            criteria: [],
            status: 'active' as const,
            currentRound: 0,
            updatedAt: Date.now()
          }
          iterationRound = prevGoal.currentRound + 1
          ctx.currentGoal = {
            ...prevGoal,
            currentRound: iterationRound,
            status: 'awaiting_review',
            updatedAt: Date.now()
          }
          ctx.emitText({
            requestId: ctx.requestId,
            sessionId: ctx.sessionId,
            itemId: ctx.itemId,
            type: 'goal_updated',
            goal: ctx.currentGoal
          })
        }

        ctx.emitText({
          requestId: ctx.requestId,
          sessionId: ctx.sessionId,
          itemId: ctx.itemId,
          type: 'agent_image_generated',
          generatedResult: {
            itemId: imgItemId,
            model: genParams.model,
            images,
            params: genParams,
            iterationRound
          }
        })

        output = {
          ok: true,
          summary: `${images.length} image(s) · ${genParams.model}${iterationRound ? ` · R${iterationRound}` : ''}`,
          payload: {
            ok: true,
            model: genParams.model,
            imageCount: images.length,
            iterationRound,
            images: images.map((im) => ({
              fileName: path.basename(im.path),
              width: im.width,
              height: im.height,
              revisedPrompt: im.revisedPrompt
            })),
            instruction:
              ctx.controlMode === 'accelerate'
                ? `Round ${iterationRound} image has been delivered to the user for review. Summarize this round briefly and wait for user review feedback or "End Iteration".`
                : 'The generated image has been displayed to the user in the timeline. Summarize briefly.'
          }
        }
      }
    } else {
      throw new Error(`Unknown tool: ${toolName}`)
    }

    ctx.emitText({
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      itemId: ctx.itemId,
      type: 'tool_done',
      toolCall: {
        id: toolCallId,
        name: toolName,
        argsSummary,
        status: output.ok ? 'completed' : 'error',
        resultSummary: output.summary,
        error: output.ok ? undefined : output.summary
      }
    })
    return output
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    if (toolName === 'generate_image') {
      ctx.usageStore.record({
        kind: 'image',
        workspaceId: ctx.workspaceId,
        sessionId: ctx.sessionId,
        model: ctx.imageModel || ctx.settings.defaultImageModel,
        success: false,
        imageCount: 0,
        error: errMsg
      })
    }
    ctx.emitText({
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      itemId: ctx.itemId,
      type: 'tool_done',
      toolCall: {
        id: toolCallId,
        name: toolName,
        argsSummary,
        status: 'error',
        error: errMsg
      }
    })
    return {
      ok: false,
      summary: errMsg,
      payload: { ok: false, error: errMsg }
    }
  }
}
