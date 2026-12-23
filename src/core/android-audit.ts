import { redactSensitiveText, scanTextForPrivacyLeaks } from '@shared/security'
import { AuditPreviews, auditText, excludeAuditBodies, networkMetadata } from '@shared/request-audit'
import type { AuditLogEntry, NetworkAuditEntry } from '@shared/types'
import { invokeNative } from './native-protocol'
import { joinPath } from './path-utils'

type AuditEvent = Omit<AuditLogEntry, 'id' | 'timestamp' | 'prevHash' | 'hash'>
type NetworkEvent = Omit<NetworkAuditEntry, 'id' | 'timestamp' | 'originalPsdUploaded'>

async function digest(event: Omit<AuditLogEntry, 'hash'>): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(event))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export class AndroidAuditStore {
  private readonly previews = new AuditPreviews()
  private readonly networkPreviews = new AuditPreviews()
  private pending: Promise<unknown> = Promise.resolve()

  constructor(private readonly getRoot: () => Promise<string>, private readonly call = invokeNative) {}

  private queued<T>(operation: () => Promise<T>): Promise<T> {
    const done = this.pending.then(operation)
    this.pending = done.catch(() => {})
    return done
  }

  private async read(file: string): Promise<string> {
    return (await this.call<string | null>('fs.readText', { path: joinPath(await this.getRoot(), file) })) || ''
  }

  private async write(file: string, content: string, append = false): Promise<void> {
    await this.call(append ? 'fs.appendText' : 'fs.writeText', {
      path: joinPath(await this.getRoot(), file), content
    })
  }

  private async auditLines(): Promise<string[]> {
    return (await this.read('audit.jsonl')).split(/\r?\n/).filter((line) => line.trim())
  }

  async append(event: AuditEvent, redactPaths = true): Promise<void> {
    await this.queued(async () => {
      const lines = await this.auditLines()
      let prevHash = 'GENESIS'
      if (lines.length) {
        try { prevHash = (JSON.parse(lines[lines.length - 1]) as AuditLogEntry).hash || prevHash } catch { /* keep evidence */ }
      }
      const redact = (input: string) => auditText(input, redactPaths).slice(0, 1200)
      const id = crypto.randomUUID()
      const record: Omit<AuditLogEntry, 'hash'> = {
        id, timestamp: Date.now(), category: event.category,
        ...this.previews.capture(id, event, redactPaths),
        action: redact(event.action), target: event.target ? redact(event.target) : undefined,
        summary: redact(event.summary), outcome: event.outcome,
        detail: event.detail ? redact(event.detail) : undefined, prevHash
      }
      await this.write('audit.jsonl', `${JSON.stringify({ ...record, hash: await digest(record) })}\n`, true)
    })
  }

  async list(limit = 200): Promise<AuditLogEntry[]> {
    await this.pending
    return (await this.auditLines()).slice(-Math.max(1, limit)).reverse().flatMap((line) => {
      try { return [this.previews.include(JSON.parse(line) as AuditLogEntry)] } catch { return [] }
    })
  }

  async verify(): Promise<{ valid: boolean; checkedCount: number; brokenAtId?: string }> {
    await this.pending
    const lines = await this.auditLines()
    let expected = 'GENESIS'
    for (const [index, line] of lines.entries()) {
      try {
        const { hash, ...entry } = JSON.parse(line) as AuditLogEntry
        if (!hash || entry.prevHash !== expected || await digest(entry) !== hash) {
          return { valid: false, checkedCount: index + 1, brokenAtId: entry.id }
        }
        expected = hash
      } catch {
        return { valid: false, checkedCount: index + 1 }
      }
    }
    return { valid: true, checkedCount: lines.length }
  }

  async clear(): Promise<boolean> {
    await this.queued(async () => {
      await this.write('audit.jsonl', '')
      this.previews.clear()
    })
    return true
  }

  private async readNetwork(): Promise<NetworkAuditEntry[]> {
    const raw = await this.read('network-audit.json')
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  }

  async recordNetwork(event: NetworkEvent): Promise<void> {
    await this.queued(async () => {
      const rows = await this.readNetwork()
      rows.unshift(networkMetadata(event, crypto.randomUUID(), this.networkPreviews))
      await this.write('network-audit.json', JSON.stringify(rows.slice(0, 200)))
    })
  }

  async listNetwork(limit = 100): Promise<NetworkAuditEntry[]> {
    await this.pending
    return (await this.readNetwork()).slice(0, Math.max(1, limit)).map((entry) => this.networkPreviews.include(entry))
  }

  async clearNetwork(): Promise<boolean> {
    await this.queued(async () => {
      await this.write('network-audit.json', '[]')
      this.networkPreviews.clear()
    })
    return true
  }

  async exportReport(redactPaths = true): Promise<{
    content: string
    privacyFindings: Array<{ kind: string; count: number }>
  }> {
    const [chainVerification, auditLog, networkRequests] = await Promise.all([
      this.verify(), this.list(1000), this.listNetwork(200)
    ])
    const raw = JSON.stringify({
      exportedAt: new Date().toISOString(), chainVerification, auditLog: auditLog.reverse(), networkRequests
    }, excludeAuditBodies, 2)
    const content = redactSensitiveText(raw, { redactPaths })
    return { content, privacyFindings: scanTextForPrivacyLeaks(content) }
  }
}
