import { net } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PythonRuntimeManager } from './python-runtime'
import type { StorageManager } from './storage'

// Keep original and preview URLs distinct in Chromium's image cache. Only the
// offline worker opens full-resolution files when a thumbnail is requested.
export function localAssetHandler(storage: Pick<StorageManager, 'getStorageRoot'>, python: PythonRuntimeManager) {
  return async (request: Request): Promise<Response> => {
    const query = new URL(request.url).searchParams
    const file = query.get('path')
    if (!file || file.includes('\0')) return new Response('Missing or invalid path', { status: 400 })
    if (query.get('thumbnail') !== '1') return net.fetch(pathToFileURL(path.resolve(file)).toString())

    const storageRoot = storage.getStorageRoot()
    const folder = path.relative(storageRoot, file).split(path.sep)[0]
    if (!path.isAbsolute(file) || (folder !== 'generated' && folder !== 'cache')) {
      return new Response(null, { status: 403 })
    }
    try {
      const preview = await python.call<string>('render_album_thumbnail',
        { storage_root: storageRoot, source: file }, 30_000, request.signal)
      return await net.fetch(pathToFileURL(preview).toString(), { signal: request.signal })
    } catch {
      return new Response(null, { status: request.signal.aborted ? 499 : 404 })
    }
  }
}
