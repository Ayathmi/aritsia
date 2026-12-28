import { isOfficeWriteTool } from '@shared/agent-tools'
import { isAssistedReviewMode } from '@shared/capability-policy'
import { analyzeJsxRisks, redactSensitiveText } from '@shared/security'
import type { NetworkRecorder } from '@shared/request-audit'
import type { AskQuestionState, TextStreamEvent } from '@shared/types'
import { resolveGeneratedImage, resolveWorkspaceImage, type GeneratedImageContext } from './generated-image-tools'
import { reviewOfficeSources } from './office-tools'
import { isImageAttachment } from './pure-engine'
import { reviewAction, type ReviewTarget, type ReviewContext, type ReviewTransport, type ReviewUsage } from './assisted-review'
import { taskFor, taskGrant, hasLateDecision } from './task-run'
import type { ToolAudit } from './tool-audit'

interface ReviewGate {
  ctx: ReviewContext & { itemId: string }
  target: ReviewTarget
  callId: string
  rawCommand: string
  reason?: string
  audit: ToolAudit
  network?: NetworkRecorder
  usage?: ReviewUsage
  emit: (event: TextStreamEvent) => void
  send: ReviewTransport
  /** Local metadata never included in the outbound review. */
  resourceState: () => unknown | Promise<unknown>
  files: GeneratedImageContext
}

async function sourceVersions(target: ReviewTarget, files: GeneratedImageContext) {
  const { name, args } = target
  const paths = new Set<string>()
  if (isOfficeWriteTool(name)) {
    for (const path of await reviewOfficeSources(name, args, files)) paths.add(path)
  } else if (name === 'copy_generated_image_to_workspace' && files.workspaceRoot) {
    paths.add(resolveGeneratedImage(args.image_id, files).path)
  } else if (name === 'generate_image') {
    if (Array.isArray(args.workspace_image_files)) {
      for (const file of args.workspace_image_files) paths.add((await resolveWorkspaceImage(file, files)).path)
    }
    if (Array.isArray(args.reference_image_ids)) {
      for (const id of args.reference_image_ids) paths.add(resolveGeneratedImage(id, files).path)
    }
    if (args.use_source_images ?? args.use_latest_attachments ?? !paths.size) {
      const user = [...files.history].reverse().find(item => item.role === 'user' && item.attachments?.some(isImageAttachment))
      for (const att of user?.attachments || []) {
        if (isImageAttachment(att)) paths.add(att.selection?.extractedPath || att.path)
      }
    }
  }
  return paths.size ? files.callPython<Record<string, string>>('review_file_versions', { file_paths: [...paths] }) : undefined
}

/** Stable across resuming the same task. The request ID of the new model turn can change. */
async function snapshot({ ctx, target, files, resourceState }: ReviewGate) {
  const approvedSources = await sourceVersions(target, files)
  const bytes = new TextEncoder().encode(JSON.stringify({
    task: taskFor(ctx.signal)?.task.id ?? ctx.requestId,
    session: ctx.sessionId, agent: ctx.agentId, workspace: ctx.workspaceId, mode: ctx.controlMode,
    root: files.workspaceRoot, tool: target.name, args: target.args, script: target.script,
    service: target.server, approvedSources, state: await resourceState()
  }))
  const bytesHash = await crypto.subtle.digest('SHA-256', bytes)
  const digest = Array.from(new Uint8Array(bytesHash), v => v.toString(16).padStart(2, '0')).join('')
  return { digest, approvedSources }
}

/** The return value authorizes only the enclosing invocation. No shared approval cache. */
export async function confirmOperation(gate: ReviewGate): Promise<boolean> {
  const { ctx, callId, target, audit, reason, rawCommand, emit, send, usage, network } = gate
  const { settings, signal } = ctx
  const late = hasLateDecision(signal, callId)
  if (!late && taskGrant(signal, callId, target.name)) return true
  signal.throwIfAborted()
  const { digest, approvedSources } = await snapshot(gate)
  const zh = settings.locale === 'zh_CN'
  const review = isAssistedReviewMode(ctx.controlMode) && settings.enableAssistedReview && !late
    ? await reviewAction(ctx, target, send, network, usage)
    : undefined
  if (review) await audit.review(review, digest)
  if (review?.decision !== 'approve_once') {
    const approve = zh ? '允许本次执行' : 'Approve once'
    const header = zh ? '确认操作 · ' : 'Confirm action · '
    const details = [
      header + target.name,
      review ? review.model + ' · ' + review.reason : reason,
      ...(review?.risks ?? (target.script ? analyzeJsxRisks(target.script).flags : [])),
      rawCommand,
      target.name === 'adobe_invoke_plugin' ? target.script : undefined
    ].filter(Boolean)
    const ask: AskQuestionState = {
      kind: 'confirmation', reviewDigest: digest,
      askId: 'ask_confirm_' + crypto.randomUUID(),
      question: redactSensitiveText(details.join('\n'), { redactPaths: settings.redactPathsInLogs }),
      options: [approve, zh ? '拒绝执行' : 'Deny'],
      status: 'pending', createdAt: Date.now()
    }
    const event = { requestId: ctx.requestId, sessionId: ctx.sessionId, agentId: ctx.agentId || ctx.sessionId, itemId: ctx.itemId }
    const reply = await audit.approval(ask, approve, review?.reason || reason || target.name,
      () => emit({ ...event, type: 'ask_prompt', ask }))
    emit({
      ...event, type: 'ask_resolved',
      ask: { ...ask, status: reply.skipped ? 'skipped' : 'answered',
        answer: reply.skipped ? undefined : reply.answer, answeredAt: Date.now() }
    })
    if (!reply.approved) return false
  }
  signal.throwIfAborted()
  if ((await snapshot(gate)).digest !== digest) {
    audit.blocked = true
    throw new Error('Reviewed action or file changed. Request fresh approval.')
  }
  signal.throwIfAborted()
  gate.files.approvedSources = approvedSources
  return true
}
