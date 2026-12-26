import type { AttachmentItem, GeneratedImageItem, TimelineItem } from '../shared/types'
import { basename } from './path-utils'

type CallPython = <T>(method: string, params: Record<string, unknown>) => Promise<T>

export interface GeneratedImageContext {
  history: TimelineItem[]
  generatedImages?: Map<string, GeneratedImageItem>
  workspaceRoot?: string
  callPython: CallPython
  approvedSources?: Record<string, string>
}

export function describeGeneratedImage(image: GeneratedImageItem) {
  return {
    image_id: image.id, fileName: basename(image.path), width: image.width, height: image.height,
    ...(image.receipt && { received: image.receipt }),
    ...(image.geminiLayer && { layer: image.geminiLayer }),
    ...(image.layeredSvgPath && { layered_svg: true }),
    ...(image.layeredSvgMissing && { layered_svg: false })
  }
}

export function buildGeneratedImageContext(item: TimelineItem): string {
  const sections: string[] = []
  if (item.images?.length) {
    const images = item.images.map(({ id }) => id)
    sections.push(`[Generated image IDs in display order: ${JSON.stringify(images)}]`)
    const receipts = item.images.filter((im) => im.receipt).map((im) => ({ image_id: im.id, ...im.receipt }))
    if (receipts.length) {
      sections.push('[Image delivery history: ' + JSON.stringify(receipts) + ']')
      if (item.error || item.interrupted || receipts.some((row) => row.stage === 'preview' || row.outcome)) {
        sections.push('Only the listed files were received. Preview frames are unfinished. Use saved image IDs and do not regenerate without user approval.')
      }
    }
  }
  const copies = (item.toolCalls || []).flatMap((call) => {
    if (call.name !== 'copy_generated_image_to_workspace' || call.status !== 'completed' || !call.outputLog) return []
    try {
      const { relativePath } = JSON.parse(call.outputLog)
      return typeof relativePath === 'string' && /^[^\\/:\x00-\x1f]+\.(png|jpe?g|webp|gif|bmp)$/i.test(relativePath)
        ? [relativePath]
        : []
    } catch {
      return []
    }
  })
  if (copies.length) sections.push(`[Generated images saved to the workspace: ${JSON.stringify(copies)}]`)
  return sections.join('\n')
}

function generatedImages(ctx: GeneratedImageContext): Map<string, GeneratedImageItem> {
  const images = new Map<string, GeneratedImageItem>()
  for (const item of ctx.history) {
    if (item.role !== 'assistant' && item.role !== 'image_result') continue
    for (const image of item.images || []) if (image.path) images.set(image.id, image)
  }
  for (const [id, image] of ctx.generatedImages || []) if (image.path) images.set(id, image)
  return images
}

export function resolveGeneratedImage(id: unknown, ctx: GeneratedImageContext): GeneratedImageItem {
  if (typeof id !== 'string' || !/^[\w-]{1,160}$/.test(id)) throw new Error('A valid generated image ID is required.')
  const current = ctx.generatedImages?.get(id)
  if (current?.path) return current
  for (let index = ctx.history.length - 1; index >= 0; index -= 1) {
    const item = ctx.history[index]
    if (item.role !== 'assistant' && item.role !== 'image_result') continue
    const image = item.images?.find((entry) => entry.id === id && entry.path)
    if (image) return image
  }
  throw new Error('Generated image not found in this conversation. Use list_generated_images to find its ID.')
}

export async function resolveWorkspaceImage(file: unknown, ctx: GeneratedImageContext) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('A workspace-relative image file is required.')
  if (!ctx.workspaceRoot) throw new Error('Select a workspace with a primary folder.')
  const relativeFile = file.trim().replaceAll('\\', '/')
  if (relativeFile.split('/').some((part) => !part || part === '.' || part === '..' || /[:\x00-\x1f]/.test(part))) {
    throw new Error('Use an image path relative to the active workspace.')
  }
  return ctx.callPython<{ path: string; mimeType: string }>('resolve_workspace_image', {
    workspace_root: ctx.workspaceRoot,
    workspace_file: relativeFile
  })
}

export async function executeGeneratedImageTool(toolName: string, args: Record<string, unknown>, ctx: GeneratedImageContext) {
  if (toolName === 'list_generated_images') {
    const all = [...generatedImages(ctx).values()]
    const offset = typeof args.offset === 'number' && Number.isSafeInteger(args.offset)
      ? Math.max(0, args.offset)
      : 0
    const images = all.reverse().slice(offset, offset + 30).map(describeGeneratedImage)
    return {
      ok: true,
      summary: `${all.length} generated image(s) in this conversation`,
      payload: { ok: true, offset, totalMatched: all.length, images,
        next_offset: offset + images.length < all.length ? offset + images.length : undefined }
    }
  }

  if (!ctx.workspaceRoot) throw new Error('Select a workspace with a primary folder.')
  const image = resolveGeneratedImage(args.image_id, ctx)
  const file = await ctx.callPython<{ name: string; relativePath: string; mimeType: string }>('copy_generated_image_to_workspace', {
    workspace_root: ctx.workspaceRoot,
    ...(ctx.approvedSources && { _approved_sources: ctx.approvedSources }),
    source_path: image.path,
    target_name: args.output_name
  })
  return { ok: true, summary: `Saved image ${file.name} to the workspace`, payload: { ok: true, image_id: image.id, ...file } }
}

export async function resolveImageEditReferences(args: Record<string, unknown>, ctx: GeneratedImageContext): Promise<AttachmentItem[]> {
  const ids = args.reference_image_ids ?? []
  const files = args.workspace_image_files ?? []
  if (!Array.isArray(ids) || !Array.isArray(files) || ids.length + files.length > 10) {
    throw new Error('Provide up to ten generated image IDs or workspace image files.')
  }
  const generated = await Promise.all([...new Set(ids)].map(async (id) => {
    const image = resolveGeneratedImage(id, ctx)
    const info = await ctx.callPython<{ format: string }>('inspect_image', { file_path: image.path }).catch(() => {
      throw new Error(`Generated image ${image.id} is no longer available or is unreadable.`)
    })
    const format = info.format.toLowerCase()
    if (!['png', 'jpeg', 'webp', 'gif', 'bmp'].includes(format)) throw new Error('Unsupported reference image format.')
    return { ...image, mimeType: `image/${format}` }
  }))
  const saved = await Promise.all([...new Set(files)].map(async (file) => ({
    ...await resolveWorkspaceImage(file, ctx),
    id: `workspace_image:${file}`
  })))
  return [...generated, ...saved].map((image) => ({
    ...image, kind: 'image', name: basename(image.path), sourcePath: image.path
  }))
}

export function getReferenceImageMimeType(att: AttachmentItem, imagePath: string): string | undefined {
  if (att.kind === 'image' && att.path === imagePath && /^image\/(png|jpeg|webp|gif|bmp)$/.test(att.mimeType)) {
    return att.mimeType
  }
}

export function incompleteImageResult(images: GeneratedImageItem[], problem: Error) {
  return {
    ok: false,
    summary: problem.message,
    previewImages: images.map((image) => image.path),
    payload: {
      ok: false, partial: true, error: problem.message,
      images: images.map(describeGeneratedImage),
      instruction: 'The request stopped. Show the saved results and report which were previews. Do not repeat generation without user approval.'
    }
  }
}
