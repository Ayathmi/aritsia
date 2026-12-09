import fs from 'fs'
import path from 'path'
import type {
  AppSettings,
  AskQuestionState,
  AttachmentItem,
  ControlMode,
  ImageGenerationParams,
  ImageInspectResult,
  IterationGoal,
  OfficeDocInfo,
  OfficeRenderResult,
  PsdInspectResult,
  SubAgentMode,
  TextStreamEvent,
  TimelineItem,
  TraceEvent
} from '@shared/types'
import { getAllowedToolNames } from '@shared/agent-tools'
import { isOfficeDocFile } from '@shared/models'
import type { StorageManager } from './storage'
import type { UsageStore } from './usage-store'
import type { PythonRuntimeManager } from './python-runtime'
import type { McpClientManager } from './mcp-manager'
import { canAgentCommunicate, type SubAgentManager } from './subagent-manager'
import { waitForUserAsk } from './ask-registry'
import {
  adobePlaceImage,
  adobeScreenshot,
  illustratorDrawShapes,
  illustratorInspectDocument,
  photoshopInspectDocument,
  photoshopModifyLayers,
  runAdobeJsx
} from './adobe-bridge'
import { runImageGenerationWithRetry, runTextStreamWithRetry } from './openai-service'

/**
 * Strictly validates that a candidate file path resides within one of the allowed workspace/session roots.
 * Prevents any directory traversal outside the workspace sandbox on Windows, macOS, and Linux.
 */
export function isPathInsideAllowedRoots(targetPath: string, allowedRoots: string[]): boolean {
  if (!targetPath || allowedRoots.length === 0) return false
  const normalize = (p: string) =>
    process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase()
  const resolvedTarget = normalize(targetPath)
  for (const root of allowedRoots) {
    if (!root) continue
    const resolvedRoot = normalize(root)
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
  /** Active agent executing this tool (root sessionId or SubAgent id) */
  agentId?: string
  itemId: string
  controlMode: ControlMode
  textProviderId?: string
  textModel?: string
  imageProviderId?: string
  imageModel: string
  imageDefaults: {
    size: string
    quality: ImageGenerationParams['quality']
    background: ImageGenerationParams['background']
    n: number
  }
  settings: AppSettings
  history: TimelineItem[]
  primaryPsdPath?: string
  currentGoal: IterationGoal | null
  generatedDir: string
  signal: AbortSignal
  storage: StorageManager
  usageStore: UsageStore
  python: PythonRuntimeManager
  mcpManager?: McpClientManager
  subAgentManager?: SubAgentManager
  notifyUser?: (title: string, body: string) => void
  onTrace?: (ev: TraceEvent) => void
  emitText: (ev: TextStreamEvent) => void
  /** Counter of image generations executed in this user turn (guards Tier 3 to 1 round per review) */
  generatedCountThisTurn: number
}

export interface ToolExecutionOutput {
  ok: boolean
  summary: string
  payload: Record<string, unknown>
  previewImages?: string[]
  outputLog?: string
  exitCode?: number
}

function collectLatestReferenceAttachments(history: TimelineItem[]): AttachmentItem[] {
  // Search backwards for the most recent user message containing sendable image attachments
  for (let i = history.length - 1; i >= 0; i--) {
    const it = history[i]
    if (it.role === 'user' && it.attachments && it.attachments.length > 0) {
      const sendable = it.attachments.filter((att) => att.kind !== 'psd' && att.kind !== 'office')
      if (sendable.length > 0) return sendable
    }
  }
  return []
}

function findLatestSourcePsdPath(
  primaryPsdPath: string | undefined,
  attachments: AttachmentItem[],
  history: TimelineItem[]
): string | null {
  if (primaryPsdPath && primaryPsdPath.toLowerCase().endsWith('.psd') && fs.existsSync(primaryPsdPath)) {
    return primaryPsdPath
  }
  for (const att of attachments) {
    if (att.originPsdPath?.toLowerCase().endsWith('.psd') && fs.existsSync(att.originPsdPath)) {
      return att.originPsdPath
    }
    if (att.sourcePath?.toLowerCase().endsWith('.psd') && fs.existsSync(att.sourcePath)) {
      return att.sourcePath
    }
    if (att.path?.toLowerCase().endsWith('.psd') && fs.existsSync(att.path)) {
      return att.path
    }
  }
  for (let i = history.length - 1; i >= 0; i--) {
    const it = history[i]
    if (it.sourcePsdPath?.toLowerCase().endsWith('.psd') && fs.existsSync(it.sourcePsdPath)) {
      return it.sourcePsdPath
    }
    for (const att of it.attachments || []) {
      if (att.originPsdPath?.toLowerCase().endsWith('.psd') && fs.existsSync(att.originPsdPath)) {
        return att.originPsdPath
      }
      if (att.sourcePath?.toLowerCase().endsWith('.psd') && fs.existsSync(att.sourcePath)) {
        return att.sourcePath
      }
      if (att.path?.toLowerCase().endsWith('.psd') && fs.existsSync(att.path)) {
        return att.path
      }
    }
  }
  return null
}

function summarizeArgs(name: string, args: Record<string, unknown>): string {
  if (name === 'prepare_image_prompt' || name === 'generate_image') {
    const p = String(args.prompt || '').trim()
    return p.length > 90 ? `${p.slice(0, 90)}…` : p
  }
  if (name === 'set_iteration_goal') {
    return String(args.title || '')
  }
  if (
    name === 'inspect_art_file' ||
    name === 'inspect_office_doc' ||
    name === 'render_office_screenshots' ||
    name === 'edit_office_doc'
  ) {
    return path.basename(String(args.file_path || ''))
  }
  if (name === 'list_workspace_files') {
    return args.query ? `filter: ${String(args.query)}` : '*'
  }
  if (name === 'adobe_run_jsx' || name === 'adobe_screenshot') {
    return String(args.app || 'photoshop')
  }
  if (name === 'adobe_place_image') {
    return `${String(args.app || 'photoshop')} · ${path.basename(String(args.image_path || ''))}`
  }
  if (name === 'illustrator_draw_shapes') {
    const n = Array.isArray(args.shapes) ? args.shapes.length : 0
    return `${String(args.layer_name || 'Aritsia Shapes')} (${n})`
  }
  if (name === 'photoshop_modify_layers') {
    return `${String(args.action || '')}${args.layer_name ? ` · ${String(args.layer_name)}` : ''}`
  }
  if (name === 'ask_user') {
    const q = String(args.question || '').trim()
    return q.length > 80 ? `${q.slice(0, 80)}…` : q
  }
  if (name === 'spawn_subagent') {
    return `${String(args.title || 'SubAgent')} (${String(args.mode || 'instant')})`
  }
  if (name === 'message_subagent' || name === 'stop_subagent') {
    return String(args.target_agent_id || '')
  }
  return ''
}

function buildRawCommandDisplay(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'adobe_run_jsx' && typeof args.script === 'string') {
    return `adobe_run_jsx(app=${String(args.app || 'photoshop')})\n---\n${args.script}`
  }
  try {
    return `${toolName}(${JSON.stringify(args, null, 2)})`
  } catch {
    return `${toolName}(...)`
  }
}

export async function executeSafeAgentTool(
  toolCallId: string,
  toolName: string,
  rawArgs: string,
  ctx: AgentToolContext
): Promise<ToolExecutionOutput> {
  const activeAgentId = ctx.agentId || ctx.sessionId
  const allowed = getAllowedToolNames(ctx.controlMode, {
    enableAdobeTools: ctx.settings.enableAdobeTools ?? true,
    allowSubAgents: Boolean(ctx.subAgentManager)
  })
  const isExternalMcp =
    ctx.controlMode !== 'read_only' && Boolean(ctx.mcpManager?.hasTool(toolName))

  if (!allowed.includes(toolName) && !isExternalMcp) {
    const errMsg = `Permission denied: tool "${toolName}" is not permitted in control mode "${ctx.controlMode}".`
    return { ok: false, summary: errMsg, payload: { ok: false, error: errMsg }, exitCode: 1 }
  }

  let args: Record<string, unknown> = {}
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {}
  } catch {
    return {
      ok: false,
      summary: 'Invalid tool arguments JSON',
      payload: { ok: false, error: 'Invalid JSON arguments' },
      exitCode: 1
    }
  }

  const argsSummary = summarizeArgs(toolName, args)
  const rawCommand = buildRawCommandDisplay(toolName, args)
  const startedAt = Date.now()

  ctx.emitText({
    requestId: ctx.requestId,
    sessionId: ctx.sessionId,
    agentId: activeAgentId,
    itemId: ctx.itemId,
    type: 'tool_start',
    toolCall: {
      id: toolCallId,
      name: toolName,
      argsSummary,
      rawCommand,
      status: 'running',
      startedAt
    }
  })

  try {
    const ws = ctx.storage.getWorkspace(ctx.workspaceId)
    const allowedRoots: string[] = [
      ...(ws?.folders || []),
      ctx.generatedDir,
      ctx.storage.getStorageRoot(),
      ctx.storage.getPsdLayerCacheDir(ctx.sessionId)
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
      } else if (isOfficeDocFile(candidatePath)) {
        const doc = await ctx.python.call<OfficeDocInfo>('inspect_office_doc', {
          file_path: candidatePath,
          thumb_dir: ctx.storage.getCacheDir(),
          render_preview: true
        })
        output = {
          ok: true,
          summary: `${doc.format.toUpperCase()} (${doc.pageCount} ${doc.category === 'excel' ? 'sheets' : doc.category === 'powerpoint' ? 'slides' : 'pages'})`,
          previewImages: doc.previewPath ? [doc.previewPath] : undefined,
          payload: {
            ok: true,
            ...doc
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
    } else if (toolName === 'inspect_office_doc') {
      const requested = String(args.file_path || '').trim()
      if (!requested) throw new Error('file_path is required')
      const candidatePath = path.isAbsolute(requested)
        ? requested
        : path.resolve(ws?.primaryFolder || '', requested)
      if (!isPathInsideAllowedRoots(candidatePath, allowedRoots)) {
        throw new Error('Access denied: file is outside the active workspace sandbox.')
      }
      if (!fs.existsSync(candidatePath)) {
        throw new Error(`File not found: ${candidatePath}`)
      }
      const doc = await ctx.python.call<OfficeDocInfo>('inspect_office_doc', {
        file_path: candidatePath,
        thumb_dir: ctx.storage.getCacheDir(),
        render_preview: true
      })
      output = {
        ok: true,
        summary: `${doc.format.toUpperCase()} · ${doc.pageCount} ${doc.category === 'excel' ? 'sheets' : doc.category === 'powerpoint' ? 'slides' : 'pages'}`,
        previewImages: doc.previewPath ? [doc.previewPath] : undefined,
        payload: { ok: true, ...doc }
      }
    } else if (toolName === 'render_office_screenshots') {
      const requested = String(args.file_path || '').trim()
      if (!requested) throw new Error('file_path is required')
      const candidatePath = path.isAbsolute(requested)
        ? requested
        : path.resolve(ws?.primaryFolder || '', requested)
      if (!isPathInsideAllowedRoots(candidatePath, allowedRoots)) {
        throw new Error('Access denied: file is outside the active workspace sandbox.')
      }
      if (!fs.existsSync(candidatePath)) {
        throw new Error(`File not found: ${candidatePath}`)
      }
      const outDir = path.join(ctx.storage.getCacheDir(), 'office_renders', ctx.sessionId || 'draft')
      const rendered = await ctx.python.call<OfficeRenderResult>('render_office_screenshots', {
        file_path: candidatePath,
        output_dir: outDir,
        max_pages: typeof args.max_pages === 'number' ? args.max_pages : 15,
        include_long_screenshot: args.include_long_screenshot !== false
      })
      const previews = rendered.pages.slice(0, 4).map((p) => p.path)
      if (rendered.longScreenshotPath && previews.length === 0) {
        previews.push(rendered.longScreenshotPath)
      }
      output = {
        ok: true,
        summary: `Rendered ${rendered.pages.length} page(s)${rendered.longScreenshotPath ? ' + long screenshot' : ''}`,
        previewImages: previews.length > 0 ? previews : undefined,
        payload: { ok: true, ...rendered }
      }
    } else if (toolName === 'edit_office_doc') {
      const requested = String(args.file_path || '').trim()
      if (!requested) throw new Error('file_path is required')
      const candidatePath = path.isAbsolute(requested)
        ? requested
        : path.resolve(ws?.primaryFolder || '', requested)
      if (!isPathInsideAllowedRoots(candidatePath, allowedRoots)) {
        throw new Error('Access denied: source file is outside the active workspace sandbox.')
      }
      if (!fs.existsSync(candidatePath)) {
        throw new Error(`File not found: ${candidatePath}`)
      }
      let outPath: string | null = null
      if (typeof args.output_path === 'string' && args.output_path.trim()) {
        const resolvedOut = path.isAbsolute(args.output_path.trim())
          ? args.output_path.trim()
          : path.resolve(ws?.primaryFolder || '', args.output_path.trim())
        if (!isPathInsideAllowedRoots(resolvedOut, allowedRoots)) {
          throw new Error('Access denied: output_path is outside the active workspace sandbox.')
        }
        outPath = resolvedOut
      }
      const edits: Record<string, unknown> = {}
      if (Array.isArray(args.paragraphs)) edits.paragraphs = args.paragraphs
      if (Array.isArray(args.tables)) edits.tables = args.tables
      if (Array.isArray(args.sheets)) edits.sheets = args.sheets
      if (Array.isArray(args.slides)) edits.slides = args.slides
      const saved = await ctx.python.call<{
        outputPath: string
        upgradedFromLegacy: boolean
        info: OfficeDocInfo
      }>('edit_office_doc', {
        file_path: candidatePath,
        edits,
        output_path: outPath,
        thumb_dir: ctx.storage.getCacheDir()
      })
      output = {
        ok: true,
        summary: `Saved ${path.basename(saved.outputPath)}`,
        previewImages: saved.info?.previewPath ? [saved.info.previewPath] : undefined,
        payload: { ok: true, ...saved }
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
          providerId: ctx.imageProviderId,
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
                imagePath: imgEv.imagePath,
                partialIndex: imgEv.partialIndex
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

        // Item #12: In Auto-Generate mode, automatically merge into a new non-destructive PSD copy when a source PSD is linked
        let autoMergedPsdPath: string | undefined
        if (
          ctx.controlMode === 'auto_generate' &&
          (ctx.settings.autoMergePsdInAutoMode ?? true) &&
          images.length > 0
        ) {
          const sourcePsd = findLatestSourcePsdPath(
            ctx.primaryPsdPath,
            sourceAttachments,
            ctx.history
          )
          if (sourcePsd) {
            try {
              const psdDir = path.dirname(sourcePsd)
              const stem = path.basename(sourcePsd, path.extname(sourcePsd))
              const d = new Date()
              const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
              const targetPsdPath = path.join(psdDir, `${stem}_aritsia_${stamp}.psd`)
              const mergeRes = await ctx.python.call<{ outputPath?: string }>('merge_image_into_psd', {
                source_psd_path: sourcePsd,
                image_path: images[0].path,
                target_psd_path: targetPsdPath,
                mode: 'save_as',
                layer_name: 'Aritsia Auto',
                placement: 'fit_canvas',
                opacity: 255
              })
              autoMergedPsdPath = mergeRes?.outputPath || targetPsdPath
            } catch {
              // Non-fatal: still deliver generated images even if PSD merge encounters an issue
            }
          }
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
            iterationRound,
            autoMergedPsdPath
          }
        })

        output = {
          ok: true,
          summary: `${images.length} image(s) · ${genParams.model}${iterationRound ? ` · R${iterationRound}` : ''}${autoMergedPsdPath ? ` · PSD: ${path.basename(autoMergedPsdPath)}` : ''}`,
          previewImages: images.map((im) => im.path).filter(Boolean),
          payload: {
            ok: true,
            model: genParams.model,
            imageCount: images.length,
            iterationRound,
            autoMergedPsdPath,
            images: images.map((im) => ({
              fileName: path.basename(im.path),
              path: im.path,
              width: im.width,
              height: im.height,
              revisedPrompt: im.revisedPrompt
            })),
            instruction:
              ctx.controlMode === 'accelerate'
                ? `Round ${iterationRound} image has been delivered to the user for review. Summarize this round briefly and wait for user review feedback or "End Iteration".`
                : autoMergedPsdPath
                  ? `The generated image has been displayed and automatically merged into a new PSD copy: ${autoMergedPsdPath}. Summarize briefly.`
                  : 'The generated image has been displayed to the user in the timeline. Summarize briefly.'
          }
        }
      }
    } else if (toolName === 'adobe_run_jsx') {
      const appTarget = args.app === 'illustrator' ? 'illustrator' : 'photoshop'
      const script = String(args.script || '').trim()
      if (!script) throw new Error('script is required')
      const res = await runAdobeJsx(appTarget, script)
      output = {
        ok: res.ok,
        summary: res.ok ? `JSX ok (${appTarget})` : res.error || 'JSX failed',
        exitCode: res.ok ? 0 : 1,
        payload: { ok: res.ok, app: appTarget, data: res.data, error: res.error }
      }
    } else if (toolName === 'adobe_screenshot') {
      const appTarget = args.app === 'illustrator' ? 'illustrator' : 'photoshop'
      const maxDim =
        typeof args.max_dimension === 'number' && Number.isFinite(args.max_dimension)
          ? Math.round(args.max_dimension)
          : 1280
      const res = await adobeScreenshot(appTarget, ctx.generatedDir, maxDim)
      output = {
        ok: res.ok,
        summary: res.ok
          ? `${appTarget} snapshot ${res.width || '?'}×${res.height || '?'}`
          : res.error || 'Screenshot failed',
        previewImages: res.ok && res.imagePath ? [res.imagePath] : undefined,
        exitCode: res.ok ? 0 : 1,
        payload: {
          ok: res.ok,
          app: appTarget,
          imagePath: res.imagePath,
          width: res.width,
          height: res.height,
          error: res.error
        }
      }
    } else if (toolName === 'illustrator_inspect_document') {
      const maxItems =
        typeof args.max_items_per_layer === 'number' ? Math.round(args.max_items_per_layer) : 50
      const res = await illustratorInspectDocument(maxItems)
      output = {
        ok: res.ok,
        summary: res.ok ? 'Inspected Illustrator document' : res.error || 'Inspect failed',
        exitCode: res.ok ? 0 : 1,
        payload: { ok: res.ok, document: res.data, error: res.error }
      }
    } else if (toolName === 'illustrator_draw_shapes') {
      const layerName = typeof args.layer_name === 'string' ? args.layer_name : undefined
      const shapes = Array.isArray(args.shapes)
        ? (args.shapes as Array<Record<string, unknown>>)
        : []
      const res = await illustratorDrawShapes(layerName, shapes)
      output = {
        ok: res.ok,
        summary: res.ok ? `Drew ${shapes.length} shape(s) in Illustrator` : res.error || 'Draw failed',
        exitCode: res.ok ? 0 : 1,
        payload: { ok: res.ok, data: res.data, error: res.error }
      }
    } else if (toolName === 'photoshop_inspect_document') {
      const maxDepth = typeof args.max_depth === 'number' ? Math.round(args.max_depth) : 6
      const res = await photoshopInspectDocument(maxDepth)
      output = {
        ok: res.ok,
        summary: res.ok ? 'Inspected Photoshop document' : res.error || 'Inspect failed',
        exitCode: res.ok ? 0 : 1,
        payload: { ok: res.ok, document: res.data, error: res.error }
      }
    } else if (toolName === 'photoshop_modify_layers') {
      const res = await photoshopModifyLayers(args)
      output = {
        ok: res.ok,
        summary: res.ok ? `Photoshop: ${String(args.action || 'modified')}` : res.error || 'Modify failed',
        exitCode: res.ok ? 0 : 1,
        payload: { ok: res.ok, data: res.data, error: res.error }
      }
    } else if (toolName === 'adobe_place_image') {
      const appTarget = args.app === 'illustrator' ? 'illustrator' : 'photoshop'
      const requestedPath = String(args.image_path || '').trim()
      if (!requestedPath) throw new Error('image_path is required')
      const candidatePath = path.isAbsolute(requestedPath)
        ? requestedPath
        : path.resolve(ws?.primaryFolder || '', requestedPath)
      if (!isPathInsideAllowedRoots(candidatePath, allowedRoots)) {
        throw new Error('Access denied: image_path is outside allowed workspace/generated roots.')
      }
      const res = await adobePlaceImage(
        appTarget,
        candidatePath,
        typeof args.layer_name === 'string' ? args.layer_name : undefined,
        args.fit_canvas !== false
      )
      output = {
        ok: res.ok,
        summary: res.ok
          ? `Placed ${path.basename(candidatePath)} in ${appTarget}`
          : res.error || 'Place failed',
        previewImages: [candidatePath],
        exitCode: res.ok ? 0 : 1,
        payload: { ok: res.ok, data: res.data, error: res.error }
      }
    } else if (toolName === 'ask_user') {
      // Item #17: Suspend turn and ask user with N model options + 1 custom free-text option + Skip button
      const question = String(args.question || '').trim()
      const options = Array.isArray(args.options)
        ? args.options.map((o) => String(o).trim()).filter(Boolean)
        : []
      if (!question) throw new Error('question is required')

      const askId = `ask_${ctx.sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      const askState: AskQuestionState = {
        askId,
        question,
        options,
        status: 'pending',
        createdAt: Date.now()
      }

      ctx.emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        agentId: activeAgentId,
        itemId: ctx.itemId,
        type: 'ask_prompt',
        ask: askState
      })

      ctx.onTrace?.({
        id: `tr_askp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'point',
        agentId: activeAgentId,
        pointType: 'ask_prompt',
        timestamp: Date.now(),
        label: `Ask: ${question.slice(0, 48)}`,
        detail: options.join(' | ')
      })

      ctx.notifyUser?.(
        ctx.settings.locale === 'zh_CN' ? 'Aritsia 需要你的确认' : 'Aritsia has a question',
        question.slice(0, 120)
      )

      const userReply = await waitForUserAsk(askState, ctx.signal)
      const resolvedAsk: AskQuestionState = {
        ...askState,
        status: userReply.skipped ? 'skipped' : 'answered',
        answer: userReply.answer,
        answeredAt: Date.now()
      }

      ctx.emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        agentId: activeAgentId,
        itemId: ctx.itemId,
        type: 'ask_resolved',
        ask: resolvedAsk
      })

      ctx.onTrace?.({
        id: `tr_askr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'point',
        agentId: activeAgentId,
        pointType: 'ask_reply',
        timestamp: Date.now(),
        label: userReply.skipped ? 'User skipped question' : `Answer: ${userReply.answer.slice(0, 48)}`,
        detail: userReply.answer
      })

      output = {
        ok: true,
        summary: userReply.skipped ? 'Skipped by user' : `Answered: ${userReply.answer.slice(0, 60)}`,
        exitCode: 0,
        payload: {
          ok: true,
          skipped: userReply.skipped,
          answer: userReply.skipped ? '' : userReply.answer
        }
      }
    } else if (toolName === 'spawn_subagent') {
      if (!ctx.subAgentManager) {
        throw new Error('SubAgent runtime is not available in this context.')
      }
      const title = String(args.title || 'SubAgent').trim()
      const role = String(args.role || 'Specialist').trim()
      const mode: SubAgentMode = args.mode === 'continuable' ? 'continuable' : 'instant'
      const prompt = String(args.prompt || '').trim()
      if (!prompt) throw new Error('prompt is required for spawn_subagent')

      const childModel =
        (typeof args.model === 'string' && args.model.trim()) ||
        ctx.textModel ||
        ctx.settings.defaultTextModel

      const sub = ctx.subAgentManager.createSubAgentRecord({
        rootSessionId: ctx.sessionId,
        parentId: activeAgentId,
        title,
        role,
        mode,
        model: childModel,
        providerId: ctx.textProviderId
      })

      const childCtrl = new AbortController()
      const onParentAbort = () => childCtrl.abort()
      ctx.signal.addEventListener('abort', onParentAbort, { once: true })
      ctx.subAgentManager.registerController(sub.id, childCtrl)

      const now = Date.now()
      const userMsg: TimelineItem = {
        id: `msg_sub_u_${now}`,
        role: 'user',
        mode: 'text',
        createdAt: now,
        content: prompt
      }
      const assistantItemId = `msg_sub_a_${now + 1}`
      const assistantPlaceholder: TimelineItem = {
        id: assistantItemId,
        role: 'assistant',
        mode: 'text',
        createdAt: now + 1,
        model: childModel,
        content: '',
        blocks: [],
        isStreaming: true
      }

      ctx.subAgentManager.updateSubAgent(ctx.sessionId, sub.id, (prev) => ({
        ...prev,
        status: 'running',
        items: [userMsg, assistantPlaceholder]
      }))

      const childToolCtx: AgentToolContext = {
        ...ctx,
        requestId: `${ctx.requestId}_sub_${sub.id}`,
        agentId: sub.id,
        itemId: assistantItemId,
        textModel: childModel,
        history: [userMsg],
        signal: childCtrl.signal,
        generatedCountThisTurn: 0
      }

      try {
        const subOutcome = await runTextStreamWithRetry({
          requestId: childToolCtx.requestId,
          sessionId: ctx.sessionId,
          agentId: sub.id,
          itemId: assistantItemId,
          settings: ctx.settings,
          providerId: ctx.textProviderId,
          model: childModel,
          controlMode: ctx.controlMode,
          allowSubAgents: true,
          systemPromptOverride: `You are SubAgent "${title}" (Role: ${role}, Mode: ${mode}) spawned by parent agent "${activeAgentId}". Complete the delegated art/analysis task thoroughly and report concise, actionable findings back to your parent.`,
          mcpTools: ctx.mcpManager?.getAllDiscoveredTools(),
          history: [userMsg],
          generatedDir: ctx.generatedDir,
          signal: childCtrl.signal,
          emit: ctx.emitText,
          onTrace: ctx.onTrace,
          executeTool: (cid, nm, raw) => executeSafeAgentTool(cid, nm, raw, childToolCtx)
        })

        ctx.subAgentManager.updateSubAgent(ctx.sessionId, sub.id, (prev) => ({
          ...prev,
          status: prev.status === 'stopped' ? 'stopped' : 'completed',
          contextUsedTokens: subOutcome.usage.totalTokens || prev.contextUsedTokens,
          items: prev.items.map((it) =>
            it.id === assistantItemId
              ? {
                  ...it,
                  isStreaming: false,
                  isReasoningActive: false,
                  content: subOutcome.text || it.content,
                  reasoning: subOutcome.reasoning || it.reasoning,
                  usage: subOutcome.usage
                }
              : it
          )
        }))

        ctx.emitText({
          requestId: childToolCtx.requestId,
          sessionId: ctx.sessionId,
          agentId: sub.id,
          itemId: assistantItemId,
          type: 'done',
          usage: subOutcome.usage
        })

        ctx.subAgentManager.appendTraceEvent(ctx.sessionId, {
          id: `tr_ret_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'edge',
          fromAgentId: sub.id,
          toAgentId: activeAgentId,
          edgeType: 'result_return',
          timestamp: Date.now(),
          label: `${title} → returned`,
          detail: subOutcome.text.slice(0, 300)
        })

        output = {
          ok: true,
          summary: `${title} (${mode}) completed`,
          outputLog: subOutcome.text,
          exitCode: 0,
          payload: {
            ok: true,
            subAgentId: sub.id,
            title,
            mode,
            status: 'completed',
            response: subOutcome.text
          }
        }
      } catch (subErr) {
        const subMsg = subErr instanceof Error ? subErr.message : String(subErr)
        const wasStopped = childCtrl.signal.aborted
        ctx.subAgentManager.updateSubAgent(ctx.sessionId, sub.id, (prev) => ({
          ...prev,
          status: wasStopped ? 'stopped' : 'error',
          items: prev.items.map((it) =>
            it.id === assistantItemId
              ? { ...it, isStreaming: false, isReasoningActive: false, error: wasStopped ? undefined : subMsg }
              : it
          )
        }))
        output = {
          ok: false,
          summary: wasStopped ? `${title} stopped` : `${title} failed: ${subMsg}`,
          exitCode: 1,
          payload: { ok: false, subAgentId: sub.id, stopped: wasStopped, error: subMsg }
        }
      } finally {
        ctx.signal.removeEventListener('abort', onParentAbort)
        ctx.subAgentManager.clearController(sub.id, childCtrl)
      }
    } else if (toolName === 'message_subagent') {
      if (!ctx.subAgentManager) {
        throw new Error('SubAgent runtime is not available.')
      }
      const targetId = String(args.target_agent_id || '').trim()
      const message = String(args.message || '').trim()
      if (!targetId || !message) throw new Error('target_agent_id and message are required')

      const rootSess = ctx.storage.getSession(ctx.sessionId)
      const subs = rootSess?.subAgents || []
      const perm = canAgentCommunicate(activeAgentId, targetId, ctx.sessionId, subs)
      if (!perm.allowed) {
        throw new Error(perm.reason || 'SubAgent communication denied by hierarchy policy.')
      }

      if (perm.relation === 'parent') {
        // Direct child reporting message to direct parent
        ctx.subAgentManager.appendTraceEvent(ctx.sessionId, {
          id: `tr_msg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'edge',
          fromAgentId: activeAgentId,
          toAgentId: targetId,
          edgeType: 'message',
          timestamp: Date.now(),
          label: `Message → parent`,
          detail: message.slice(0, 300)
        })
        output = {
          ok: true,
          summary: `Delivered message to parent ${targetId}`,
          exitCode: 0,
          payload: { ok: true, deliveredTo: targetId, relation: 'parent' }
        }
      } else {
        // Direct parent messaging a direct child SubAgent
        const targetSub = subs.find((s) => s.id === targetId)!
        if (targetSub.mode === 'instant' && targetSub.activationCount >= 1) {
          throw new Error(
            `SubAgent "${targetSub.title}" has mode "instant" and cannot be re-activated after its single run.`
          )
        }

        ctx.subAgentManager.appendTraceEvent(ctx.sessionId, {
          id: `tr_msg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'edge',
          fromAgentId: activeAgentId,
          toAgentId: targetId,
          edgeType: 'message',
          timestamp: Date.now(),
          label: `Message → ${targetSub.title}`,
          detail: message.slice(0, 300)
        })

        const childCtrl = new AbortController()
        const onParentAbort = () => childCtrl.abort()
        ctx.signal.addEventListener('abort', onParentAbort, { once: true })
        ctx.subAgentManager.registerController(targetId, childCtrl)

        const now = Date.now()
        const userMsg: TimelineItem = {
          id: `msg_sub_u_${now}`,
          role: 'user',
          mode: 'text',
          createdAt: now,
          content: message
        }
        const assistantItemId = `msg_sub_a_${now + 1}`
        const assistantPlaceholder: TimelineItem = {
          id: assistantItemId,
          role: 'assistant',
          mode: 'text',
          createdAt: now + 1,
          model: targetSub.selectedTextModel,
          content: '',
          blocks: [],
          isStreaming: true
        }
        const nextHistory = [...targetSub.items, userMsg]
        ctx.subAgentManager.updateSubAgent(ctx.sessionId, targetId, (prev) => ({
          ...prev,
          status: 'running',
          activationCount: prev.activationCount + 1,
          items: [...prev.items, userMsg, assistantPlaceholder]
        }))

        const childToolCtx: AgentToolContext = {
          ...ctx,
          requestId: `${ctx.requestId}_msgsub_${targetId}_${now}`,
          agentId: targetId,
          itemId: assistantItemId,
          textModel: targetSub.selectedTextModel,
          history: nextHistory,
          signal: childCtrl.signal,
          generatedCountThisTurn: 0
        }

        try {
          const subOutcome = await runTextStreamWithRetry({
            requestId: childToolCtx.requestId,
            sessionId: ctx.sessionId,
            agentId: targetId,
            itemId: assistantItemId,
            settings: ctx.settings,
            providerId: targetSub.selectedTextProviderId || ctx.textProviderId,
            model: targetSub.selectedTextModel,
            controlMode: ctx.controlMode,
            allowSubAgents: true,
            systemPromptOverride: `You are continuable SubAgent "${targetSub.title}" (Role: ${targetSub.role}) under parent "${activeAgentId}". Respond to your parent's follow-up message concisely.`,
            mcpTools: ctx.mcpManager?.getAllDiscoveredTools(),
            history: nextHistory,
            generatedDir: ctx.generatedDir,
            signal: childCtrl.signal,
            emit: ctx.emitText,
            onTrace: ctx.onTrace,
            executeTool: (cid, nm, raw) => executeSafeAgentTool(cid, nm, raw, childToolCtx)
          })

          ctx.subAgentManager.updateSubAgent(ctx.sessionId, targetId, (prev) => ({
            ...prev,
            status: prev.status === 'stopped' ? 'stopped' : 'completed',
            contextUsedTokens: subOutcome.usage.totalTokens || prev.contextUsedTokens,
            items: prev.items.map((it) =>
              it.id === assistantItemId
                ? {
                    ...it,
                    isStreaming: false,
                    isReasoningActive: false,
                    content: subOutcome.text || it.content,
                    reasoning: subOutcome.reasoning || it.reasoning,
                    usage: subOutcome.usage
                  }
                : it
            )
          }))

          ctx.subAgentManager.appendTraceEvent(ctx.sessionId, {
            id: `tr_ret_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            kind: 'edge',
            fromAgentId: targetId,
            toAgentId: activeAgentId,
            edgeType: 'result_return',
            timestamp: Date.now(),
            label: `${targetSub.title} → reply`,
            detail: subOutcome.text.slice(0, 300)
          })

          output = {
            ok: true,
            summary: `${targetSub.title} replied`,
            outputLog: subOutcome.text,
            exitCode: 0,
            payload: { ok: true, subAgentId: targetId, response: subOutcome.text }
          }
        } finally {
          ctx.signal.removeEventListener('abort', onParentAbort)
          ctx.subAgentManager.clearController(targetId, childCtrl)
        }
      }
    } else if (toolName === 'stop_subagent') {
      if (!ctx.subAgentManager) {
        throw new Error('SubAgent runtime is not available.')
      }
      const targetId = String(args.target_agent_id || '').trim()
      const reason = typeof args.reason === 'string' ? args.reason.trim() : undefined
      const rootSess = ctx.storage.getSession(ctx.sessionId)
      const subs = rootSess?.subAgents || []
      const perm = canAgentCommunicate(activeAgentId, targetId, ctx.sessionId, subs)
      if (!perm.allowed || perm.relation !== 'child') {
        throw new Error('Only a direct parent agent can stop its direct child SubAgent.')
      }
      const stopRes = ctx.subAgentManager.stopSubAgent(ctx.sessionId, targetId, activeAgentId, reason)
      output = {
        ok: stopRes.ok,
        summary: stopRes.ok ? `Stopped ${targetId}` : stopRes.error || 'Stop failed',
        exitCode: stopRes.ok ? 0 : 1,
        payload: { ok: stopRes.ok, error: stopRes.error }
      }
    } else if (isExternalMcp && ctx.mcpManager) {
      output = await ctx.mcpManager.callTool(toolName, args)
    } else {
      throw new Error(`Unknown tool: ${toolName}`)
    }

    const endedAt = Date.now()
    const exitCode = output.exitCode ?? (output.ok ? 0 : 1)
    const finalResult = output.ok
      ? `运行成功 (退出码 ${exitCode})`
      : `运行失败 (退出码 ${exitCode})${output.summary ? `: ${output.summary}` : ''}`
    const outputLog =
      output.outputLog ??
      (() => {
        try {
          return JSON.stringify(output.payload, null, 2).slice(0, 12_000)
        } catch {
          return output.summary
        }
      })()

    ctx.onTrace?.({
      id: `tr_tl_${endedAt}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'span',
      agentId: activeAgentId,
      phase: 'tool',
      startAt: startedAt,
      endAt: Math.max(startedAt + 40, endedAt),
      label: toolName,
      detail: outputLog || finalResult,
      rawCommand,
      outputLog,
      exitCode,
      finalResult,
      previewImages: output.previewImages
    })

    ctx.onTrace?.({
      id: `tr_ctx_${endedAt}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'point',
      agentId: activeAgentId,
      pointType: 'context_inject',
      timestamp: endedAt,
      label: `Tool result → ${toolName}`,
      detail: output.summary
    })

    ctx.emitText({
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      agentId: activeAgentId,
      itemId: ctx.itemId,
      type: 'tool_done',
      toolCall: {
        id: toolCallId,
        name: toolName,
        argsSummary,
        rawCommand,
        outputLog,
        exitCode,
        finalResult,
        previewImages: output.previewImages,
        startedAt,
        endedAt,
        status: output.ok ? 'completed' : 'error',
        resultSummary: output.summary,
        error: output.ok ? undefined : output.summary
      }
    })
    return output
  } catch (err) {
    const endedAt = Date.now()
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

    ctx.onTrace?.({
      id: `tr_tlerr_${endedAt}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'span',
      agentId: activeAgentId,
      phase: 'tool',
      startAt: startedAt,
      endAt: Math.max(startedAt + 40, endedAt),
      label: `${toolName} (error)`,
      detail: errMsg,
      rawCommand,
      outputLog: errMsg,
      exitCode: 1,
      finalResult: `运行失败 (退出码 1): ${errMsg}`
    })

    ctx.emitText({
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      agentId: activeAgentId,
      itemId: ctx.itemId,
      type: 'tool_done',
      toolCall: {
        id: toolCallId,
        name: toolName,
        argsSummary,
        rawCommand,
        outputLog: errMsg,
        exitCode: 1,
        finalResult: `运行失败 (退出码 1): ${errMsg}`,
        startedAt,
        endedAt,
        status: 'error',
        error: errMsg
      }
    })
    return {
      ok: false,
      summary: errMsg,
      exitCode: 1,
      payload: { ok: false, error: errMsg }
    }
  }
}
