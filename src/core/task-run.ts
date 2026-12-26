import type { AritsiaBridge } from '@shared/bridge-types'
import type { AppSettings, AskQuestionState, BudgetLimits, GeneratedImageItem, TextStreamEvent, TokenUsageInfo, TimelineItem, ControlMode } from '@shared/types'
import { deliveredUnits, taskAllows, taskInstructions, taskSummary, type AgentTask, type TaskOperation, type TaskPlan } from '@shared/agent-task'
import { CONTROL_MODE_ORDER } from '@shared/agent-tools'
import { planLimits, validTaskQuotas } from '@shared/task-limits'
import { resolveEffectiveImageConfig, resolveEffectiveTextConfig, waitForUserAsk } from './pure-engine'
import { resolveModelProfile } from '@shared/models'
import { redactSensitiveText } from '@shared/security'

type Payload = Parameters<AritsiaBridge['openai']['sendText']>[0]
type Call = { id: string; name: string; arguments: string }
type Data = Record<string, unknown>
type Invocation = { operation: TaskOperation; args: string; plan?: TaskPlan; late?: TaskOperation['pending'] }
const runs = new WeakMap<AbortSignal, TaskRun>()
const invocations = new WeakMap<AbortSignal, Map<string, Invocation>>()
export const taskFor = (signal: AbortSignal) => runs.get(signal)
const invocation = (signal: AbortSignal, id: string) => invocations.get(signal)?.get(id)

export function shareTask(parent: AbortSignal, child: AbortSignal) {
  const root = runs.get(parent)
  if (root) runs.set(child, root)
}

export function taskGrant(signal: AbortSignal, id: string, tool: string) {
  const plan = invocation(signal, id)?.plan
  if (!plan) return false
  return (tool === 'generate_image' && !!plan.targetImages) ||
    (tool === 'copy_generated_image_to_workspace' && !!plan.allowImageCopies) ||
    (tool === 'create_office_document' && !!plan.allowNewDocuments)
}

export const hasLateDecision = (signal: AbortSignal, id: string) => !!invocation(signal, id)?.late

type ActingContext = {
  signal: AbortSignal; controlMode: ControlMode; agentId?: string; history?: TimelineItem[]
  officeAttachmentHistory?: TimelineItem[]; taintedByUntrustedData?: boolean; officeContentRead?: boolean
}

export function replayContext<T extends ActingContext>(ctx: T, id: string): T {
  const entry = invocation(ctx.signal, id)
  if (!entry?.late) return ctx
  const { childHistory, mode, external } = entry.late
  if (mode !== ctx.controlMode && (mode !== 'fill_prompt' && !CONTROL_MODE_ORDER.includes(mode)
    || CONTROL_MODE_ORDER.indexOf(mode) > CONTROL_MODE_ORDER.indexOf(ctx.controlMode))) {
    throw new Error('The saved approval exceeds current permissions.')
  }
  return {
    ...ctx, agentId: entry.operation.agentId, controlMode: mode,
    taintedByUntrustedData: external, officeContentRead: external,
    ...(childHistory && { history: childHistory, officeAttachmentHistory: childHistory,
      generatedImages: taskFor(ctx.signal)!.assetsFor(entry.operation.agentId) })
  }
}

export function registerApproval(ctx: ActingContext, id: string, ask: AskQuestionState) {
  const { signal } = ctx
  const current = invocation(signal, id)
  if (!current) return
  current.operation.pending = { ask, args: current.args, mode: ctx.controlMode,
    external: ctx.taintedByUntrustedData ?? ctx.officeContentRead,
    childHistory: ctx.agentId !== taskFor(signal)?.task.agentId
      ? (ctx.officeAttachmentHistory || ctx.history)?.filter(i => i.role === 'user' || i.images?.length)
      : undefined }
  taskFor(signal)!.publish()
  return current.late?.ask
}
export function resolveApproval(signal: AbortSignal, id: string, result: 'denied' | 'waiting' | 'approved') {
  const op = invocation(signal, id)?.operation
  if (!op) return
  if (result !== 'waiting') delete op.pending
  op.state = result === 'approved' ? 'running' : result
  taskFor(signal)!.publish()
}

/** Clarification is a user answer only. It can never authorize an executable operation. */
export async function awaitQuestion(ctx: ActingContext, id: string, ask: AskQuestionState) {
  const reply = waitForUserAsk(ask, ctx.signal, taskFor(ctx.signal)?.timeout)
  registerApproval(ctx, id, ask)
  const answer = await reply
  resolveApproval(ctx.signal, id, answer.deferred ? 'waiting' : 'approved')
  if (answer.deferred) throw new Error('Deferred pending user input')
  return answer
}

export function imageRequestId(signal: AbortSignal, call: string, request: string) {
  const op = invocation(signal, call)?.operation
  const id = request + '_img_' + crypto.randomUUID()
  if (op) {
    op.requestId = id
    taskFor(signal)!.publish()
  }
  return id
}

export function recordAsset(signal: AbortSignal, requestId: string, image: GeneratedImageItem, inlinePrice?: number | null) {
  const run = runs.get(signal)
  if (!run) return
  let op = run.task.operations.find(step => step.requestId === requestId)
  if (!op && image.receipt?.event.startsWith('response.')) {
    op = { id: crypto.randomUUID(), name: 'inline_image', label: image.revisedPrompt?.slice(0, 120) || image.id,
      agentId: run.task.agentId, requestId, fingerprint: image.id, state: 'done', startedAt: Date.now() }
    run.task.operations.push(op)
  }
  if (!op) return
  const assets = op.assets ??= []
  if (assets.some(a => a.id === image.id)) return
  assets.push(image)
  if (image.receipt?.stage !== 'preview' && !image.geminiLayer?.index) {
    run.task.images++
    run.chargeImage(op, inlinePrice)
  }
  run.publish()
}

const bounded = (n: number | undefined, defaultValue: number, max: number) =>
  n && Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(Math.floor(n), max)) : defaultValue
const countImages = (op: TaskOperation) => deliveredUnits(op.assets)
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => [key, canonical(v)]))
  return value
}

async function fingerprint(name: string, args: Data) {
  const bytes = new TextEncoder().encode(name + JSON.stringify(canonical(args)))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
}

export async function taskEndpointScope(payload: Payload, settings: AppSettings) {
  const text = resolveEffectiveTextConfig(settings, payload.providerId)
  const image = resolveEffectiveImageConfig(settings, payload.imageProviderId)
  if (payload.taskRun || payload.taskPlan) {
    if ((payload.providerId && !settings.providers.some(p => p.id === payload.providerId && p.enableTextModels !== false)) ||
        (payload.imageProviderId && !settings.providers.some(p => p.id === payload.imageProviderId && p.enableImageModels !== false))) {
      throw new Error('Task provider removed or disabled. Review the original provider settings.')
    }
  }
  return fingerprint('task-scope', { text: [text.apiType, text.baseUrl], image: [image.apiType, image.baseUrl] })
}

export class TaskRun {
  readonly task: AgentTask
  readonly width: number
  readonly timeout: number
  private readonly modelPrice?: number
  private pending?: { plan: TaskPlan; limits: BudgetLimits }
  private replay?: { op: TaskOperation; pending: NonNullable<TaskOperation['pending']> }
  private readonly slots: (() => void)[] = []
  private active = 0
  private stalled = false
  private firstRound = true
  private checkpointImages = 0
  private clarification?: {question: string; answer?: string; skipped?: boolean}

  constructor(private payload: Payload, private settings: AppSettings, private readonly limits: BudgetLimits | undefined,
    readonly signal: AbortSignal, private emit: (event: TextStreamEvent) => void, workspaceRoot?: string, endpointScope?: string) {
    const prior = payload.taskRun && structuredClone(payload.taskRun.task)
    const user = [...payload.history].reverse().find(i => i.role === 'user')
    const mode = payload.controlMode || settings.controlMode || 'read_only'
    const agentId = payload.agentId || payload.sessionId
    if (prior && (prior.endpointScope !== endpointScope || prior.workspaceRoot !== workspaceRoot || prior.workspaceId !== payload.workspaceId || prior.sessionId !== payload.sessionId ||
      prior.agentId !== agentId || prior.mode !== mode || prior.userItemId !== user?.id || prior.imageProviderId !== payload.imageProviderId ||
      prior.imageModel !== payload.imageModel || prior.providerId !== payload.providerId || prior.model !== payload.model ||
      ['completed','stopped','running'].includes(prior.status))) throw new Error('Task scope changed. Start a new task.')
    const plan = payload.taskPlan ?? prior?.plan
    this.width = bounded(settings.toolConcurrency, 3, 8)
    this.timeout = bounded(settings.approvalTimeoutSeconds, 90, 3600) * 1000
    const pricing = resolveModelProfile(payload.imageModel || settings.defaultImageModel, settings.modelProfiles).pricing
    this.modelPrice = pricing?.currency !== 'CNY' ? pricing?.perImage : undefined
    const now = Date.now()
    this.task = {
      id: payload.requestId, workspaceRoot, endpointScope, workspaceId: payload.workspaceId, sessionId: payload.sessionId, agentId, mode,
      userItemId: user?.id || '', title: user?.content.trim().slice(0, 120) || user?.attachments?.[0]?.name || payload.model,
      model: payload.model, providerId: payload.providerId, imageModel: payload.imageModel || settings.defaultImageModel,
      imageProviderId: payload.imageProviderId, defaults: payload.imageDefaults, operations: [], calls: 0, images: 0, tokens: 0, estimatedUSD: 0,
      createdAt: now, ...prior, plan, status: 'running', reason: undefined, updatedAt: now,
      limits: planLimits(limits, plan), pendingLimits: undefined
    }
    for (const op of this.task.operations) {
      if (op.state === 'unknown' && payload.taskRun?.acknowledgeUnknown?.includes(op.id)) {
        op.state = 'failed'
        op.result = 'User verified outstanding output did not complete'
        // Partial receipts remain final. A replacement call must request only the missing assets.
        if (countImages(op)) op.state = 'done'
      }
      const decision = payload.taskRun?.decision
      if (!decision || op.state !== 'waiting' || !op.pending || op.pending.ask.askId !== decision.askId) continue
      if (op.name === 'ask_user') {
        this.clarification = { question: op.pending.ask.question, answer: decision.answer, skipped: decision.skipped }
        op.state = 'done'
        op.endedAt = now
        delete op.pending
      } else if (decision.approved) this.replay = { op, pending: op.pending }
      else {
        delete op.pending
        op.state = 'denied'
        op.endedAt = now
      }
    }
    this.checkpointImages = this.task.images
    runs.set(signal, this)
    this.publish()
  }

  assetsFor(agentId: string) {
    const images = new Map<string, GeneratedImageItem>()
    for (const op of this.task.operations) if (op.agentId === agentId) {
      for (const image of op.assets || []) images.set(image.id, image)
    }
    return images
  }

  get batch() { return bounded(this.task.plan?.batchSize || this.settings.taskBatchSize, 12, 50) }
  get price() { return this.task.plan?.perImageUSD ?? this.modelPrice }

  savePlan(quotas: TaskPlan) {
    if (this.task.status !== 'running' || this.signal.aborted || !validTaskQuotas(quotas)) return false
    const { targetImages, maxCalls, maxTokens, maxUSD, perImageUSD, batchSize } = quotas
    // The running task owns its tool scope, grants and output directory.
    const plan = { ...this.task.plan, targetImages, maxCalls, maxTokens, maxUSD, perImageUSD, batchSize }
    if (targetImages && !taskAllows(plan, 'generate_image')) return false
    this.pending = { plan, limits: planLimits(this.limits, plan) }
    this.publish()
    return true
  }

  // Commit after billing the current model or tool step, before releasing its slot.
  private applySavedPlan() {
    if (!this.pending) return
    this.task.plan = this.pending.plan
    this.task.limits = this.pending.limits
    this.pending = undefined
    if (['tool_budget', 'token_budget', 'image_budget', 'cost_budget', 'missing_price'].includes(this.task.reason ?? '')) {
      this.task.reason = this.exceeds(0)
    }
  }

  completeStep() {
    if (!this.pending) return
    this.applySavedPlan()
    this.publish()
  }

  publish() {
    this.task.updatedAt = Date.now()
    const { requestId, itemId, sessionId, agentId } = this.payload
    // Persist the latest save immediately, without changing the plan seen by running operations.
    const snapshot = this.pending ? { ...this.task, plan: this.pending.plan, pendingLimits: this.pending.limits } : this.task
    this.emit({ requestId, sessionId, itemId, agentId, type: 'task_update', task: structuredClone(snapshot) })
  }

  chargeImage(op: TaskOperation, price = op.unitPriceUSD) {
    if (price == null) this.task.unpriced = true
    else {
      op.estimatedUSD = (op.estimatedUSD ?? 0) + price
      this.task.estimatedUSD += price
    }
  }

  chargeText(model: string, usage: TokenUsageInfo, previous?: TokenUsageInfo) {
    const pricing = resolveModelProfile(model, this.settings.modelProfiles).pricing
    this.task.tokens += usage.totalTokens - (previous?.totalTokens ?? 0)
    if (pricing?.currency === 'CNY' || pricing?.inputPerMillion == null || pricing.outputPerMillion == null) {
      this.task.unpriced = true
      return
    }
    this.task.estimatedUSD += ((usage.inputTokens - (previous?.inputTokens ?? 0)) * pricing.inputPerMillion +
      (usage.outputTokens - (previous?.outputTokens ?? 0)) * pricing.outputPerMillion) / 1e6
  }

  // Only explicitly sized jobs can continue after a provider ends a batch. A
  // response without new images cannot keep requesting more paid model turns.
  continueAfterBatch(signal: AbortSignal) {
    const t = this.task
    if (signal !== this.signal || !t.plan?.targetImages || this.exhausted ||
      t.images >= t.plan.targetImages || t.images <= this.checkpointImages ||
      t.operations.some(o => o.pending || o.state === 'unknown' || o.state === 'denied')) return false
    this.checkpointImages = t.images
    this.publish()
    return true
  }

  private exceeds(images: number, replay = false) {
    const { operations, calls, limits, tokens, estimatedUSD } = this.task
    if (!replay && limits.maxToolCallsPerTask && calls >= limits.maxToolCallsPerTask) return 'tool_budget'
    if (limits.maxTokensPerTask && tokens >= limits.maxTokensPerTask) return 'token_budget'
    if (!limits.maxCostPerSession && !(images && limits.maxImagesPerTask)) return
    let reserved = 0, reservedUSD = 0
    for (const op of operations) {
      if (!op.requested || (op.state !== 'running' && op.state !== 'unknown')) continue
      const units = Math.max(0, op.requested - countImages(op))
      reserved += units
      const price = op.unitPriceUSD === undefined ? this.price : op.unitPriceUSD
      reservedUSD += units * (price ?? 0)
    }
    if (images && limits.maxImagesPerTask && this.task.images + reserved + images > limits.maxImagesPerTask) return 'image_budget'
    if (limits.maxCostPerSession) {
      if (images && this.price == null) return 'missing_price'
      if (estimatedUSD + reservedUSD + images * (this.price ?? 0) - limits.maxCostPerSession > 1e-9) return 'cost_budget'
    }
  }

  pause() {
    if (this.task.status !== 'running') return false
    this.task.reason = 'manual_pause'
    this.publish()
    return true
  }

  get paused() { return this.task.reason === 'manual_pause' }

  rejectRequest(id: string) {
    const op = this.task.operations.find(o => o.requestId === id && o.state === 'running')
    if (op) op.state = 'failed'
  }

  get exhausted() { return this.stalled || !!this.task.reason || !!this.exceeds(0) }
  get remaining() {
    const cap = this.task.limits.maxToolCallsPerTask
    return cap ? Math.max(0, cap - this.task.calls) : Infinity
  }

  get replaying() { return !!this.replay && this.firstRound === false }

  checkpoint() {
    return taskInstructions + '\n' + taskSummary(this.task) +
      (this.clarification ? '\nUser clarification: ' + JSON.stringify(this.clarification) : '')
  }

  async resume(signal: AbortSignal, execute: (c: Call) => Promise<string>) {
    if (this.signal !== signal || !this.firstRound) return ''
    this.firstRound = false
    const pending = this.replay
    let output = ''
    if (pending) {
      output = await execute({ id: 'resume_' + crypto.randomUUID(), name: pending.op.name, arguments: pending.pending.args })
      this.replay = undefined
    }
    if (!this.payload.taskRun && !this.task.plan) return ''
    return this.checkpoint() + (output ? '\nUser decision processed. Tool result: ' + output : '')
  }

  async perform(signal: AbortSignal, agentId: string, call: Call, execute: () => Promise<{payload: Data}>): Promise<Data> {
    const args = JSON.parse(call.arguments || '{}') as Data
    const assetId = call.name === 'generate_image' && typeof args.asset_id === 'string'
      ? args.asset_id.trim().slice(0, 120) || undefined : undefined
    const key = await fingerprint(call.name, call.name === 'generate_image' ? { ...args, asset_id: undefined } : args)
    const replay = this.signal === signal && this.replay && call.id.startsWith('resume_') ? this.replay : undefined
    if (replay && (replay.op.assetId !== assetId || replay.op.fingerprint !== key || (replay.op.agentId !== agentId && !replay.pending.childHistory))) {
      return { ok: false, executed: false, error: 'Approval scope changed. Re-submit for fresh review in the original agent.' }
    }
    // A waiting parent must not hold a slot needed by its own children.
    const occupies = !['spawn_subagent','message_subagent','ask_user'].includes(call.name)
    if (occupies && this.active >= this.width) await new Promise<void>(resolve => this.slots.push(resolve))
    else if (occupies) this.active++
    try {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError')
      const { task } = this
      if (this.paused) return { ok: false, state: 'paused', executed: false }
      if (!taskAllows(task.plan, call.name)) {
        return { ok: false, executed: false, error: 'Tool excluded from the authorized task.' }
      }
      const existing = task.operations.find(op => {
        if (op === replay?.op) return false
        const sameAsset = !!assetId && op.assetId === assetId
        if (op.fingerprint !== key && !sameAsset) return false
        if (op.state === 'waiting' || op.state === 'denied' || op.state === 'unknown') return true
        return call.name === 'generate_image' && (!assetId || !op.assetId || sameAsset) &&
          (op.state === 'done' || op.state === 'running')
      })
      if (existing) {
        this.stalled = true
        return { ok: false, executed: false, state: existing.state, operation: existing.id,
          image_ids: existing.assets?.map(a => a.id), instruction: 'Do not repeat this operation. Save progress and wait.' }
      }
      const requested = call.name === 'generate_image' ? Math.max(1, Math.min(10, Math.round(
        typeof args.n === 'number' ? args.n : this.payload.imageDefaults?.n ?? 1))) : 0
      const reason = this.exceeds(requested, !!replay)
      if (reason) {
        task.reason = reason
        this.publish()
        return { ok: false, state: 'budget_approval_required', executed: false, reason, progress: taskSummary(task) }
      }
      const op: TaskOperation = replay?.op ?? {
        id: crypto.randomUUID(), agentId, name: call.name, label: redactSensitiveText(String(
          args.prompt || args.name || args.output_name || args.working_copy_id || args.title || call.name)).slice(0, 180),
        fingerprint: key, state: 'running', startedAt: Date.now(), requested, assetId,
        inputs: requested ? [...(Array.isArray(args.reference_image_ids) ? args.reference_image_ids : []),
          ...(Array.isArray(args.workspace_image_files) ? args.workspace_image_files : [])]
          .filter((v): v is string => typeof v === 'string').map(v => redactSensitiveText(v)) : undefined
      }
      if (!replay) task.operations.push(op)
      if (requested) op.unitPriceUSD = this.price ?? null
      op.state = 'running'
      delete op.pending
      if (!replay) task.calls++
      const active = invocations.get(signal) ?? new Map<string, Invocation>()
      invocations.set(signal, active)
      active.set(call.id, { operation: op, args: call.arguments || '{}', plan: task.plan, late: replay?.pending })
      this.publish()
      try {
        const { payload } = await execute()
        if (op.pending) return this.deferred(op)
        // The provider may accept fewer records on retry. Only the delivered
        // result carries next_offset, never the pre-transport operation ledger.
        const page = (Array.isArray(payload.files) || Array.isArray(payload.images)) && typeof payload.totalMatched === 'number'
          ? JSON.stringify({ offset: payload.offset, totalMatched: payload.totalMatched })
          : undefined
        op.result = redactSensitiveText(String(page || payload.relativePath || payload.working_copy_id ||
          payload.workingCopyId || payload.error || payload.summary || payload.answer || '')).slice(0, 250)
        if ((op as TaskOperation).state === 'running') op.state = payload.ok === false ?
          op.requestId && countImages(op) < requested ? 'unknown' : 'failed' : 'done'
        return payload
      } catch (error) {
        if (op.pending && !signal.aborted) return this.deferred(op)
        if ((op as TaskOperation).state === 'running') op.state = op.requestId || signal.aborted ? 'unknown' : 'failed'
        op.result = redactSensitiveText(error instanceof Error ? error.message : String(error)).slice(0, 250)
        throw error
      } finally {
        active.delete(call.id)
        op.endedAt = Date.now()
        this.applySavedPlan()
        this.publish()
      }
    } finally {
      if (occupies) {
        const next = this.slots.shift()
        if (next) next()
        else this.active--
      }
    }
  }

  private deferred(op: TaskOperation) {
    op.state = 'waiting'
    return { ok: false, state: 'deferred_awaiting_user', executed: false, operation: op.id,
      instruction: taskInstructions, progress: taskSummary(this.task) }
  }

  finish(error?: string) {
    this.applySavedPlan()
    const t = this.task
    if (this.signal.aborted || error === 'ABORTED') {
      t.status = 'stopped'
      for (const op of t.operations) if (op.pending) { delete op.pending; op.state = 'denied' }
    } else if (t.operations.some(o => o.pending)) t.status = 'waiting'
    else if (error) { t.status = 'failed'; t.reason = redactSensitiveText(error).slice(0, 200) }
    else if (t.reason || this.stalled || t.operations.some(o => o.state === 'unknown') ||
      (t.plan?.targetImages && t.images < t.plan.targetImages) || (this.exhausted && !t.plan?.targetImages)) {
      t.status = 'paused'
      t.reason ||= this.exceeds(0) || 'review_progress'
    } else t.status = 'completed'
    this.publish()
  }
}
