import { confirmOperation } from '../core/review-gate'
import { adobeReviewState } from './adobe-review'
import { finalImageCount, toolImages } from '../core/image-delivery'
import { commandScope } from './command-scope'
import { incompleteImageResult } from '../core/generated-image-tools'
import { adobeHost, hostNames, inspectHostScript, installedPanels, pluginScript } from './adobe-extensions'
import crypto from 'crypto'
import { requestRelay } from '@shared/model-vendors'
import fs from 'fs'
import path from 'path'
import type {
  AppSettings,
  AskQuestionState,
  AttachmentItem,
  ControlMode,
  GeneratedImageItem,
  ImageGenerationDefaults,
  ImageGenerationParams,
  ImageInspectResult,
  IterationGoal,
  PsdInspectResult,
  SubAgentMode,
  TextStreamEvent,
  TimelineItem,
  TraceEvent
} from '@shared/types'
import { getAllowedToolNames, isOfficeAgentTool, isOfficeWriteTool, parseToolArguments } from '@shared/agent-tools'
import { attenuateSubAgentMode, evaluateToolAuthorization } from '@shared/capability-policy'
import { isOfficeDocFile } from '@shared/models'
import { redactSensitiveText, wrapUntrustedContent } from '@shared/security'
import { executeOfficeAgentTool, isOfficeContentReadTool } from '../core/office-tools'
import { describeGeneratedImage, executeGeneratedImageTool, resolveImageEditReferences, type GeneratedImageContext } from '../core/generated-image-tools'
import type { renderPdfOfficeScreenshots } from './pdf-screenshots'
import type { StorageManager } from './storage'
import type { UsageStore } from './usage-store'
import type { PythonRuntimeManager } from './python-runtime'
import type { McpClientManager } from './mcp-manager'
import type { AuditLogManager } from './audit-log'
import { ToolAudit, rejectedToolAudit } from '../core/tool-audit'
import type { SubAgentManager } from './subagent-manager'
import { taskFor, imageRequestId, shareTask, hasLateDecision, awaitQuestion } from '../core/task-run'
import { agentLayerMode, canAgentCommunicate } from '../core/pure-engine'
import {
  adobePlaceImage,
  adobeScreenshot,
  backupActiveAdobeDocument,
  detectAdobeVersion,
  illustratorDrawShapes,
  illustratorInspectDocument,
  photoshopInspectDocument,
  photoshopModifyLayers,
  runAdobeJsx
} from './adobe-bridge'
import { runImageGenerationWithRetry, runTextStreamWithRetry } from './openai-service'
import { compactTextHistory } from './ipc/auto-compaction'
import { insertCompactionCheckpoint } from '@shared/timelineQueue'
import { taskLimits } from '@shared/task-limits'

/**
 * Strictly validates that a candidate file path resides within one of the allowed workspace/session roots.
 * Prevents any directory traversal outside the workspace sandbox on Windows, macOS, and Linux.
 */
/**
 * S06: Resolve canonical real path even when the leaf file does not exist yet
 * by walking up to the nearest existing ancestor and calling `fs.realpathSync`.
 */
function resolveCanonicalRealPath(p: string): string {
  const abs = path.resolve(p)
  try {
    return fs.realpathSync(abs)
  } catch {
    const suffixParts: string[] = []
    let curr = abs
    for (let i = 0; i < 64; i++) {
      const parent = path.dirname(curr)
      if (parent === curr) break
      suffixParts.unshift(path.basename(curr))
      curr = parent
      try {
        const realParent = fs.realpathSync(curr)
        return path.join(realParent, ...suffixParts)
      } catch {
        // continue walking up
      }
    }
    return abs
  }
}

/**
 * S06: Rejects forbidden raw path forms (null bytes, UNC shares, Windows device namespaces,
 * unexpanded home tilde traversal) before canonicalization.
 */
export function isUnsafeRawPath(rawPath: string): boolean {
  const s = String(rawPath || '').trim()
  if (!s) return true
  if (s.includes('\0')) return true
  // Reject UNC paths (\\server\share or //server/share) and Windows device paths (\\?\ or \\.\)
  if (/^(?:\\\\|\/\/)/.test(s)) return true
  // Reject unexpanded tilde references
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return true
  return false
}

/**
 * S06: Strictly validates that a candidate file path resides within one of the allowed workspace/session roots.
 * Defends against `../` traversal, prefix spoofing, UNC/device paths, null bytes,
 * and symbolic-link / Windows reparse-point escapes via `realpathSync` + `lstatSync`.
 */
export function isPathInsideAllowedRoots(
  targetPath: string,
  allowedRoots: string[],
  options?: { rejectSymlinks?: boolean }
): boolean {
  if (!targetPath || allowedRoots.length === 0) return false
  if (isUnsafeRawPath(targetPath)) return false

  const rejectSymlinks = options?.rejectSymlinks !== false
  const normalize = (p: string) =>
    process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase()

  const lexicalTarget = normalize(targetPath)

  // Check if target itself is a symbolic link when it exists
  if (rejectSymlinks) {
    try {
      const lst = fs.lstatSync(path.resolve(targetPath))
      if (lst.isSymbolicLink()) return false
    } catch {
      // path may not exist yet — realpath ancestor check below still applies
    }
  }

  const realTarget = normalize(resolveCanonicalRealPath(targetPath))

  for (const root of allowedRoots) {
    if (!root) continue
    const lexicalRoot = normalize(root)
    const realRoot = normalize(resolveCanonicalRealPath(root))

    const matchPair = (cand: string, base: string) => {
      if (cand === base) return true
      const withSep = base.endsWith(path.sep) ? base : base + path.sep
      return cand.startsWith(withSep)
    }

    // Both lexical path and symlink-resolved canonical path MUST reside within the allowed root
    if (matchPair(lexicalTarget, lexicalRoot) && matchPair(realTarget, realRoot)) {
      return true
    }
  }
  return false
}

/**
 * S06: Checks whether a tool may access `targetPath` under the active `controlMode`.
 * - Modes 0..3: strictly bounded inside `allowedRoots` (workspace + session cache).
 * - Mode 4 ('unrestricted'): permits external local paths under standard user OS permissions,
 *   still rejecting null bytes / UNC / device namespaces, and honoring optional
 *   `unrestrictedAllowedDirs` whitelist when configured by the user.
 */
export function isToolPathAllowed(
  targetPath: string,
  allowedRoots: string[],
  controlMode: ControlMode,
  unrestrictedAllowedDirs?: string[]
): boolean {
  if (isUnsafeRawPath(targetPath)) return false
  if (controlMode === 'unrestricted') {
    const extraDirs = (unrestrictedAllowedDirs || []).filter((d) => Boolean(d && d.trim()))
    if (extraDirs.length > 0) {
      return isPathInsideAllowedRoots(targetPath, [...allowedRoots, ...extraDirs], {
        rejectSymlinks: false
      })
    }
    return true
  }
  return isPathInsideAllowedRoots(targetPath, allowedRoots)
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
  reviewIntent?: string
  imageProviderId?: string
  imageModel: string
  imageDefaults: ImageGenerationDefaults
  settings: AppSettings
  history: TimelineItem[]
  officeAttachmentHistory?: TimelineItem[]
  generatedImages: Map<string, GeneratedImageItem>
  primaryPsdPath?: string
  currentGoal: IterationGoal | null
  generatedDir: string
  signal: AbortSignal
  storage: StorageManager
  usageStore: UsageStore
  python: PythonRuntimeManager
  renderPdfOfficeScreenshots: typeof renderPdfOfficeScreenshots
  saveOfficeDocumentToDevice: (source: string, name: string) => Promise<boolean>
  mcpManager?: McpClientManager
  subAgentManager?: SubAgentManager
  onTrace?: (ev: TraceEvent) => void
  emitText: (ev: TextStreamEvent) => void
  auditLog?: AuditLogManager
  /** Completed image count for this user turn. */
  generatedCountThisTurn: number
  /** S04: Counter of tool calls executed in this turn for circuit-breaker enforcement */
  toolCallsThisTurn?: number
  /** S05: Set to true once external document/MCP content has been ingested in this turn */
  taintedByUntrustedData?: boolean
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
    name === 'render_office_screenshots'
  ) {
    return path.basename(String(args.file_path || ''))
  }
  if (name === 'list_workspace_files') {
    return args.query ? `filter: ${String(args.query)}` : '*'
  }
  if (name === 'adobe_invoke_plugin') {
    return [args.app, args.action, args.name].filter(Boolean).join(' · ')
  }
  if (name === 'adobe_run_jsx' || name === 'adobe_screenshot' || name === 'adobe_inspect_host') {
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
  return `${toolName}(${JSON.stringify(args, null, 2)})`
}

export function rejectedAgentTools(ctx: AgentToolContext) {
  return rejectedToolAudit(ctx, (event) =>
    ctx.auditLog?.append(event, { redactPaths: ctx.settings.redactPathsInLogs })
  )
}

export async function executeSafeAgentTool(
  toolCallId: string,
  toolName: string,
  rawArgs: string,
  ctx: AgentToolContext
): Promise<ToolExecutionOutput> {
  const audit = new ToolAudit(ctx, toolCallId, toolName, rawArgs, (event) =>
    ctx.auditLog?.append(event, { redactPaths: ctx.settings.redactPathsInLogs })
  )
  return commandScope.run(ctx.signal, () =>
    audit.run(() => dispatchAgentTool(toolCallId, toolName, rawArgs, ctx, audit))
  )
}

async function dispatchAgentTool(
  toolCallId: string,
  toolName: string,
  rawArgs: string,
  ctx: AgentToolContext,
  audit: ToolAudit
): Promise<ToolExecutionOutput> {
  const activeAgentId = ctx.agentId || ctx.sessionId
  const allowed = getAllowedToolNames(ctx.controlMode, {
    enableAdobeTools: (process.platform === 'win32' || process.platform === 'darwin') && ctx.settings.enableAdobeTools,
    enableOfficeTools: ctx.settings.enableOfficeTools === true,
    allowSubAgents: Boolean(ctx.subAgentManager)
  })
  const isExternalMcp =
    ctx.controlMode !== 'read_only' && ctx.controlMode !== 'fill_prompt' && Boolean(ctx.mcpManager?.hasTool(toolName))
  const mcpMeta = isExternalMcp ? ctx.mcpManager?.resolveToolMeta(toolName) : null
  const wsForPolicy = ctx.storage.getWorkspace(ctx.workspaceId)

  // S04 / S05 / S07: Deterministic authorization & circuit-breaker check independent of LLM
  const authDecision = evaluateToolAuthorization({
    toolName,
    controlMode: ctx.controlMode,
    allowedBuiltInTools: allowed,
    isMcpTool: isExternalMcp,
    mcpServer: mcpMeta?.server,
    mcpRawToolName: mcpMeta?.rawName,
    workspaceAllowedMcpTools: wsForPolicy?.allowedMcpTools,
    taintedByUntrustedData: ctx.taintedByUntrustedData || (
      isOfficeWriteTool(toolName) &&
      (ctx.officeAttachmentHistory || ctx.history)
        .some((item) => item.attachments?.some((attachment) => attachment.kind === 'office'))
    ),
    dryRunHighRiskTools: ctx.settings.dryRunHighRiskTools,
    twoPhaseWorkspaceWrites: ctx.settings.twoPhaseWorkspaceWrites,
    budgetLimits: taskFor(ctx.signal) ? undefined : taskLimits(ctx.settings.budgetLimits, wsForPolicy?.budgetLimits),
    toolCallsThisTurn: ctx.toolCallsThisTurn || 0,
    generatedImagesThisTurn: ctx.generatedCountThisTurn
  })

  if (!authDecision.allowed) {
    const errMsg = authDecision.reason || `Permission denied: tool "${toolName}" is not permitted in control mode "${ctx.controlMode}".`
    audit.blocked = true
    return { ok: false, summary: errMsg, payload: { ok: false, error: errMsg }, exitCode: 1 }
  }

  ctx.toolCallsThisTurn = (ctx.toolCallsThisTurn || 0) + 1

  const args = parseToolArguments(rawArgs)
  if (!args) {
    return {
      ok: false,
      summary: 'Invalid tool arguments JSON',
      payload: { ok: false, error: 'Invalid JSON arguments' },
      exitCode: 1
    }
  }

  const argsSummary = summarizeArgs(toolName, args)
  const rawCommand = redactSensitiveText(buildRawCommandDisplay(toolName, args), {
    redactPaths: ctx.settings.redactPathsInLogs
  })
  const startedAt = Date.now()

  const imageContext: GeneratedImageContext = {
    workspaceRoot: wsForPolicy?.primaryFolder,
    history: ctx.officeAttachmentHistory || ctx.history,
    generatedImages: ctx.generatedImages,
    callPython: (method, params) => ctx.python.call(method, params)
  }
  let documentCheck = ''
  const finalScript = toolName === 'adobe_invoke_plugin' ? pluginScript(adobeHost(args.app), args)
    : toolName === 'adobe_run_jsx' ? String(args.script || '').trim() : undefined
  if ((authDecision.requiresConfirmation || hasLateDecision(ctx.signal, toolCallId)) && toolName !== 'ask_user') {
    const adobeWrite = finalScript !== undefined ||
      ['photoshop_modify_layers', 'illustrator_draw_shapes', 'adobe_place_image'].includes(toolName)
    const approved = await confirmOperation({
      ctx, callId: toolCallId, audit, rawCommand, emit: ctx.emitText, network: ctx.auditLog,
      reason: authDecision.reason, files: imageContext, usage: (entry) => ctx.usageStore.record(entry),
      target: {
        name: toolName, args, script: finalScript, externalInput: ctx.taintedByUntrustedData,
        server: mcpMeta && { name: mcpMeta.server.name, tool: mcpMeta.rawName, trust: mcpMeta.server.trustLevel } || undefined
      },
      resourceState: async () => {
        const ws = ctx.storage.getWorkspace(ctx.workspaceId)
        if (ws?.primaryFolder !== imageContext.workspaceRoot) throw new Error('Workspace changed. Request fresh approval.')
        const server = isExternalMcp ? ctx.mcpManager?.resolveToolMeta(toolName) : null
        if (isExternalMcp && !server) throw new Error('MCP provider changed. Request fresh approval.')
        // Bind an actual approval to the local document, independently of the model review setting.
        documentCheck = adobeWrite ? await adobeReviewState(toolName, args) : ''
        let placedFile: { path: string; size: number; mtimeMs: number } | undefined
        if (toolName === 'adobe_place_image' && typeof args.image_path === 'string') {
          const source = path.resolve(ws?.primaryFolder || '', args.image_path.trim())
          const roots = [...(ws?.folders || []), ctx.generatedDir, ctx.storage.getStorageRoot(), ctx.storage.getPsdLayerCacheDir(ctx.sessionId)]
          if (!isToolPathAllowed(source, roots, ctx.controlMode, ctx.settings.unrestrictedAllowedDirs)) {
            audit.classify('out_of_workspace_blocked', source)
            throw new Error('Access denied: image_path is outside the active workspace sandbox.')
          }
          const stat = await fs.promises.stat(source)
          placedFile = { path: source, size: stat.size, mtimeMs: stat.mtimeMs }
        }
        return {
          documentCheck, placedFile, folders: ws?.folders, allowed: ws?.allowedMcpTools, server,
          imageModel: ctx.imageModel, imageProvider: ctx.imageProviderId, defaults: ctx.imageDefaults
        }
      },
      send: async ({ url, headers, body }, signal) => {
        const response = await fetch(url, { method: 'POST', headers, body, signal, redirect: 'error' })
        return { status: response.status, text: await response.text() }
      }
    })
    if (!approved) {
      const deniedMsg = `User denied execution of "${toolName}".`
      return { ok: false, summary: deniedMsg, payload: { ok: false, error: deniedMsg }, exitCode: 1 }
    }
  }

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

    const checkPathWithAudit = (candidatePath: string, label: string): void => {
      const ok = isToolPathAllowed(
        candidatePath,
        allowedRoots,
        ctx.controlMode,
        ctx.settings.unrestrictedAllowedDirs
      )
      if (!ok) {
        audit.classify('out_of_workspace_blocked', candidatePath)
        throw new Error(`Access denied: ${label} is outside the active workspace sandbox.`)
      }
      if (ctx.controlMode === 'unrestricted' && !isPathInsideAllowedRoots(candidatePath, allowedRoots)) {
        audit.classify('unrestricted_access', candidatePath, `External ${label} access`)
      }
    }

    let output: ToolExecutionOutput

    if (toolName === 'list_workspace_files') {
      const requestedDir = typeof args.directory === 'string' ? args.directory.trim() : ''
      let allFiles: ReturnType<StorageManager['scanWorkspaceFiles']>
      if (requestedDir) {
        const candidateDir = path.isAbsolute(requestedDir)
          ? requestedDir
          : path.resolve(ws?.primaryFolder || '', requestedDir)
        checkPathWithAudit(candidateDir, 'directory')
        allFiles = ctx.storage.scanDirectoryFiles(candidateDir, 300)
      } else {
        allFiles = ctx.storage.scanWorkspaceFiles(ctx.workspaceId, 300)
      }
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
          directory: requestedDir || undefined,
          totalMatched: matched.length,
          files: matched.map((f) => {
            const info = { name: f.name, relativePath: f.relativePath, ext: f.ext, sizeBytes: f.size }
            if (!isOfficeDocFile(f.name)) return { ...info, path: f.path }
            if (!ws?.primaryFolder) return info
            const relative = path.relative(ws.primaryFolder, f.path)
            return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
              ? info
              : { ...info, workspace_file: relative.split(path.sep).join('/') }
          })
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

      checkPathWithAudit(candidatePath, 'file')
      if (!fs.existsSync(candidatePath)) {
        throw new Error(`File not found: ${candidatePath}`)
      }

      const ext = path.extname(candidatePath).toLowerCase()
      if (ext === '.psd' || ext === '.psb') {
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
        throw new Error('Use inspect_office_doc for Office and PDF documents when Office tools are enabled.')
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
    } else if (toolName === 'list_generated_images' || toolName === 'copy_generated_image_to_workspace') {
      output = await executeGeneratedImageTool(toolName, args, imageContext)
    } else if (isOfficeAgentTool(toolName)) {
      if (isOfficeContentReadTool(toolName)) ctx.taintedByUntrustedData = true
      output = await executeOfficeAgentTool(toolName, args, {
        ...imageContext,
        outputDir: path.join(ctx.storage.getCacheDir(), 'office_renders', crypto.randomUUID()),
        saveToDevice: ctx.saveOfficeDocumentToDevice,
        renderPdf: ctx.renderPdfOfficeScreenshots
      })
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
        agentId: activeAgentId,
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
        agentId: activeAgentId,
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
      {
        const prompt = String(args.prompt || '').trim()
        if (!prompt) throw new Error('prompt is required')

        const model = ctx.imageModel || ctx.settings.defaultImageModel
        if (!model) {
          throw new Error('No image generation model configured in Settings.')
        }

        const geminiLayerMode = agentLayerMode(ctx.settings, model, ctx.imageProviderId, args.layer_mode, ctx.imageDefaults.geminiLayerMode)
        const explicitReferences = await resolveImageEditReferences(args, imageContext)
        const useSource = args.use_source_images ?? !explicitReferences.length
        const sourceAttachments = [
          ...(useSource ? collectLatestReferenceAttachments(ctx.history) : []),
          ...explicitReferences
        ]

        // Normalize BMP/GIF attachments to PNG for OpenAI Images API reliability
        const normalizedAttachments: AttachmentItem[] = []
        for (const att of sourceAttachments) {
          const targetPath =
            att.selection?.submissionMode === 'inpaint_mask'
              ? att.path
              : att.selection?.extractedPath || att.path
          const ext = path.extname(targetPath || '').toLowerCase()
          if (targetPath && (ext === '.bmp' || ext === '.gif' || att.mimeType === 'image/bmp' || att.mimeType === 'image/gif')) {
            const convOut = path.join(
              ctx.storage.getCacheDir(),
              `conv_${crypto.randomUUID()}.png`
            )
            await ctx.python.call('convert_to_png', {
              source_path: targetPath,
              output_path: convOut
            })
            normalizedAttachments.push({ ...att, path: convOut, mimeType: 'image/png' })
          } else {
            normalizedAttachments.push(att)
          }
        }

        const genParams: ImageGenerationParams = {
          model,
          prompt,
          geminiLayerMode,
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
        const imgItemId = 'msg_img_agent_' + crypto.randomUUID()
        const { images, problem } = await toolImages(runImageGenerationWithRetry({
          audit: ctx.auditLog,
          requestId: imageRequestId(ctx.signal, toolCallId, ctx.requestId),
          safeRetryOnly: !!taskFor(ctx.signal),
          sessionId: ctx.sessionId,
          itemId: imgItemId,
          settings: ctx.settings,
          providerId: ctx.imageProviderId,
          params: genParams,
          generatedDir: ctx.generatedDir,
          signal: ctx.signal,
          emit: (imgEv) => {
            if (imgEv.type === 'partial_image' || imgEv.type === 'retry') {
              ctx.emitText({
                ...imgEv,
                type: imgEv.type,
                imageReceipt: imgEv.images?.at(-1)?.receipt,
                requestId: ctx.requestId,
                sessionId: ctx.sessionId,
                agentId: activeAgentId,
                itemId: ctx.itemId
              })
            }
          }
        }))

        // Inspect generated dimensions
        await Promise.all(images.map(async (img) => {
          try {
            const meta = await ctx.python.call<ImageInspectResult>('inspect_image', {
              file_path: img.path
            })
            img.width = meta.width
            img.height = meta.height
          } catch {
            // optional metadata
          }
        }))
        for (const img of images) ctx.generatedImages.set(img.id, img)

        ctx.usageStore.record({
          kind: 'image',
          workspaceId: ctx.workspaceId,
          sessionId: ctx.sessionId,
          model: genParams.model,
          success: !problem,
          error: problem?.message,
          imageCount: finalImageCount(images),
          durationMs: Date.now() - imgStartedAt
        })

        ctx.generatedCountThisTurn += finalImageCount(images)

        let iterationRound: number | undefined
        if (!problem && (
          ctx.controlMode === 'accelerate' ||
          (ctx.controlMode === 'unrestricted' && ctx.currentGoal && ctx.currentGoal.status !== 'ended')
        )) {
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
            status: ctx.controlMode === 'accelerate' ? 'active' : 'awaiting_review',
            updatedAt: Date.now()
          }
          ctx.emitText({
            requestId: ctx.requestId,
            sessionId: ctx.sessionId,
            agentId: activeAgentId,
            itemId: ctx.itemId,
            type: 'goal_updated',
            goal: ctx.currentGoal
          })
        }

        // Item #12: In Auto-Generate / Unrestricted mode, automatically merge into a new non-destructive PSD copy when a source PSD is linked
        let autoMergedPsdPath: string | undefined
        if (
          (ctx.controlMode === 'auto_generate' || ctx.controlMode === 'assisted_review' || ctx.controlMode === 'unrestricted') &&
          !problem && (ctx.settings.autoMergePsdInAutoMode ?? true) &&
          !taskFor(ctx.signal)?.task.plan?.excluded?.includes('adobe') &&
          images.length > 0 &&
          !images[0].geminiLayer // A single background layer is not a complete PSD edit.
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
              const targetPsdPath = path.join(psdDir, `${stem}_aritsia_${stamp}_${crypto.randomUUID()}.psd`)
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
          agentId: activeAgentId,
          itemId: ctx.itemId,
          type: 'agent_image_generated',
          generatedResult: {
            itemId: imgItemId,
            model: genParams.model,
            images,
            params: genParams,
            error: problem?.message,
            interrupted: problem?.name === 'AbortError',
            iterationRound,
            autoMergedPsdPath
          }
        })

        output = problem ? incompleteImageResult(images, problem) : {
          ok: true,
          summary: `${finalImageCount(images)} image(s) · ${genParams.model}${iterationRound ? ` · R${iterationRound}` : ''}${autoMergedPsdPath ? ` · PSD: ${path.basename(autoMergedPsdPath)}` : ''}`,
          previewImages: images.map((im) => im.path).filter(Boolean),
          payload: {
            ok: true,
            model: genParams.model,
            imageCount: finalImageCount(images),
            iterationRound,
            autoMergedPsdPath,
            images: images.map(describeGeneratedImage),
            instruction:
              ctx.controlMode === 'accelerate'
                ? `Round ${iterationRound} delivered. Continue any remaining requested steps within the task budget. Report progress at milestones.`
                : autoMergedPsdPath
                  ? `The generated image has been displayed and automatically merged into a new PSD copy: ${autoMergedPsdPath}. Summarize briefly.`
                  : 'The generated image is visible in the timeline. Use its image ID for any further actions requested by the user.'
          }
        }
      }
    } else if (toolName === 'adobe_inspect_host') {
      const host = adobeHost(args.app)
      const info = await runAdobeJsx(host, inspectHostScript(host, String(args.filter || '')))
      if (!info.ok) throw new Error(info.error)
      output = {
        ok: true, exitCode: 0, summary: hostNames[host],
        payload: { app: host, host: info.data, panels: installedPanels(host) }
      }
    } else if (toolName === 'adobe_run_jsx' || toolName === 'adobe_invoke_plugin') {
      const appTarget = adobeHost(args.app)
      const script = finalScript
      if (!script) throw new Error('script is required')

      // S09: Auto-backup active Adobe document & record SHA-256 hash before custom JSX runs
      const scriptHash = crypto.createHash('sha256').update(script, 'utf-8').digest('hex').slice(0, 16)
      const backupDir = path.join(ctx.storage.getCacheDir(), 'adobe_backups')
      const verInfo = await detectAdobeVersion(appTarget)
      if (!verInfo.ok) throw new Error(verInfo.error)
      const backupInfo = await backupActiveAdobeDocument(appTarget, backupDir)
      if (!backupInfo.ok) throw new Error(backupInfo.error)

      audit.classify(
        'jsx_exec', backupInfo.backupPath || appTarget,
        `JSX sha256=${scriptHash} · hostVersion=${verInfo.version || 'unknown'}`, `${toolName}:${appTarget}`
      )
      const res = await runAdobeJsx(appTarget, documentCheck + script)
      output = {
        ok: res.ok,
        summary: res.ok ? `JSX ok (${appTarget})` : res.error || 'JSX failed',
        exitCode: res.ok ? 0 : 1,
        payload: {
          ok: res.ok,
          app: appTarget,
          hostVersion: verInfo.version,
          scriptSha256: scriptHash,
          backupPath: backupInfo.backupPath,
          backupScope: !backupInfo.backupPath ? 'No document backed up'
            : appTarget === 'photoshop' ? 'Active document' : 'Last saved file only',
          undoHint: `Use Edit → Undo in ${hostNames[appTarget]} for undoable edits.`,
          data: res.data,
          error: res.error
        }
      }
    } else if (toolName === 'adobe_screenshot') {
      const appTarget = adobeHost(args.app)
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
      const res = await illustratorDrawShapes(layerName, shapes, documentCheck)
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
      const res = await photoshopModifyLayers(args, documentCheck)
      output = {
        ok: res.ok,
        summary: res.ok ? `Photoshop: ${String(args.action || 'modified')}` : res.error || 'Modify failed',
        exitCode: res.ok ? 0 : 1,
        payload: { ok: res.ok, data: res.data, error: res.error }
      }
    } else if (toolName === 'adobe_place_image') {
      const appTarget = adobeHost(args.app)
      const requestedPath = String(args.image_path || '').trim()
      if (!requestedPath) throw new Error('image_path is required')
      const candidatePath = path.isAbsolute(requestedPath)
        ? requestedPath
        : path.resolve(ws?.primaryFolder || '', requestedPath)
      checkPathWithAudit(candidatePath, 'image_path')
      const res = await adobePlaceImage(
        appTarget,
        candidatePath,
        typeof args.layer_name === 'string' ? args.layer_name : undefined,
        args.fit_canvas !== false,
        documentCheck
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
      const awaitingReply = awaitQuestion(ctx, toolCallId, askState)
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

      const userReply = await awaitingReply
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
      shareTask(ctx.signal, childCtrl.signal)
      ctx.subAgentManager.registerController(sub.id, childCtrl)

      const now = Date.now()
      const userMsg: TimelineItem = {
        id: 'msg_sub_u_' + crypto.randomUUID(),
        role: 'user',
        mode: 'text',
        createdAt: now,
        content: prompt
      }
      const assistantItemId = 'msg_sub_a_' + crypto.randomUUID()
      const assistantPlaceholder: TimelineItem = {
        id: assistantItemId,
        role: 'assistant',
        mode: 'text',
        createdAt: now + 1,
        model: childModel,
        relayVendor: requestRelay(ctx.settings, 'text', ctx.textProviderId),
        content: '',
        blocks: [],
        isStreaming: true
      }

      ctx.subAgentManager.updateSubAgent(ctx.sessionId, sub.id, (prev) => ({
        ...prev,
        status: 'running',
        items: [userMsg, assistantPlaceholder]
      }))

      // S04: SubAgent permission attenuation (child NEVER exceeds parent; instant capped at fill_prompt)
      const childControlMode = attenuateSubAgentMode(ctx.controlMode, mode)
      const wsInherit = ctx.storage.getWorkspace(ctx.workspaceId)
      const wsInstructionParts = [
        wsInherit?.systemPrompt?.trim(),
        wsInherit?.artStyleGuide?.trim() ? `Art Style Guide:\n${wsInherit.artStyleGuide.trim()}` : '',
        wsInherit?.glossary?.trim() ? `Project Glossary:\n${wsInherit.glossary.trim()}` : ''
      ].filter(Boolean)
      const childToolCtx: AgentToolContext = {
        ...ctx,
        requestId: `${ctx.requestId}_sub_${sub.id}`,
        agentId: sub.id,
        itemId: assistantItemId,
        controlMode: childControlMode,
        textModel: childModel,
        history: [userMsg],
        officeAttachmentHistory: [userMsg],
        generatedImages: new Map(),
        signal: childCtrl.signal,
        generatedCountThisTurn: 0,
        toolCallsThisTurn: 0
      }

      try {
        const subOutcome = await runTextStreamWithRetry({
          audit: ctx.auditLog,
          requestId: childToolCtx.requestId,
          sessionId: ctx.sessionId,
          agentId: sub.id,
          itemId: assistantItemId,
          settings: ctx.settings,
          providerId: ctx.textProviderId,
          model: childModel,
          controlMode: childControlMode,
          allowSubAgents: mode !== 'instant',
          systemPromptOverride: [
            `You are SubAgent "${title}" (Role: ${role}, Mode: ${mode}, Effective Control Mode: ${childControlMode}) spawned by parent agent "${activeAgentId}". Complete the delegated art/analysis task thoroughly and report concise, actionable findings back to your parent.`,
            ...wsInstructionParts
          ].join('\n\n'),
          mcpTools: ctx.mcpManager?.getAllDiscoveredTools(),
          history: [userMsg],
          generatedDir: ctx.generatedDir,
          generatedImages: childToolCtx.generatedImages,
          signal: childCtrl.signal,
          emit: ctx.emitText,
          onTrace: ctx.onTrace,
          onToolRejected: rejectedAgentTools(childToolCtx),
          executeTool: (cid, nm, raw) => executeSafeAgentTool(cid, nm, raw, childToolCtx)
        })

        ctx.subAgentManager.updateSubAgent(ctx.sessionId, sub.id, (prev) => ({
          ...prev,
          status: prev.status === 'stopped' ? 'stopped' : 'completed',
          contextUsedTokens: subOutcome.usage.contextTokens ?? prev.contextUsedTokens,
          items: prev.items.map((it) =>
            it.id === assistantItemId
              ? {
                  ...it,
                  isStreaming: false,
                  isReasoningActive: false,
                  content: subOutcome.text || it.content,
                  reasoning: subOutcome.reasoning || it.reasoning,
                  images: [...childToolCtx.generatedImages.values()],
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
        shareTask(ctx.signal, childCtrl.signal)
        ctx.subAgentManager.registerController(targetId, childCtrl)

        const now = Date.now()
        const userMsg: TimelineItem = {
          id: 'msg_sub_u_' + crypto.randomUUID(),
          role: 'user',
          mode: 'text',
          createdAt: now,
          content: message
        }
        const assistantItemId = 'msg_sub_a_' + crypto.randomUUID()
        const assistantPlaceholder: TimelineItem = {
          id: assistantItemId,
          role: 'assistant',
          mode: 'text',
          createdAt: now + 1,
          model: targetSub.selectedTextModel,
          relayVendor: requestRelay(ctx.settings, 'text', targetSub.selectedTextProviderId || ctx.textProviderId),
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
          textProviderId: targetSub.selectedTextProviderId || ctx.textProviderId,
          textModel: targetSub.selectedTextModel,
          history: nextHistory,
          officeAttachmentHistory: nextHistory,
          generatedImages: new Map(),
          signal: childCtrl.signal,
          generatedCountThisTurn: 0
        }

        try {
          const turn = {
            requestId: childToolCtx.requestId,
            sessionId: ctx.sessionId,
            workspaceId: ctx.workspaceId,
            agentId: targetId,
            itemId: assistantItemId,
            providerId: targetSub.selectedTextProviderId || ctx.textProviderId,
            model: targetSub.selectedTextModel,
            controlMode: ctx.controlMode
          }
          const prompt = {
            allowSubAgents: true,
            systemPromptOverride: `You are continuable SubAgent "${targetSub.title}" (Role: ${targetSub.role}) under parent "${activeAgentId}". Respond to your parent's follow-up message concisely.`,
            mcpTools: ctx.mcpManager?.getAllDiscoveredTools()
          }
          childToolCtx.history = await compactTextHistory({ ...turn, history: nextHistory }, ctx.settings,
            childCtrl.signal, targetId, ctx.emitText, event => ctx.onTrace?.(event), ctx.auditLog, {
              ...prompt,
              saveCheckpoint: checkpoint => ctx.subAgentManager!.updateSubAgent(ctx.sessionId, targetId, prev => ({
                ...prev, items: insertCompactionCheckpoint(prev.items, checkpoint)
              }))
            })
          const subOutcome = await runTextStreamWithRetry({
            ...turn, ...prompt,
            audit: ctx.auditLog,
            settings: ctx.settings,
            history: childToolCtx.history,
            generatedDir: ctx.generatedDir,
            generatedImages: childToolCtx.generatedImages,
            signal: childCtrl.signal,
            emit: ctx.emitText,
            onTrace: ctx.onTrace,
            onToolRejected: rejectedAgentTools(childToolCtx),
            executeTool: (cid, nm, raw) => executeSafeAgentTool(cid, nm, raw, childToolCtx)
          })

          ctx.subAgentManager.updateSubAgent(ctx.sessionId, targetId, (prev) => ({
            ...prev,
            status: prev.status === 'stopped' ? 'stopped' : 'completed',
            contextUsedTokens: subOutcome.usage.contextTokens ?? prev.contextUsedTokens,
            items: prev.items.map((it) =>
              it.id === assistantItemId
                ? {
                    ...it,
                    isStreaming: false,
                    isReasoningActive: false,
                    content: subOutcome.text || it.content,
                    reasoning: subOutcome.reasoning || it.reasoning,
                    images: [...childToolCtx.generatedImages.values()],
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
        } catch (error) {
          const stopped = childCtrl.signal.aborted
          ctx.subAgentManager.updateSubAgent(ctx.sessionId, targetId, prev => ({
            ...prev, status: stopped ? 'stopped' : 'error',
            items: prev.items.map(it => it.id === assistantItemId
              ? { ...it, isStreaming: false, isReasoningActive: false,
                  error: stopped ? undefined : error instanceof Error ? error.message : String(error) }
              : it)
          }))
          throw error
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
      audit.classify('mcp_event', mcpMeta?.server?.name)
      output = await ctx.mcpManager.callTool(toolName, args)
      // S05: Mark turn as tainted & wrap MCP output in untrusted data boundary
      ctx.taintedByUntrustedData = true
      if (typeof output.payload.text === 'string' && output.payload.text) {
        output.payload.text = wrapUntrustedContent('mcp_tool', toolName, output.payload.text)
      }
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
