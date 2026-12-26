import { redactSensitiveText, wrapUntrustedContent } from '@shared/security'
import type { TimelineItem, ToolCallRecord } from '@shared/types'
import { buildGeneratedImageContext } from './generated-image-tools'
import { buildOfficeWorkingCopyContext, formatOfficeToolHistory, isOfficeToolHistory } from './office-tools'
import { omitEmbeddedMedia } from './request-budget'

// Recover file handles from the structured result only. The display log can also
// contain arbitrary scripts, credentials or an incomplete JSON fragment in old sessions.
function filePage(call: ToolCallRecord) {
  if (call.name !== 'list_workspace_files' || call.status !== 'completed' || !call.outputLog) return
  let page: { files?: Array<{ relativePath?: string } | null> } | null
  try { page = JSON.parse(call.outputLog) } catch { return }
  if (!Array.isArray(page?.files)) return
  return page.files.flatMap(entry =>
    typeof entry?.relativePath === 'string' ? [entry.relativePath] : [])
}

export function assistantText(item: TimelineItem) {
  return item.content || item.blocks?.flatMap(block => block.type === 'text' ? [block.text] : []).join('') || ''
}

export function assistantTools(item: TimelineItem) {
  return item.toolCalls?.length ? item.toolCalls :
    item.blocks?.flatMap(block => block.type === 'tool' ? [block.toolCall] : []) ?? []
}

function priorActions(item: TimelineItem, includeFiles: boolean) {
  const actions: string[] = []
  for (const call of assistantTools(item)) {
    if (isOfficeToolHistory(call)) {
      actions.push(formatOfficeToolHistory(call))
      continue
    }
    const result = call.error || call.resultSummary || call.finalResult || ''
    const paths = includeFiles && filePage(call)
    actions.push([call.name, call.status, call.argsSummary?.slice(0, 256), result.slice(0, 768),
      paths && JSON.stringify(paths)].filter(Boolean).join(' '))
  }
  const replies: string[] = []
  for (const block of item.blocks ?? []) {
    if (block.type !== 'ask') continue
    const ask = block.ask
    if (ask.kind === 'confirmation') {
      actions.push('[Past approval: ' + ask.status + ']')
    } else if (ask.status === 'answered' && ask.answer) {
      replies.push(JSON.stringify({ question: ask.question, answer: ask.answer }))
    } else {
      actions.push(JSON.stringify({ question: ask.question, status: ask.status }))
    }
  }
  if (item.interrupted) actions.push('[Interrupted]')
  if (item.error) actions.push('[Failed] ' + item.error.slice(0, 512))
  const clean = (lines: string[]) => redactSensitiveText(omitEmbeddedMedia(lines.join('\n')))
  return [
    replies.length ? '[Previous user clarifications]\n' + clean(replies) : '',
    actions.length ? '[Tool activity]\n' + wrapUntrustedContent('history', 'Prior tool results', clean(actions)) : ''
  ].filter(Boolean).join('\n\n')
}

export function assistantMemory(item: TimelineItem, recent: boolean) {
  return [omitEmbeddedMedia(assistantText(item).trim()), buildOfficeWorkingCopyContext(item), buildGeneratedImageContext(item),
    priorActions(item, recent)].filter(Boolean).join('\n\n')
}
