import { isOfficeDocFile } from '@shared/models'
import type { WorkspaceFileEntry } from '@shared/types'
import { fitToolPage } from './tool-pages'

export type FileQuery = { query: string; offset: number; limit: number }
export type FilePage = { totalMatched: number; files: WorkspaceFileEntry[] }

export function workspaceFileQuery(args: Record<string, unknown>): FileQuery {
  const { offset = 0, limit = 256 } = args
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('offset must be a non-negative integer.')
  }
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('limit must be an integer between 1 and 500.')
  }
  return { query: String(args.query || '').trim().toLowerCase(), offset, limit }
}

export function workspaceFileResult(
  page: FilePage, offset: number, workspaceName: string, directory: string,
  relativeToPrimary: (path: string) => string | undefined
) {
  const files = page.files.map(file => {
    const info = { name: file.name, relativePath: file.relativePath, ext: file.ext, sizeBytes: file.size }
    // Office tools accept only primary-workspace relative references, never absolute paths.
    return isOfficeDocFile(file.name)
      ? { ...info, workspace_file: relativeToPrimary(file.path) }
      : { ...info, path: file.path }
  })
  const payload = fitToolPage({
    ok: true, workspaceName, directory: directory || undefined, totalMatched: page.totalMatched, offset, files
  }, 'files')
  const summary = `${payload.files.length} files · offset=${offset} · totalMatched=${page.totalMatched}` +
    (payload.next_offset === undefined ? '' : ` · next_offset=${payload.next_offset}`)
  return { ok: true, summary, payload }
}
