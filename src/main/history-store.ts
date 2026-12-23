import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { GenerationRecord } from '@shared/types'

const MAX_RECORDS = 2000

function sanitizeSegment(input: string, fallback: string): string {
  const cleaned = (input || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/, '')
    .slice(0, 48)
  return cleaned || fallback
}

function hashFileQuick(filePath: string): string | null {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > 50 * 1024 * 1024) return null
    const buf = fs.readFileSync(filePath)
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)
  } catch {
    return null
  }
}

export interface BatchArchiveInput {
  workspacePrimaryFolder: string
  project: string
  role: string
  version: string
  template?: string
  items: Array<{
    imagePath: string
    name?: string
    size?: string
    role?: string
    version?: string
  }>
}

export interface BatchArchiveResult {
  targetRoot: string
  archived: Array<{ sourcePath: string; targetPath: string }>
}

/**
 * F05 & F06: Persistent generation record & batch asset archiver.
 * Tracks prompt, negativePrompt, model, size, quality, background, seed,
 * reference image hashes, output paths, and tags across sessions.
 */
export class GenerationHistoryStore {
  private filePath: string
  private records: GenerationRecord[] = []

  constructor(storageRoot: string) {
    this.filePath = path.join(storageRoot, 'generation-history.json')
    this.load()
  }

  public setStorageRoot(storageRoot: string): void {
    this.filePath = path.join(storageRoot, 'generation-history.json')
    this.load()
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'))
        if (Array.isArray(parsed)) {
          this.records = parsed
          return
        }
      }
    } catch {
      // ignore corrupted history file
    }
    this.records = []
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      fs.writeFileSync(this.filePath, JSON.stringify(this.records, null, 2), 'utf-8')
    } catch {
      // ignore write failure
    }
  }

  public add(
    input: Omit<GenerationRecord, 'id' | 'timestamp' | 'referenceImageHashes'> & {
      id?: string
      timestamp?: number
      referenceImagePaths?: string[]
      referenceImageHashes?: string[]
    }
  ): GenerationRecord {
    const hashes =
      input.referenceImageHashes && input.referenceImageHashes.length > 0
        ? input.referenceImageHashes
        : (input.referenceImagePaths || [])
            .map((p) => hashFileQuick(p))
            .filter((h): h is string => Boolean(h))

    const record: GenerationRecord = {
      id: input.id || `gen_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      timestamp: input.timestamp || Date.now(),
      providerId: input.providerId,
      model: input.model,
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      size: input.size,
      quality: input.quality,
      background: input.background,
      geminiLayerMode: input.geminiLayerMode,
      seed: input.seed,
      requestId: input.requestId,
      maskPath: input.maskPath,
      parentImagePath: input.parentImagePath,
      referenceImageHashes: hashes,
      outputPaths: input.outputPaths || [],
      tags: Array.from(new Set((input.tags || []).map((t) => t.trim()).filter(Boolean)))
    }

    this.records.unshift(record)
    if (this.records.length > MAX_RECORDS) {
      this.records = this.records.slice(0, MAX_RECORDS)
    }
    this.save()
    return record
  }

  public list(filter?: {
    query?: string
    workspaceId?: string
    sessionId?: string
    tag?: string
    model?: string
    limit?: number
  }): GenerationRecord[] {
    let rows = this.records
    if (filter?.workspaceId) {
      rows = rows.filter((r) => r.workspaceId === filter.workspaceId)
    }
    if (filter?.sessionId) {
      rows = rows.filter((r) => r.sessionId === filter.sessionId)
    }
    if (filter?.model) {
      const m = filter.model.toLowerCase()
      rows = rows.filter((r) => r.model.toLowerCase().includes(m))
    }
    if (filter?.tag) {
      const tg = filter.tag.toLowerCase()
      rows = rows.filter((r) => r.tags.some((t) => t.toLowerCase() === tg))
    }
    if (filter?.query) {
      const q = filter.query.toLowerCase()
      rows = rows.filter(
        (r) =>
          r.prompt.toLowerCase().includes(q) ||
          (r.negativePrompt || '').toLowerCase().includes(q) ||
          r.model.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q))
      )
    }
    const limit = Math.max(1, Math.min(500, filter?.limit ?? 200))
    return rows.slice(0, limit)
  }

  public updateTags(id: string, tags: string[]): GenerationRecord | null {
    const idx = this.records.findIndex((r) => r.id === id)
    if (idx < 0) return null
    const cleaned = Array.from(new Set(tags.map((t) => t.trim()).filter(Boolean)))
    this.records[idx] = { ...this.records[idx], tags: cleaned }
    this.save()
    return this.records[idx]
  }

  public delete(id: string): boolean {
    const prev = this.records.length
    this.records = this.records.filter((r) => r.id !== id)
    if (this.records.length !== prev) {
      this.save()
      return true
    }
    return false
  }

  /**
   * F06: Archive batch-generated images into a structured naming directory template:
   * default `{project}/{role}/{size}/{version}` inside `<workspacePrimaryFolder>/Aritsia_Archive`.
   */
  public archiveBatchAssets(input: BatchArchiveInput): BatchArchiveResult {
    const baseRoot = path.resolve(input.workspacePrimaryFolder, 'Aritsia_Archive')
    const template = (input.template || '{project}/{role}/{size}/{version}').trim()
    const archived: Array<{ sourcePath: string; targetPath: string }> = []
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '')

    input.items.forEach((item, idx) => {
      if (!item.imagePath || !fs.existsSync(item.imagePath)) return
      const projectSeg = sanitizeSegment(input.project, 'Project')
      const roleSeg = sanitizeSegment(item.role || input.role, 'Asset')
      const sizeSeg = sanitizeSegment(item.size || 'auto', 'auto')
      const verSeg = sanitizeSegment(item.version || input.version, 'v1')

      const relSegments = template
        .replace(/\{project\}|\{项目\}/g, projectSeg)
        .replace(/\{role\}|\{角色\}/g, roleSeg)
        .replace(/\{size\}|\{尺寸\}/g, sizeSeg)
        .replace(/\{version\}|\{版本\}/g, verSeg)
        .replace(/\{date\}|\{日期\}/g, dateStr)
        .split(/[\\/]+/)
        .map((s) => sanitizeSegment(s, ''))
        .filter((s) => s && s !== '.' && s !== '..')

      const targetDir = path.resolve(baseRoot, ...relSegments)
      if (!targetDir.startsWith(baseRoot)) return

      fs.mkdirSync(targetDir, { recursive: true })
      const ext = path.extname(item.imagePath) || '.png'
      const stem = sanitizeSegment(
        item.name ? path.basename(item.name, path.extname(item.name)) : `${roleSeg}_${idx + 1}`,
        `asset_${idx + 1}`
      )
      let targetPath = path.join(targetDir, `${stem}${ext}`)
      let suffix = 1
      while (fs.existsSync(targetPath)) {
        targetPath = path.join(targetDir, `${stem}_${suffix}${ext}`)
        suffix += 1
      }
      fs.copyFileSync(item.imagePath, targetPath)
      archived.push({ sourcePath: item.imagePath, targetPath })
    })

    return { targetRoot: baseRoot, archived }
  }
}
