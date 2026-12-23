import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { AuditLogEntry, NetworkAuditEntry } from '@shared/types'
import { redactSensitiveText, scanTextForPrivacyLeaks } from '@shared/security'
import { AuditPreviews, auditText, excludeAuditBodies, networkMetadata } from '@shared/request-audit'

/**
 * S13: Tamper-evident local audit log (hash-chained JSONL) + Network Request Privacy Audit.
 * Strictly local-only (zero cloud telemetry), automatically redacting API keys and tokens.
 */
export class AuditLogManager {
  private getLogPath: () => string
  private lastHash = 'GENESIS'
  private networkEntries: NetworkAuditEntry[] = []
  private readonly maxNetworkEntries = 200
  private readonly previews = new AuditPreviews()
  private readonly networkPreviews = new AuditPreviews()

  constructor(getLogPath: () => string) {
    this.getLogPath = getLogPath
    this.loadLastHash()
  }

  private loadLastHash(): void {
    const p = this.getLogPath()
    if (!fs.existsSync(p)) {
      this.lastHash = 'GENESIS'
      return
    }
    try {
      const lines = fs
        .readFileSync(p, 'utf-8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      if (lines.length > 0) {
        const last = JSON.parse(lines[lines.length - 1]) as AuditLogEntry
        if (last.hash) this.lastHash = last.hash
      }
    } catch {
      this.lastHash = 'GENESIS'
    }
  }

  private computeHash(entry: Omit<AuditLogEntry, 'hash'>): string {
    const body = JSON.stringify(entry)
    return crypto.createHash('sha256').update(body, 'utf-8').digest('hex').slice(0, 32)
  }

  public append(
    input: Omit<AuditLogEntry, 'id' | 'timestamp' | 'prevHash' | 'hash'>,
    options?: { redactPaths?: boolean }
  ): AuditLogEntry {
    const redact = (text: string) => auditText(text, options?.redactPaths ?? true)
    const id = `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    const base: Omit<AuditLogEntry, 'hash'> = {
      id,
      timestamp: Date.now(),
      category: input.category,
      action: redact(input.action),
      target: input.target ? redact(input.target) : undefined,
      summary: redact(input.summary),
      outcome: input.outcome,
      detail: input.detail ? redact(input.detail).slice(0, 1200) : undefined,
      ...this.previews.capture(id, input, options?.redactPaths),
      prevHash: this.lastHash
    }
    const hash = this.computeHash(base)
    const full: AuditLogEntry = { ...base, hash }
    this.lastHash = hash

    try {
      const p = this.getLogPath()
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.appendFileSync(p, JSON.stringify(full) + '\n', 'utf-8')
    } catch {
      // non-fatal
    }
    return full
  }

  public list(limit = 200): AuditLogEntry[] {
    const p = this.getLogPath()
    if (!fs.existsSync(p)) return []
    try {
      const lines = fs
        .readFileSync(p, 'utf-8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      const parsed: AuditLogEntry[] = []
      for (const line of lines.slice(-Math.max(1, limit))) {
        try {
          parsed.push(this.previews.include(JSON.parse(line) as AuditLogEntry))
        } catch {
          // skip corrupt line
        }
      }
      return parsed.reverse()
    } catch {
      return []
    }
  }

  public verifyChain(): { valid: boolean; checkedCount: number; brokenAtId?: string } {
    const p = this.getLogPath()
    if (!fs.existsSync(p)) return { valid: true, checkedCount: 0 }
    try {
      const lines = fs
        .readFileSync(p, 'utf-8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      let expectedPrev = 'GENESIS'
      let checked = 0
      for (const line of lines) {
        const entry = JSON.parse(line) as AuditLogEntry
        checked++
        if (entry.prevHash !== expectedPrev) {
          return { valid: false, checkedCount: checked, brokenAtId: entry.id }
        }
        const { hash, ...rest } = entry
        const recomputed = this.computeHash(rest)
        if (recomputed !== hash) {
          return { valid: false, checkedCount: checked, brokenAtId: entry.id }
        }
        expectedPrev = hash || ''
      }
      return { valid: true, checkedCount: checked }
    } catch {
      return { valid: false, checkedCount: 0 }
    }
  }

  public clear(): void {
    this.previews.clear()
    const p = this.getLogPath()
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch {
      // ignore
    }
    this.lastHash = 'GENESIS'
  }

  public exportRedactedText(redactPaths = true): {
    content: string
    privacyFindings: Array<{ kind: string; count: number }>
  } {
    const entries = this.list(1000).reverse()
    const raw = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        chainVerification: this.verifyChain(),
        auditLog: entries,
        networkRequests: this.listNetwork(200)
      },
      excludeAuditBodies,
      2
    )
    const redacted = redactSensitiveText(raw, { redactPaths })
    const privacyFindings = scanTextForPrivacyLeaks(redacted)
    return { content: redacted, privacyFindings }
  }

  public recordNetwork(entry: Omit<NetworkAuditEntry, 'id' | 'timestamp' | 'originalPsdUploaded'>): NetworkAuditEntry {
    const rec = networkMetadata(entry, crypto.randomUUID(), this.networkPreviews)
    this.networkEntries.unshift(rec)
    if (this.networkEntries.length > this.maxNetworkEntries) {
      this.networkEntries.length = this.maxNetworkEntries
    }
    return rec
  }

  public listNetwork(limit = 100): NetworkAuditEntry[] {
    return this.networkEntries.slice(0, Math.max(1, limit)).map((entry) => this.networkPreviews.include(entry))
  }

  public clearNetwork(): void {
    this.networkPreviews.clear()
    this.networkEntries = []
  }
}
