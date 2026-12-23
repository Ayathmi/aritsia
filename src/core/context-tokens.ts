import { textInstructions, workspaceInstructions } from '@shared/agent-instructions'
import { buildModeSystemInstruction, getChatCompletionsTools } from '@shared/agent-tools'
import { UNTRUSTED_CONTENT_SYSTEM_RULE } from '@shared/security'
import type { AppSettings, ControlMode, IterationGoal, TimelineItem, Workspace } from '@shared/types'
import { buildGeneratedImageContext } from './generated-image-tools'
import { buildOfficeWorkingCopyContext } from './office-tools'
import { buildOfficeAttachmentContextText, getActiveContextSlice, isLocalOnlyAttachment, pruneHistoryForPrompt } from './pure-engine'
import { loadTokenCounter, type Counter } from './tokenizer'
import { estimateImageTokens } from './token-usage'

/** History is rebuilt at each user turn. Old reasoning, logs and PSD bytes aren't sent. */
export function estimateTimelineTokens(items: TimelineItem[], count: Counter, model: string): number {
  let total = 0
  for (const item of getActiveContextSlice(items)) {
    if (item.compactionSummary) {
      total += 4 + count('[Compacted Earlier Conversation Summary]\n' + item.compactionSummary.summary)
    } else if (item.role === 'user' && item.mode === 'text') {
      total += 4 + count(item.content.trim()) + count(buildOfficeAttachmentContextText(item.attachments))
      for (const a of item.attachments ?? []) {
        if (!isLocalOnlyAttachment(a)) total += estimateImageTokens(model, a.width, a.height)
      }
    } else if (item.role === 'assistant') {
      const text = [item.content.trim(), buildOfficeWorkingCopyContext(item), buildGeneratedImageContext(item)].filter(Boolean).join('\n\n')
      if (text) total += 4 + count(text)
    } else if (item.role === 'system') {
      total += 4 + count(item.content)
    } else if (item.role === 'image_result' && item.images?.length) {
      const img = item.images[0]
      total += 4 + count(item.imageParams?.prompt || item.content) + count(buildGeneratedImageContext(item))
      total += estimateImageTokens(model, img.width, img.height)
    }
  }
  return total
}

export interface PromptOptions {
  controlMode?: ControlMode
  workspace?: Workspace
  activeGoal?: IterationGoal | null
  enableAdobeTools?: boolean
  mcpTools?: NonNullable<Parameters<typeof getChatCompletionsTools>[1]>['mcpTools']
}

export async function estimateNextContext(
  items: TimelineItem[], model: string, settings: AppSettings, options: PromptOptions
) {
  const count = await loadTokenCounter(model)
  const mode = options.controlMode || settings.controlMode || 'read_only'
  const system = [
    textInstructions(workspaceInstructions(options.workspace)), UNTRUSTED_CONTENT_SYSTEM_RULE,
    buildModeSystemInstruction(mode, options.activeGoal)
  ].join('\n\n')
  const tools = mode === 'read_only' ? [] : getChatCompletionsTools(mode, {
    enableAdobeTools: options.enableAdobeTools && settings.enableAdobeTools,
    enableOfficeTools: settings.enableOfficeTools, allowSubAgents: true, mcpTools: options.mcpTools
  })
  const history = pruneHistoryForPrompt(items, 6, settings.compactionStrategy)
  return 7 + count(system) + (tools.length ? count(JSON.stringify(tools)) : 0) +
    estimateTimelineTokens(history, count, model)
}
