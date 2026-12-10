import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export interface StagedWriteItem {
  id: string
  sessionId: string
  targetPath: string
  stagedPath: string
  action: 'create' | 'modify'
  summary: string
  previewDiff?: string
  createdAt: number
}

/**
 * F15: Two-Phase Staging Area for Agent Workspace Writes.
 * Writes are first staged into `<cacheDir>/staging/<id>` so the user can review diff/preview
 * and atomically Commit or Discard them before touching real workspace files.
 */
export class StagingManager {
  private getStagingRoot: () => string
  private items = new Map<string, StagedWriteItem>()

  constructor(getStagingRoot: () => string) {
    this.getStagingRoot = getStagingRoot
  }

  public stageTextWrite(input: {
    sessionId: string
    targetPath: string
    content: string
    summary?: string
  }): StagedWriteItem {
    const id = `stg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const root = this.getStagingRoot()
    fs.mkdirSync(root, { recursive: true })
    const stagedPath = path.join(root, `${id}_${path.basename(input.targetPath)}`)
    fs.writeFileSync(stagedPath, input.content, 'utf-8')

    const exists = fs.existsSync(input.targetPath)
    let previewDiff = ''
    if (exists) {
      try {
        const oldText = fs.readFileSync(input.targetPath, 'utf-8')
        const oldLines = oldText.split(/\r?\n/).slice(0, 40)
        const newLines = input.content.split(/\r?\n/).slice(0, 40)
        previewDiff = `--- existing (${oldText.length} chars)\n+++ staged (${input.content.length} chars)\n- ${oldLines.slice(0, 5).join('\n- ')}\n+ ${newLines.slice(0, 5).join('\n+ ')}`
      } catch {
        previewDiff = `Binary or unreadable original -> staged (${input.content.length} chars)`
      }
    } else {
      previewDiff = `+++ new file (${input.content.length} chars)\n${input.content.slice(0, 400)}`
    }

    const item: StagedWriteItem = {
      id,
      sessionId: input.sessionId,
      targetPath: path.resolve(input.targetPath),
      stagedPath,
      action: exists ? 'modify' : 'create',
      summary: input.summary || `${exists ? 'Modify' : 'Create'} ${path.basename(input.targetPath)}`,
      previewDiff,
      createdAt: Date.now()
    }
    this.items.set(id, item)
    return item
  }

  public stageFileCopy(input: {
    sessionId: string
    sourceFile: string
    targetPath: string
    summary?: string
  }): StagedWriteItem {
    const id = `stg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const root = this.getStagingRoot()
    fs.mkdirSync(root, { recursive: true })
    const stagedPath = path.join(root, `${id}_${path.basename(input.targetPath)}`)
    fs.copyFileSync(input.sourceFile, stagedPath)
    const exists = fs.existsSync(input.targetPath)
    const item: StagedWriteItem = {
      id,
      sessionId: input.sessionId,
      targetPath: path.resolve(input.targetPath),
      stagedPath,
      action: exists ? 'modify' : 'create',
      summary: input.summary || `Stage binary file ${path.basename(input.targetPath)}`,
      previewDiff: `${exists ? 'Overwrite' : 'Create'} file: ${input.targetPath}`,
      createdAt: Date.now()
    }
    this.items.set(id, item)
    return item
  }

  public list(sessionId?: string): StagedWriteItem[] {
    const all = Array.from(this.items.values())
    return sessionId ? all.filter((i) => i.sessionId === sessionId) : all
  }

  public commit(id: string): { ok: boolean; targetPath?: string; error?: string } {
    const item = this.items.get(id)
    if (!item) return { ok: false, error: 'Staged item not found' }
    if (!fs.existsSync(item.stagedPath)) {
      this.items.delete(id)
      return { ok: false, error: 'Staged payload missing on disk' }
    }
    fs.mkdirSync(path.dirname(item.targetPath), { recursive: true })
    const tmpTarget = `${item.targetPath}.aritsia_commit_${Date.now()}.tmp`
    try {
      fs.copyFileSync(item.stagedPath, tmpTarget)
      fs.renameSync(tmpTarget, item.targetPath)
      try {
        fs.unlinkSync(item.stagedPath)
      } catch {
        // ignore cleanup
      }
      this.items.delete(id)
      return { ok: true, targetPath: item.targetPath }
    } catch (err) {
      try {
        if (fs.existsSync(tmpTarget)) fs.unlinkSync(tmpTarget)
      } catch {
        // ignore
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  public discard(id: string): boolean {
    const item = this.items.get(id)
    if (!item) return false
    try {
      if (fs.existsSync(item.stagedPath)) fs.unlinkSync(item.stagedPath)
    } catch {
      // ignore
    }
    this.items.delete(id)
    return true
  }

  public discardAll(sessionId?: string): number {
    let count = 0
    for (const item of this.list(sessionId)) {
      if (this.discard(item.id)) count++
    }
    return count
  }
}
