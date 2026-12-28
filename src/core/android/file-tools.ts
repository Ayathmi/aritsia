import type { ImageInspectResult, PsdInspectResult, Workspace } from '@shared/types'
import { guessOfficeMimeType, isMarkdownFile, isOfficeDocFile } from '@shared/models'
import { isOfficeWriteTool } from '@shared/agent-tools'
import { renderPdfOfficeScreenshotsAndroid } from '../android-pdf-screenshots'
import { executeGeneratedImageTool, type GeneratedImageContext } from '../generated-image-tools'
import { invokeNative, type NativeEnvInfo } from '../native-protocol'
import { executeOfficeAgentTool, isOfficeContentReadTool } from '../office-tools'
import { extname, isPosixPathInsideRoots, isPosixToolPathAllowed, joinPath } from '../path-utils'
import type { ToolAudit } from '../tool-audit'
import { workspaceFileQuery, workspaceFileResult, type FilePage } from '../workspace-files'
import { callPython } from './environment'
import { ensureWorkspaceDirectories } from './workspaces'
import type { ToolArgs, ToolContext, ToolResult } from './tool-context'

export async function inspectWorkspace(
  toolName: 'list_workspace_files' | 'inspect_art_file',
  args: ToolArgs,
  ctx: ToolContext,
  ws: Workspace | undefined,
  env: NativeEnvInfo,
  audit: ToolAudit
): Promise<ToolResult> {
  const allowedRoots = [
    ...(ws?.folders || []),
    ctx.generatedDir,
    env.storageRoot,
    env.cacheDir,
    env.psdLayerCacheDir
  ]
  const checkPath = (candidate: string, label: string) => {
    if (!isPosixToolPathAllowed(candidate, allowedRoots, ctx.controlMode)) {
      audit.classify('out_of_workspace_blocked', candidate)
      throw new Error(`Access denied: ${label} is outside active workspace sandbox.`)
    }
    if (ctx.controlMode === 'unrestricted' && !isPosixPathInsideRoots(candidate, allowedRoots)) {
      audit.classify('unrestricted_access', candidate, `External ${label} access`)
    }
  }
  if (toolName === 'list_workspace_files') {
    const query = workspaceFileQuery(args)
    let roots = ws?.folders || []
    const requestedDir = typeof args.directory === 'string' ? args.directory.trim() : ''
    if (requestedDir) {
      const candidateDir = requestedDir.startsWith('/')
        ? requestedDir
        : joinPath(ws?.primaryFolder || env.storageRoot, requestedDir)
      checkPath(candidateDir, 'directory')
      roots = [candidateDir]
    }
    const page = await invokeNative<FilePage>('fs.listArtPage', { roots, ...query })
    const primary = ws?.primaryFolder?.replace(/\/$/, '')
    return workspaceFileResult(page, query.offset, ws?.name || '', requestedDir,
      file => primary && file.startsWith(`${primary}/`) ? file.slice(primary.length + 1) : undefined)
  }

  const requested = String(args.file_path || '').trim()
  if (!requested) throw new Error('file_path is required')
  const candidate = requested.startsWith('/')
    ? requested
    : joinPath(ws?.primaryFolder || env.storageRoot, requested)
  checkPath(candidate, 'file')
  const ext = extname(candidate).toLowerCase()
  if (ext === '.psd') {
    const psd = await callPython<PsdInspectResult>('inspect_psd', {
      psd_path: candidate,
      thumb_dir: env.cacheDir
    }, ctx.signal)
    return { ok: true, summary: `PSD ${psd.width}×${psd.height} (${psd.layerCount} layers)`, payload: { ok: true, format: 'PSD', ...psd } }
  }
  if (isMarkdownFile(candidate)) {
    throw new Error('Ask the user to attach the Markdown file to a text message.')
  }
  if (isOfficeDocFile(candidate)) {
    throw new Error('Use inspect_office_doc for Office and PDF documents when Office tools are enabled.')
  }
  const img = await callPython<ImageInspectResult>('inspect_image', { file_path: candidate }, ctx.signal)
  return { ok: true, summary: `${img.format} ${img.width}×${img.height}`, payload: { ok: true, ...img } }
}

export async function generatedFiles(
  toolName: 'list_generated_images' | 'copy_generated_image_to_workspace',
  args: ToolArgs,
  imageContext: GeneratedImageContext
): Promise<ToolResult> {
  if (toolName === 'copy_generated_image_to_workspace' && imageContext.workspaceRoot) {
    await ensureWorkspaceDirectories([imageContext.workspaceRoot])
  }
  return executeGeneratedImageTool(toolName, args, imageContext)
}

export async function officeFiles(
  toolName: string,
  args: ToolArgs,
  ctx: ToolContext,
  imageContext: GeneratedImageContext,
  env: NativeEnvInfo
): Promise<ToolResult> {
  const workspaceRoot = imageContext.workspaceRoot
  const writesOfficeDocument = isOfficeWriteTool(toolName)
  // v1.0.11 stored some Android workspace paths before creating the directories.
  const needsWorkspaceDirectory = writesOfficeDocument ||
    args.workspace_file !== undefined || args.working_copy_id !== undefined
  if (workspaceRoot && needsWorkspaceDirectory) {
    await ensureWorkspaceDirectories([workspaceRoot])
  }
  if (isOfficeContentReadTool(toolName)) ctx.officeContentRead = true
  return executeOfficeAgentTool(toolName, args, {
    ...imageContext,
    outputDir: joinPath(env.cacheDir, 'office_renders', `${Date.now()}_${Math.random().toString(36).slice(2)}`),
    saveToDeviceDefault: ctx.controlMode === 'unrestricted',
    saveToDevice: async (sourcePath, suggestedName) => {
      const result = await invokeNative<{ canceled: boolean }>('dialog.saveFile', {
        sourcePath, suggestedName, mimeType: guessOfficeMimeType(sourcePath)
      })
      return !result.canceled
    },
    renderPdf: renderPdfOfficeScreenshotsAndroid
  })
}
