/**
 * Platform-agnostic POSIX path helpers (zero Node.js `path` dependency, safe in WebView & Electron).
 */

export function normalizePosix(p: string): string {
  if (!p) return ''
  const replaced = p.replace(/\\/g, '/')
  const isAbs = replaced.startsWith('/')
  const parts = replaced.split('/').filter((seg) => seg.length > 0 && seg !== '.')
  const resolved: string[] = []
  for (const part of parts) {
    if (part === '..') {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== '..') {
        resolved.pop()
      } else if (!isAbs) {
        resolved.push('..')
      }
    } else {
      resolved.push(part)
    }
  }
  return `${isAbs ? '/' : ''}${resolved.join('/')}`
}

export function joinPath(...segments: string[]): string {
  const nonEmpty = segments.filter((s) => s !== undefined && s !== null && s !== '')
  if (nonEmpty.length === 0) return ''
  return normalizePosix(nonEmpty.join('/'))
}

export function basename(p: string): string {
  const norm = p.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

export function dirname(p: string): string {
  const norm = p.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = norm.lastIndexOf('/')
  if (idx < 0) return '.'
  return idx === 0 ? '/' : norm.slice(0, idx)
}

export function extname(p: string): string {
  const base = basename(p)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot) : ''
}

export function sanitizeFsName(name: string, fallback = 'untitled'): string {
  const cleaned = (name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .trim()
  return (cleaned.slice(0, 64) || fallback).trim()
}

export function isPosixPathInsideRoots(targetPath: string, allowedRoots: string[]): boolean {
  if (!targetPath || allowedRoots.length === 0) return false
  const normTarget = normalizePosix(targetPath)
  for (const root of allowedRoots) {
    if (!root) continue
    const normRoot = normalizePosix(root)
    if (normTarget === normRoot) return true
    const withSep = normRoot.endsWith('/') ? normRoot : `${normRoot}/`
    if (normTarget.startsWith(withSep)) return true
  }
  return false
}

export function isPosixToolPathAllowed(
  targetPath: string,
  allowedRoots: string[],
  controlMode: string
): boolean {
  if (!targetPath || !targetPath.trim()) return false
  if (controlMode === 'unrestricted') return true
  return isPosixPathInsideRoots(targetPath, allowedRoots)
}

export function guessImageMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  if (ext === '.psd') return 'image/vnd.adobe.photoshop'
  return 'image/png'
}
