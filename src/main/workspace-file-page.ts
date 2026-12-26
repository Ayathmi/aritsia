import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { isSupportedArtFile } from '@shared/models'
import type { FilePage, FileQuery } from '../core/workspace-files'

// The file picker scans a small recent-file preview. A tool query must count
// *all* matches, but only needs file metadata for the requested page.
export async function scanWorkspacePage(
  roots: string[], { query, offset, limit }: FileQuery, signal: AbortSignal
): Promise<FilePage> {
  const page: FilePage = { totalMatched: 0, files: [] }
  for (const rootFolder of roots) {
    const queue = [rootFolder]
    for (const dir of queue) {
      signal.throwIfAborted()
      const entries = await readdir(dir, { withFileTypes: true })
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          queue.push(file)
          continue
        }
        if (!entry.isFile() || !isSupportedArtFile(entry.name)) continue
        const relativePath = path.relative(rootFolder, file)
        if (query && !relativePath.toLowerCase().includes(query)) continue
        if (page.totalMatched++ < offset || page.files.length >= limit) continue
        signal.throwIfAborted()
        const info = await stat(file)
        page.files.push({ name: entry.name, rootFolder, path: file, relativePath,
          ext: path.extname(entry.name).toLowerCase(), size: info.size, mtimeMs: info.mtimeMs })
      }
    }
  }
  return page
}
