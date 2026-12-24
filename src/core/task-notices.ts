import type { AgentTask } from '@shared/agent-task'
import type { GenerateImageRequest } from '@shared/bridge-types'
import { redactSensitiveText } from '@shared/security'
import { taskReason } from '@shared/task-reasons'
import type { TextStreamEvent } from '@shared/types'

export interface TaskNotice {
  sessionId: string
  agentId: string | null
  title: string
  body: string
  kind: 'approval' | 'progress' | 'paused' | 'completed' | 'failed'
  onlyWhenBackground: boolean
}

export type NotifyTask = (notice: TaskNotice) => void

/** Notification surfaces are visible outside the client. Never include raw tool arguments. */
export function noticeText(text: string, max = 180): string {
  const plain = redactSensitiveText(text.slice(0, 4096), { redactPaths: true })
    .replace(/[\x60]{3}[\s\S]*?(?:[\x60]{3}|$)|<think>[\s\S]*?(?:<\/think>|$)/gi, ' ')
    .replace(/(?:data:[^,]+;base64,|https?:\/\/|[a-z]:[\\/]|\\\\|\/(?:home|Users|data|storage|private|var|mnt|tmp)\/)[^\s]+/gi, '…')
    .replace(/(?:bearer\s+|(?:api[_ -]?key|token|password|secret|authorization|密钥|密码)\s*["']?\s*[:=：]\s*["']?)[^\s'";,，]+/gi, '…')
    .replace(/\b(?:sk-|AIza|hf_|gh[pousr]_)[\w-]{6,}|\b[a-z\d+/=_-]{40,}/gi, '…')
    .replace(/[*#\x60]|[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ').trim()
  const chars = Array.from(plain)
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : plain
}

function counts(zh: boolean, images: number, calls: number, target?: number): string {
  const pieces = []
  if (images || target) {
    const n = target ? images + '/' + target : images
    pieces.push(zh ? n + ' 张图' : n + ' images')
  }
  if (calls) pieces.push(zh ? calls + ' 次调用' : calls + ' calls')
  return pieces.join(' · ')
}

export class TurnNotices {
  private task?: AgentTask
  private images = 0
  private calls = 0
  private notifiedAt = Date.now()
  private lastProgress = 0
  private pending = new Set<string>()
  private finished = false

  constructor(
    private readonly notify: NotifyTask,
    private readonly zh: boolean,
    private readonly sessionId: string,
    private readonly agentId: string | null,
    private readonly model: string
  ) {}

  private summary(): string {
    return counts(this.zh, this.task?.images ?? this.images, this.task?.calls ?? this.calls, this.task?.plan?.targetImages)
  }

  observe(event: TextStreamEvent): void {
    if (event.sessionId !== this.sessionId || this.finished) return
    const zh = this.zh
    if (event.type === 'ask_resolved' && event.ask) {
      this.pending.delete(event.ask.askId)
      return
    }
    if (event.type === 'ask_prompt' && event.ask) {
      const ask = event.ask
      if (this.pending.has(ask.askId)) return
      this.pending.add(ask.askId)
      const approval = ask.kind === 'confirmation'
      const heading = approval
        ? (zh ? '需要批准' : 'Approval needed')
        : (zh ? '需要回答' : 'Question')
      // The first line is the authorization header. Lower lines can contain full JSX or document content.
      const subject = approval ? ask.question.split(/\r?\n/, 1)[0].split(/[(（{]/, 1)[0] : ask.question
      this.notify({
        kind: 'approval', title: 'Aritsia · ' + heading,
        body: noticeText([this.summary(), subject].filter(Boolean).join(' · ')) || heading,
        onlyWhenBackground: false, sessionId: this.sessionId,
        agentId: event.agentId === event.sessionId ? null : event.agentId || this.agentId
      })
      return
    }
    if (event.type === 'task_update' && event.task) this.task = event.task
    else if (event.type === 'tool_done') this.calls++
    else if (event.type === 'inline_image' && event.imageReceipt?.stage !== 'preview') this.images++
    else if (event.type === 'agent_image_generated') {
      this.images += event.generatedResult?.images.filter((i) => i.receipt?.stage !== 'preview').length ?? 0
    } else return

    if (this.task && this.task.status !== 'running') return
    const progress = this.task ? this.task.calls + this.task.images : this.images + this.calls
    const now = Date.now()
    if (!progress || progress === this.lastProgress || now - this.notifiedAt < 60_000 || this.pending.size) return
    this.notifiedAt = now
    this.lastProgress = progress
    this.notify({
      kind: 'progress', onlyWhenBackground: true, sessionId: this.sessionId, agentId: this.agentId,
      title: zh ? 'Aritsia · 任务进行中' : 'Aritsia · In progress',
      body: noticeText(this.summary() + ' · ' + (this.task?.title || this.model))
    })
  }

  finish(answer: string, error?: string): void {
    if (this.finished) return
    this.finished = true
    const task = this.task
    if (task?.status === 'stopped' || error === 'ABORTED') return
    const zh = this.zh
    const waiting = task?.status === 'waiting'
    const paused = waiting || task?.status === 'paused'
    // Outstanding approvals can outlive a failed model continuation.
    const failed = !paused && (!!error || task?.status === 'failed')
    const decision = waiting ? task.operations.find(op => op.pending) : undefined
    const title = failed ? (zh ? '任务失败' : 'Task failed')
      : waiting ? (zh ? '等待批准' : 'Awaiting approval')
      : paused ? (zh ? '任务已暂停' : 'Task paused')
      : (zh ? '任务完成' : 'Task complete')
    const text = decision?.name || error || (task?.reason && taskReason(task.reason, zh)) || answer || task?.title || this.model
    this.notify({
      kind: failed ? 'failed' : paused ? 'paused' : 'completed',
      title: 'Aritsia · ' + title,
      body: noticeText([this.summary(), text].filter(Boolean).join(' · ')) || title,
      sessionId: this.sessionId, agentId: decision?.agentId === this.sessionId ? null : decision?.agentId || this.agentId,
      onlyWhenBackground: !failed && !paused
    })
  }
}

export function notifyImage(
  notify: NotifyTask, zh: boolean, payload: GenerateImageRequest, imageCount: number, error?: string
): void {
  const { sessionId, params, batch } = payload
  const progress = batch && batch.index < batch.total
  if (progress && batch.index % 10 !== 0) return
  const failed = (batch?.failed || 0) + (error ? 1 : 0)
  const title = progress ? (zh ? '批处理进行中' : 'Batch in progress')
    : batch ? (zh ? '批处理结束' : 'Batch finished')
    : error ? (zh ? '图像生成失败' : 'Image failed')
    : (zh ? '图像生成完成' : 'Image ready')
  const batchSummary = batch && (batch.index + '/' + batch.total + (zh ? ' 项 · 失败 ' + failed : ' items · ' + failed + ' failed'))
  notify({
    kind: progress ? 'progress' : failed ? 'failed' : 'completed',
    sessionId, agentId: null, title: 'Aritsia · ' + title,
    body: noticeText([batchSummary || counts(zh, imageCount, 0), error || params.model, !error && !batch && params.prompt]
      .filter(Boolean).join(' · ')),
    onlyWhenBackground: progress || !failed
  })
}
