import fs from 'node:fs'
import path from 'node:path'

export interface CacheStats {
  cacheDir: string
  totalBytes: number
  fileCount: number
  breakdown: {
    psdLayersBytes: number
    psdBackupsBytes: number
    officeRendersBytes: number
    otherBytes: number
  }
}

interface FileEntryInfo {
  filePath: string
  size: number
  mtimeMs: number
}

function walkFiles(dir: string, out: FileEntryInfo[]): void {
  if (!dir || !fs.existsSync(dir)) return
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      walkFiles(full, out)
    } else if (e.isFile()) {
      try {
        const st = fs.statSync(full)
        out.push({ filePath: full, size: st.size, mtimeMs: st.mtimeMs })
      } catch {
        // skip inaccessible
      }
    }
  }
}

function removeEmptyDirs(dir: string, rootDir: string): void {
  if (!dir || !fs.existsSync(dir)) return
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const e of entries) {
      if (e.isDirectory()) {
        removeEmptyDirs(path.join(dir, e.name), rootDir)
      }
    }
    if (path.resolve(dir) !== path.resolve(rootDir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir)
    }
  } catch {
    // ignore
  }
}

/**
 * F18: Local Cache Lifecycle & Disk Quota Manager.
 * Tracks cache disk usage across PSD layer caches, PSD backups, and Office renders,
 * enforces configurable LRU max size quotas, and supports safe one-click cleanup.
 */
export class CacheManager {
  private getCacheDir: () => string

  constructor(getCacheDir: () => string) {
    this.getCacheDir = getCacheDir
  }

  public getStats(): CacheStats {
    const root = this.getCacheDir()
    const files: FileEntryInfo[] = []
    walkFiles(root, files)
    let psdLayersBytes = 0
    let psdBackupsBytes = 0
    let officeRendersBytes = 0
    let otherBytes = 0

    for (const f of files) {
      const rel = path.relative(root, f.filePath).replace(/\\/g, '/').toLowerCase()
      if (rel.startsWith('psd_layers/')) psdLayersBytes += f.size
      else if (rel.startsWith('psd_backups/')) psdBackupsBytes += f.size
      else if (rel.startsWith('office_renders/') || rel.startsWith('office_captures/')) {
        officeRendersBytes += f.size
      } else {
        otherBytes += f.size
      }
    }

    return {
      cacheDir: root,
      totalBytes: psdLayersBytes + psdBackupsBytes + officeRendersBytes + otherBytes,
      fileCount: files.length,
      breakdown: {
        psdLayersBytes,
        psdBackupsBytes,
        officeRendersBytes,
        otherBytes
      }
    }
  }

  /**
   * Evict oldest cached files (excluding protected psd_backups unless includeBackups=true)
   * until total cache size is below `maxCacheMb`.
   */
  public pruneToQuota(maxCacheMb: number, includeBackups = false): { removedFiles: number; freedBytes: number } {
    const root = this.getCacheDir()
    const maxBytes = Math.max(50, maxCacheMb) * 1024 * 1024
    const files: FileEntryInfo[] = []
    walkFiles(root, files)

    let total = files.reduce((acc, f) => acc + f.size, 0)
    if (total <= maxBytes) return { removedFiles: 0, freedBytes: 0 }

    const candidates = files
      .filter((f) => {
        if (includeBackups) return true
        const rel = path.relative(root, f.filePath).replace(/\\/g, '/').toLowerCase()
        return !rel.startsWith('psd_backups/')
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs) // LRU / oldest first

    let removedFiles = 0
    let freedBytes = 0
    for (const f of candidates) {
      if (total <= maxBytes) break
      try {
        fs.unlinkSync(f.filePath)
        total -= f.size
        freedBytes += f.size
        removedFiles++
      } catch {
        // skip locked file
      }
    }
    removeEmptyDirs(root, root)
    return { removedFiles, freedBytes }
  }

  /**
   * Clear cache files (by default preserves `psd_backups/` unless `includeBackups=true`).
   */
  public clear(includeBackups = false): { removedFiles: number; freedBytes: number } {
    const root = this.getCacheDir()
    const files: FileEntryInfo[] = []
    walkFiles(root, files)
    let removedFiles = 0
    let freedBytes = 0
    for (const f of files) {
      const rel = path.relative(root, f.filePath).replace(/\\/g, '/').toLowerCase()
      if (!includeBackups && rel.startsWith('psd_backups/')) continue
      try {
        fs.unlinkSync(f.filePath)
        freedBytes += f.size
        removedFiles++
      } catch {
        // skip
      }
    }
    removeEmptyDirs(root, root)
    return { removedFiles, freedBytes }
  }
}
