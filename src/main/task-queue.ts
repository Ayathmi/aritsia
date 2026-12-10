/**
 * F10: Unified Task Queue with Concurrency Caps, Per-Model RPM/TPM Rate Limiting,
 * Duplicate Request Guard, Pause/Resume/Cancel, and Failover Execution.
 */

export interface QueuedTaskDescriptor {
  id: string
  label: string
  model: string
  priority: number
  fingerprint?: string
  estimatedTokens?: number
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled'
  createdAt: number
  startedAt?: number
  endedAt?: number
  error?: string
}

interface InternalTask<T = unknown> {
  meta: QueuedTaskDescriptor
  run: (signal: AbortSignal) => Promise<T>
  controller: AbortController
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

interface RateBucket {
  timestamps: number[]
  tokenEvents: Array<{ ts: number; tokens: number }>
}

export class TaskQueueManager {
  private maxConcurrency: number
  private paused = false
  private pending: InternalTask[] = []
  private running = new Map<string, InternalTask>()
  private history: QueuedTaskDescriptor[] = []
  private rateBuckets = new Map<string, RateBucket>()
  private modelLimits = new Map<string, { rpm?: number; tpm?: number }>()

  constructor(maxConcurrency = 3) {
    this.maxConcurrency = Math.max(1, Math.min(12, maxConcurrency))
  }

  public setMaxConcurrency(limit: number): void {
    this.maxConcurrency = Math.max(1, Math.min(12, Math.round(limit || 3)))
    this.pump()
  }

  public setModelRateLimit(model: string, limits: { rpm?: number; tpm?: number }): void {
    if (!model) return
    this.modelLimits.set(model, limits)
  }

  public pause(): void {
    this.paused = true
  }

  public resume(): void {
    this.paused = false
    this.pump()
  }

  public isPaused(): boolean {
    return this.paused
  }

  public cancel(taskId: string): boolean {
    const active = this.running.get(taskId)
    if (active) {
      active.controller.abort()
      active.meta.status = 'canceled'
      return true
    }
    const idx = this.pending.findIndex((t) => t.meta.id === taskId)
    if (idx >= 0) {
      const [removed] = this.pending.splice(idx, 1)
      removed.meta.status = 'canceled'
      removed.meta.endedAt = Date.now()
      this.pushHistory(removed.meta)
      removed.reject(new Error('Task canceled in queue'))
      return true
    }
    return false
  }

  public listTasks(): QueuedTaskDescriptor[] {
    return [
      ...Array.from(this.running.values()).map((t) => ({ ...t.meta })),
      ...this.pending.map((t) => ({ ...t.meta })),
      ...this.history.slice(0, 40)
    ]
  }

  /**
   * Enqueue a task with optional duplicate fingerprint protection and priority.
   */
  public enqueue<T>(options: {
    id?: string
    label: string
    model: string
    priority?: number
    fingerprint?: string
    estimatedTokens?: number
    run: (signal: AbortSignal) => Promise<T>
  }): Promise<T> {
    // Duplicate submission guard
    if (options.fingerprint) {
      const dupRunning = Array.from(this.running.values()).find(
        (t) => t.meta.fingerprint === options.fingerprint
      )
      const dupPending = this.pending.find((t) => t.meta.fingerprint === options.fingerprint)
      if (dupRunning || dupPending) {
        return Promise.reject(
          new Error(`Duplicate task already in flight: ${options.label}`)
        )
      }
    }

    const id = options.id || `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const meta: QueuedTaskDescriptor = {
      id,
      label: options.label,
      model: options.model,
      priority: options.priority ?? 0,
      fingerprint: options.fingerprint,
      estimatedTokens: options.estimatedTokens ?? 0,
      status: 'queued',
      createdAt: Date.now()
    }

    return new Promise<T>((resolve, reject) => {
      const item: InternalTask<T> = {
        meta,
        run: options.run,
        controller: new AbortController(),
        resolve,
        reject
      }
      this.pending.push(item as InternalTask)
      this.pending.sort((a, b) => b.meta.priority - a.meta.priority || a.meta.createdAt - b.meta.createdAt)
      this.pump()
    })
  }

  /**
   * Compute required delay (ms) before a model can dispatch under its RPM/TPM limits.
   */
  private getRateDelayMs(model: string, estimatedTokens = 0): number {
    const limits = this.modelLimits.get(model)
    if (!limits || (!limits.rpm && !limits.tpm)) return 0
    const now = Date.now()
    const windowMs = 60_000
    let bucket = this.rateBuckets.get(model)
    if (!bucket) {
      bucket = { timestamps: [], tokenEvents: [] }
      this.rateBuckets.set(model, bucket)
    }
    bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs)
    bucket.tokenEvents = bucket.tokenEvents.filter((e) => now - e.ts < windowMs)

    let waitMs = 0
    if (limits.rpm && bucket.timestamps.length >= limits.rpm) {
      const oldest = bucket.timestamps[0]
      waitMs = Math.max(waitMs, oldest + windowMs - now + 50)
    }
    if (limits.tpm && estimatedTokens > 0) {
      const used = bucket.tokenEvents.reduce((acc, e) => acc + e.tokens, 0)
      if (used + estimatedTokens > limits.tpm && bucket.tokenEvents.length > 0) {
        waitMs = Math.max(waitMs, bucket.tokenEvents[0].ts + windowMs - now + 50)
      }
    }
    return waitMs
  }

  private recordDispatch(model: string, estimatedTokens = 0): void {
    const now = Date.now()
    let bucket = this.rateBuckets.get(model)
    if (!bucket) {
      bucket = { timestamps: [], tokenEvents: [] }
      this.rateBuckets.set(model, bucket)
    }
    bucket.timestamps.push(now)
    if (estimatedTokens > 0) {
      bucket.tokenEvents.push({ ts: now, tokens: estimatedTokens })
    }
  }

  private pushHistory(meta: QueuedTaskDescriptor): void {
    this.history.unshift({ ...meta })
    if (this.history.length > 100) this.history = this.history.slice(0, 100)
  }

  private pump(): void {
    if (this.paused) return
    while (this.running.size < this.maxConcurrency && this.pending.length > 0) {
      const next = this.pending[0]
      const delay = this.getRateDelayMs(next.meta.model, next.meta.estimatedTokens)
      if (delay > 0) {
        setTimeout(() => this.pump(), Math.min(delay, 5000))
        return
      }
      this.pending.shift()
      this.recordDispatch(next.meta.model, next.meta.estimatedTokens)
      next.meta.status = 'running'
      next.meta.startedAt = Date.now()
      this.running.set(next.meta.id, next)

      Promise.resolve()
        .then(() => next.run(next.controller.signal))
        .then((res) => {
          next.meta.status = 'completed'
          next.meta.endedAt = Date.now()
          this.running.delete(next.meta.id)
          this.pushHistory(next.meta)
          next.resolve(res)
          this.pump()
        })
        .catch((err) => {
          next.meta.status = next.controller.signal.aborted ? 'canceled' : 'failed'
          next.meta.error = err instanceof Error ? err.message : String(err)
          next.meta.endedAt = Date.now()
          this.running.delete(next.meta.id)
          this.pushHistory(next.meta)
          next.reject(err)
          this.pump()
        })
    }
  }
}

/**
 * F10: Execute primary operation and transparently fail over to backup when primary fails
 * (excluding deliberate user aborts).
 */
export async function executeWithFailover<T>(
  primary: () => Promise<T>,
  fallback?: () => Promise<T>,
  onFailover?: (primaryErr: unknown) => void
): Promise<{ result: T; usedFallback: boolean }> {
  try {
    const result = await primary()
    return { result, usedFallback: false }
  } catch (err) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message))
    if (isAbort || !fallback) throw err
    onFailover?.(err)
    const result = await fallback()
    return { result, usedFallback: true }
  }
}
