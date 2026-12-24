import { isOfficeAgentTool, isOfficeWriteTool, OFFICE_READ_TOOLS } from '../shared/agent-tools'
import { isOfficeDocFile } from '../shared/models'
import { OFFICE_EDITING_GUIDES } from '../shared/office-editing-guide'
import { wrapUntrustedContent } from '../shared/security'
import type { AttachmentItem, OfficeDocInfo, OfficeRenderResult, TimelineItem, ToolCallRecord } from '../shared/types'
import { resolveGeneratedImage, resolveWorkspaceImage, type GeneratedImageContext } from './generated-image-tools'

export function isOfficeContentReadTool(toolName: string): boolean {
  return toolName !== 'get_office_editing_guide' && OFFICE_READ_TOOLS.some((name) => name === toolName)
}

function officeCopyId(tool: ToolCallRecord): string | undefined {
  if (tool.status !== 'completed' || !isOfficeWriteTool(tool.name) || !tool.outputLog) return
  try {
    const { workingCopyId } = JSON.parse(tool.outputLog)
    if (typeof workingCopyId === 'string' && /^[0-9a-f]{32}$/.test(workingCopyId)) return workingCopyId
  } catch {
    // Legacy and interrupted tool logs do not carry a parseable working copy ID.
  }
}

export function formatOfficeToolHistory(tool: ToolCallRecord): string {
  const id = officeCopyId(tool)
  return `${tool.name} -> ${tool.status}${id ? ` (working_copy_id=${id})` : ''}`
}

export function isOfficeToolHistory(tool: ToolCallRecord): boolean {
  return isOfficeAgentTool(tool.name) ||
    (tool.name === 'inspect_art_file' && isOfficeDocFile(tool.argsSummary.trim()))
}

export function buildOfficeWorkingCopyContext(item: TimelineItem): string {
  const ids = new Set(item.toolCalls?.map(officeCopyId).filter(Boolean))
  return ids.size ? `[Office working_copy_id: ${[...ids].join(', ')}]` : ''
}

export function normalizeOfficeWorkspaceFile(value: string): string {
  const parts = value.trim().split(/[\\/]/)
  if (parts.some((part) => !part || part === '.' || part === '..' || /[:\x00-\x1f]/.test(part))) {
    throw new Error('Use a file path relative to the active workspace.')
  }
  return parts.join('/')
}

export function resolveOfficeAttachment(history: TimelineItem[], id: string): string {
  for (const item of history) {
    if (item.role !== 'user') continue
    const attachment = item.attachments?.find((entry) => entry.id === id && entry.kind === 'office')
    if (attachment) {
      const source = attachment.sourcePath || attachment.officeInfo?.path || attachment.path
      if (!source || !isOfficeDocFile(source)) break
      return source
    }
  }
  throw new Error('Office attachment ID was not found in a user message in this conversation.')
}

function officeImagePath(attachment: AttachmentItem): string | undefined {
  if (!['image', 'psd_layer', 'gif_frame', 'selection'].includes(attachment.kind)) return
  const path = attachment.selection?.extractedPath || attachment.path
  if (path && /\.(png|jpe?g|webp|gif|bmp)$/i.test(path)) return path
}

async function prepareOfficeImages(operations: unknown, ctx: GeneratedImageContext) {
  if (!Array.isArray(operations) || operations.length > 100) return { operations, image_sources: {} }
  const sources = new Map<string, string>()
  const references = new Map<string, string>()
  const prepared: unknown[] = []
  for (const operation of operations) {
    if (!operation || typeof operation !== 'object') {
      prepared.push(operation)
      continue
    }
    const { image_id: imageId, workspace_image: workspaceImage, ...other } = operation as Record<string, unknown>
    if (imageId !== undefined || workspaceImage !== undefined) {
      if (other.image_attachment_id !== undefined || (imageId !== undefined && workspaceImage !== undefined)) {
        throw new Error('Specify one image source per Office operation.')
      }
      const reference = imageId !== undefined ? `generated:${imageId}` : `workspace:${workspaceImage}`
      let key = references.get(reference)
      if (!key) {
        const image = imageId !== undefined
          ? resolveGeneratedImage(imageId, ctx)
          : await resolveWorkspaceImage(workspaceImage, ctx)
        key = `@image-ref-${references.size}`
        references.set(reference, key)
        sources.set(key, image.path)
      }
      prepared.push({ ...other, image_attachment_id: key })
      continue
    }
    prepared.push(operation)
    if (!('image_attachment_id' in operation)) continue
    const id = operation.image_attachment_id
    if (typeof id !== 'string' || !id.length || id.length > 160) throw new Error('Invalid Office image attachment ID.')
    if (sources.has(id)) continue
    const attachment = ctx.history
      .find((item) => item.role === 'user' && item.attachments?.some((entry) => entry.id === id))
      ?.attachments?.find((entry) => entry.id === id)
    const path = attachment && officeImagePath(attachment)
    if (!path) throw new Error('Select a supported image attachment from a user message in this conversation.')
    sources.set(id, path)
  }
  return { operations: prepared, image_sources: Object.fromEntries(sources) }
}

interface OfficeContext extends GeneratedImageContext {
  outputDir: string
  saveToDeviceDefault?: boolean
  saveToDevice: (path: string, name: string) => Promise<boolean>
  renderPdf: (
    filePath: string,
    options: { outputDir: string; pageIndexes?: number[]; longScreenshot?: boolean }
  ) => Promise<OfficeRenderResult>
}

interface OfficeToolResult {
  ok: true
  summary: string
  payload: Record<string, unknown>
  previewImages?: string[]
}

function workspaceRoot(ctx: GeneratedImageContext): string {
  if (!ctx.workspaceRoot) throw new Error('Select a workspace with a primary folder.')
  return ctx.workspaceRoot
}

function withoutOfficePaths(error: unknown, paths: unknown[]): Error {
  let message = error instanceof Error ? error.message : String(error)
  const localPaths = paths
    .filter((value): value is string => typeof value === 'string' && value.length > 1)
    .sort((left, right) => right.length - left.length)
  for (const filePath of localPaths) {
    for (const equivalent of new Set([filePath, filePath.replaceAll('\\', '\\\\'), encodeURIComponent(filePath)])) {
      message = message.replaceAll(equivalent, '[local file]')
    }
  }
  return new Error(message)
}

async function callOfficeWorker<T>(
  ctx: GeneratedImageContext,
  method: string,
  params: Record<string, unknown>
): Promise<T> {
  try {
    return await ctx.callPython<T>(method, params)
  } catch (error) {
    const images = params.image_sources as Record<string, string> | undefined
    throw withoutOfficePaths(error, [
      params.file_path, params.source_path, params.output_dir, params.workspace_root,
      ...Object.values(images || {})
    ])
  }
}

async function resolveDocument(args: Record<string, unknown>, ctx: GeneratedImageContext): Promise<string> {
  const keys = ['attachment_id', 'working_copy_id', 'workspace_file'].filter((key) => args[key] !== undefined)
  if (keys.length !== 1 || typeof args[keys[0]] !== 'string') {
    throw new Error('Supply exactly one Office attachment ID, working copy ID or relative workspace file.')
  }
  const ref = (args[keys[0]] as string).trim()
  if (!ref || ref.length > 4000) throw new Error('Invalid Office document reference.')
  if (keys[0] === 'attachment_id') return resolveOfficeAttachment(ctx.history, ref)
  if (keys[0] === 'workspace_file') {
    const result = await callOfficeWorker<{ path: string }>(ctx, 'resolve_workspace_office_document', {
      workspace_root: workspaceRoot(ctx),
      workspace_file: normalizeOfficeWorkspaceFile(ref)
    })
    return result.path
  }
  const result = await callOfficeWorker<{ path: string }>(ctx, 'resolve_office_working_document', {
    workspace_root: workspaceRoot(ctx),
    working_copy_id: ref
  })
  return result.path
}

export async function reviewOfficeSources(tool: string, args: Record<string, unknown>, ctx: GeneratedImageContext) {
  if (tool === 'create_office_document') return []
  const source = await resolveDocument(tool === 'copy_office_document' ? args : { working_copy_id: args.working_copy_id }, ctx)
  if (tool !== 'edit_office_document') return [source]
  const { image_sources } = await prepareOfficeImages(args.operations, ctx)
  return [source, ...Object.values(image_sources) as string[]]
}

export function officeMaxPages(value: unknown, fallback = 15): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(1, Math.min(30, Math.trunc(value)))
    : fallback
}

export async function executeOfficeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: OfficeContext
): Promise<OfficeToolResult> {
  if (toolName === 'get_office_editing_guide') {
    const format = String(args.format || '')
    if (!Object.prototype.hasOwnProperty.call(OFFICE_EDITING_GUIDES, format)) {
      throw new Error('Choose docx, xlsx, pptx, or pdf.')
    }
    const attachments = ctx.history
      .filter((item) => item.role === 'user')
      .flatMap((item) => item.attachments || [])
      .filter((attachment) => attachment.kind === 'office' || officeImagePath(attachment))
      .slice(-40)
      .map(({ id, name, kind }) => ({ id, name: name.slice(0, 160), kind }))
    return {
      ok: true,
      summary: `Office editing guide for ${format.toUpperCase()}`,
      payload: {
        ok: true, format, ...OFFICE_EDITING_GUIDES[format],
        ...(format === 'pdf' ? {} : {
          image_sources: 'Use one of image_attachment_id (user image attachment), image_id (generated image in this conversation), or workspace_image (workspace-relative file) on an image insertion or replacement operation.'
        }),
        attachments: wrapUntrustedContent('office_document', 'Conversation attachment names', JSON.stringify(attachments))
      }
    }
  }

  if (toolName === 'create_office_document') {
    const result = await callOfficeWorker<{ name: string }>(ctx, 'create_office_working_document', {
      workspace_root: workspaceRoot(ctx),
      file_format: args.format,
      name: args.name
    })
    return { ok: true, summary: `Created ${result.name}`, payload: { ok: true, ...result } }
  }

  if (toolName === 'copy_office_document') {
    if ('working_copy_id' in args) throw new Error('Copy from a user attachment or workspace file.')
    const root = workspaceRoot(ctx)
    const source = await resolveDocument(args, ctx)
    const result = await callOfficeWorker<Record<string, unknown>>(ctx, 'copy_office_working_document', {
      workspace_root: root,
      ...(ctx.approvedSources && { _approved_sources: ctx.approvedSources }),
      source_path: source,
      convert_legacy: args.convert_legacy === true
    })
    return { ok: true, summary: `Created a working copy of ${result.name}`, payload: { ok: true, ...result } }
  }

  if (toolName === 'edit_office_document' || toolName === 'export_office_document') {
    if (typeof args.working_copy_id !== 'string' || !/^[0-9a-f]{32}$/.test(args.working_copy_id)) {
      throw new Error('An ID returned by copy_office_document is required.')
    }
    const editing = toolName === 'edit_office_document'
    const params = {
      workspace_root: workspaceRoot(ctx), working_copy_id: args.working_copy_id,
      ...(ctx.approvedSources && { _approved_sources: ctx.approvedSources })
    }
    if (editing) {
      const result = await callOfficeWorker<Record<string, unknown>>(ctx, 'edit_office_working_document', {
        ...params,
        ...await prepareOfficeImages(args.operations, ctx)
      })
      return { ok: true, summary: `Edited ${result.name}`, payload: { ok: true, ...result } }
    }
    const result = await callOfficeWorker<{ path: string; name: string; relativePath: string; format: string }>(
      ctx,
      'export_office_working_document',
      { ...params, output_name: args.output_name }
    )
    const { path, ...file } = result
    const saveToDevice = args.save_to_device ?? ctx.saveToDeviceDefault
    let savedToDevice: boolean | undefined
    let deviceSaveError: string | undefined
    if (saveToDevice === true) {
      try {
        savedToDevice = await ctx.saveToDevice(path, file.name)
      } catch {
        savedToDevice = false
        deviceSaveError = 'The system save did not complete. The exported workspace file is available.'
      }
    }
    return {
      ok: true,
      summary: `Exported ${file.name} to the workspace`,
      payload: { ok: true, ...file, savedToDevice, deviceSaveError }
    }
  }

  const source = await resolveDocument(args, ctx)
  const isPdf = source.toLowerCase().endsWith('.pdf')
  if (toolName === 'read_office_structure') {
    const result = await callOfficeWorker<Record<string, unknown>>(ctx, 'read_office_structure', {
      file_path: source,
      selector: args.selector,
      limit: args.limit
    })
    const content = JSON.stringify(result)
    const limit = 24_000
    return {
      ok: true,
      summary: 'Read Office structure',
      payload: {
        ok: true,
        structure: wrapUntrustedContent('office_document', 'Requested document region', content.slice(0, limit)),
        truncated: content.length > limit,
        next_offset: content.length <= limit ? result.next_offset : undefined,
        ...(content.length > limit ? { note: 'Read a smaller range or use a lower limit for the same selector.' } : {})
      }
    }
  }

  if (toolName === 'inspect_office_doc') {
    const document = await callOfficeWorker<OfficeDocInfo>(
      ctx,
      isPdf ? 'inspect_pdf_document' : 'inspect_office_doc',
      isPdf ? { file_path: source } : { file_path: source, render_preview: false }
    )
    const { path: _path, previewPath: _previewPath, summaryText, ...metadata } = document
    return {
      ok: true,
      summary: `${document.format.toUpperCase()} · ${document.pageCount}`,
      payload: {
        ok: true,
        name: document.name,
        format: document.format,
        category: document.category,
        pageCount: document.pageCount,
        legacy: document.legacy,
        summaryText: wrapUntrustedContent('office_document', document.name, summaryText),
        structure: wrapUntrustedContent('office_document', document.name, JSON.stringify(metadata).slice(0, 18000))
      }
    }
  }

  const maxPages = officeMaxPages(args.max_pages)
  const longScreenshot = args.include_long_screenshot !== false
  const result = isPdf
    ? await ctx.renderPdf(source, {
        outputDir: ctx.outputDir,
        pageIndexes: Array.from({ length: maxPages }, (_, index) => index + 1),
        longScreenshot
      }).catch((error) => { throw withoutOfficePaths(error, [source, ctx.outputDir, ctx.workspaceRoot]) })
    : await callOfficeWorker<OfficeRenderResult>(ctx, 'render_office_screenshots', {
        file_path: source,
        output_dir: ctx.outputDir,
        max_pages: maxPages,
        include_long_screenshot: longScreenshot
      })
  const previews = result.pages.slice(0, 4).map((page) => page.path)
  if (result.longScreenshotPath) previews.push(result.longScreenshotPath)
  return {
    ok: true,
    summary: `Rendered ${result.pages.length} screenshot(s)`,
    previewImages: previews,
    payload: {
      ok: true,
      category: result.category,
      screenshots: result.pages.map(({ index, label, width, height }) => ({ index, label, width, height })),
      longScreenshotAvailable: Boolean(result.longScreenshotPath)
    }
  }
}
