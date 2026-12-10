import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { ExecutionCheckpoint, TraceEvent } from '@shared/types'
import { redactSensitiveText } from '@shared/security'

const MAX_CHECKPOINTS = 300

/**
 * F16: Execution Checkpoint, Replay & Redacted Trace Exporter.
 * Persists structured checkpoints with idempotency keys & backup file references so
 * long multi-step Agent pipelines can resume, retry single steps, or roll back safely.
 */
export class CheckpointManager {
  private filePath: string
  private checkpoints: ExecutionCheckpoint[] = []

  constructor(storageRoot: string) {
    this.filePath = path.join(storageRoot, 'checkpoints.json')
    this.load()
  }

  public setStorageRoot(storageRoot: string): void {
    this.filePath = path.join(storageRoot, 'checkpoints.json')
    this.load()
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'))
        if (Array.isArray(parsed)) {
          this.checkpoints = parsed
          return
        }
      }
    } catch {
      // ignore
    }
    this.checkpoints = []
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      fs.writeFileSync(this.filePath, JSON.stringify(this.checkpoints, null, 2), 'utf-8')
    } catch {
      // ignore
    }
  }

  public record(input: {
    sessionId: string
    agentId: string
    itemId?: string
    stepIndex: number
    toolName?: string
    argsHash?: string
    args?: Record<string, unknown>
    status: ExecutionCheckpoint['status']
    summary: string
    backupRefs?: string[]
    targetPath?: string
  }): ExecutionCheckpoint {
    const cp: ExecutionCheckpoint = {
      id: `cp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      sessionId: input.sessionId,
      agentId: input.agentId,
      itemId: input.itemId || `turn_${input.stepIndex}`,
      timestamp: Date.now(),
      stepIndex: input.stepIndex,
      toolName: input.toolName || 'assistant_turn',
      idempotencyKey:
        input.argsHash || `${input.sessionId}:${input.stepIndex}:${input.toolName || 'turn'}`,
      args: input.args || {},
      status: input.status,
      resultSummary: redactSensitiveText(input.summary),
      backupPath: input.backupRefs?.[0],
      backupRefs: input.backupRefs,
      targetPath: input.targetPath
    }
    this.checkpoints.unshift(cp)
    if (this.checkpoints.length > MAX_CHECKPOINTS) {
      this.checkpoints = this.checkpoints.slice(0, MAX_CHECKPOINTS)
    }
    this.save()
    return cp
  }

  public list(sessionId?: string): ExecutionCheckpoint[] {
    return sessionId
      ? this.checkpoints.filter((c) => c.sessionId === sessionId)
      : this.checkpoints.slice(0, 100)
  }

  public deleteForSession(sessionId: string): void {
    this.checkpoints = this.checkpoints.filter((c) => c.sessionId !== sessionId)
    this.save()
  }
}

/**
 * F16 & S13: Export session trajectory trace as redacted JSON or standalone dark-themed HTML report.
 */
export function buildRedactedTraceExport(input: {
  sessionTitle: string
  sessionId: string
  events: TraceEvent[]
  format: 'json' | 'html'
}): string {
  const sanitizedEvents = input.events.map((ev) => {
    const clone = structuredClone(ev) as Record<string, unknown>
    for (const field of ['label', 'detail', 'rawCommand', 'outputLog', 'finalResult']) {
      if (typeof clone[field] === 'string') {
        clone[field] = redactSensitiveText(clone[field] as string)
      }
    }
    return clone
  })

  if (input.format === 'json') {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        sessionId: input.sessionId,
        sessionTitle: input.sessionTitle,
        redacted: true,
        eventCount: sanitizedEvents.length,
        events: sanitizedEvents
      },
      null,
      2
    )
  }

  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const rows = sanitizedEvents
    .map((ev) => {
      const kind = String(ev.kind || '')
      const ts = Number(ev.startAt || ev.timestamp || 0)
      const dur =
        kind === 'span' && ev.endAt && ev.startAt
          ? `${Math.max(1, Number(ev.endAt) - Number(ev.startAt))}ms`
          : '-'
      const phase = String(ev.phase || ev.pointType || ev.edgeType || '')
      const label = esc(String(ev.label || ''))
      const detail = esc(String(ev.detail || ev.outputLog || '')).slice(0, 2000)
      return `<tr><td>${esc(new Date(ts).toLocaleTimeString())}</td><td><code>${esc(phase)}</code></td><td>${esc(dur)}</td><td><strong>${label}</strong>${detail ? `<pre>${detail}</pre>` : ''}</td></tr>`
    })
    .join('\n')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Aritsia Trace Report - ${esc(input.sessionTitle)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:#0b0c10; color:#e5e7eb; margin:24px; }
  h1 { font-size:20px; margin-bottom:4px; }
  .meta { color:#9ca3af; font-size:12px; margin-bottom:18px; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid #1f2430; vertical-align:top; }
  th { background:#11131a; color:#93c5fd; }
  code { background:#181b24; padding:2px 6px; border-radius:4px; color:#a5f3fc; }
  pre { margin:6px 0 0; padding:8px; background:#11131a; border-radius:6px; white-space:pre-wrap; word-break:break-word; max-height:180px; overflow:auto; font-size:11.5px; color:#cbd5e1; }
</style>
</head>
<body>
  <h1>Aritsia Trajectory Trace: ${esc(input.sessionTitle)}</h1>
  <div class="meta">Session ID: ${esc(input.sessionId)} · Exported ${esc(new Date().toISOString())} · Sensitive tokens &amp; keys automatically redacted</div>
  <table>
    <thead><tr><th>Time</th><th>Phase</th><th>Duration</th><th>Event &amp; Detail</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`
}
