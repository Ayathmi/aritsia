import { textInstructions, workspaceInstructions } from '@shared/agent-instructions'
import { buildModeSystemInstruction, getChatCompletionsTools, getResponsesApiTools } from '@shared/agent-tools'
import { getModelContextLimit, resolveModelProfile } from '@shared/models'
import { UNTRUSTED_CONTENT_SYSTEM_RULE } from '@shared/security'
import type { AppSettings, ControlMode, IterationGoal, McpToolInfo, TextApiType, TimelineItem, Workspace } from '@shared/types'
import { buildGeneratedImageContext } from './generated-image-tools'
import { buildOfficeWorkingCopyContext } from './office-tools'
import { buildOfficeAttachmentContextText, getActiveContextSlice, isLocalOnlyAttachment } from './pure-engine'
import { geminiEndpoint, prepareGeminiTurn } from './gemini'
import { omitEmbeddedMedia } from './request-budget'
import { rememberImageSize } from './token-usage'

type Data = Record<string, unknown>
export interface PromptOptions {
  currentUserId?: string
  controlMode?: ControlMode
  workspace?: Workspace
  systemPromptOverride?: string
  activeGoal?: IterationGoal | null
  enableAdobeTools?: boolean
  allowSubAgents?: boolean
  mcpTools?: McpToolInfo[]
  providerId?: string
  reasoningEffort?: string
}
interface ImageSource { path: string; width?: number; height?: number }
export type LoadImage = (path: string, historical: boolean) => Promise<string | undefined>
export const HISTORY_IMAGE_BYTES = 192 * 1024

/** History is a projection of the local ledger, never a serialized copy of it. */
export async function prepareConversation(
  items: TimelineItem[], model: string, settings: AppSettings, options: PromptOptions,
  protocol: TextApiType, baseUrl: string, loadImage?: LoadImage
) {
  const mode = options.controlMode ?? settings.controlMode ?? 'read_only'
  const system = [
    textInstructions(options.systemPromptOverride ?? workspaceInstructions(options.workspace)),
    UNTRUSTED_CONTENT_SYSTEM_RULE, buildModeSystemInstruction(mode, options.activeGoal)
  ].join('\n\n')
  const responses = protocol === 'responses'
  const messages: Data[] = []
  const append = (role: 'system' | 'user' | 'assistant', text: string, images: Data[] = []) => {
    if (!text && !images.length) return
    if (responses) {
      const content: Data[] = text ? [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] : []
      messages.push({ role: role === 'system' ? 'developer' : role, content: [...content, ...images] })
    } else {
      const content = images.length ? [...(text ? [{ type: 'text', text }] : []), ...images] : text
      messages.push({ role, content })
    }
  }
  append('system', system)
  const active = getActiveContextSlice(items)
  // Resuming a task can leave partial answers and image receipts after the user's original request.
  const latest = (options.currentUserId && active.find(it => it.id === options.currentUserId)) || active.at(-1)
  const current = latest?.role === 'user' && latest.mode === 'text' ? latest : undefined
  let currentUserIndex: number | undefined
  const keep = Math.max(2, settings.compactionStrategy?.keepRecentTurns ?? 6)
  const recent = active.slice(-keep)
  // Keep at most one optional visual reference. Always send explicitly attached current images.
  const historical = settings.compactionStrategy?.preserveImages && !current?.attachments?.some(a => !isLocalOnlyAttachment(a))
    ? recent.slice().reverse().find(it => it !== current && (it.role === 'image_result' && it.images?.length ||
      it.role === 'user' && it.mode === 'text' && it.attachments?.some(a => !isLocalOnlyAttachment(a))))
    : undefined
  let offloaded = false
  const imageParts = async (sources: ImageSource[], item: TimelineItem) => {
    const parts: Data[] = []
    const old = item !== current
    const selected = old ? item === historical ? sources.slice(0, 1) : [] : sources
    for (const source of selected) {
      const url = loadImage ? await loadImage(source.path, old) : 'data:image/png;base64,'
      if (url) parts.push(rememberImageSize(responses
        ? { type: 'input_image', image_url: url, detail: 'auto' }
        : { type: 'image_url', image_url: { url, detail: 'auto' } }, source))
    }
    if (old && parts.length < sources.length) offloaded = true
    return parts
  }
  for (const item of active) {
    const content = item === current ? item.content.trim() : omitEmbeddedMedia(item.content.trim())
    if (item.compactionSummary) {
      append('system', '[Compacted Earlier Conversation Summary]\n' + item.compactionSummary.summary)
    } else if (item.role === 'system') {
      append('system', content)
    } else if (item.role === 'user' && item.mode === 'text') {
      const attachments = item.attachments ?? []
      const sources = attachments.filter(a => !isLocalOnlyAttachment(a))
        .map(a => ({ path: a.selection?.extractedPath || a.path, width: a.width, height: a.height }))
      const parts = await imageParts(sources, item)
      const office = item === current || recent.includes(item) || item.pinned
        ? buildOfficeAttachmentContextText(attachments)
        : attachments.filter(a => a.kind === 'office').map(a => '[office attachment id=' + a.id + '] ' + a.name).join('\n')
      const refs = item !== current && sources.length > parts.length
        ? '[Earlier image attachments: ' + attachments.filter(a => !isLocalOnlyAttachment(a)).map(a => a.name).join(', ') + ']'
        : ''
      if (item === current) currentUserIndex = messages.length
      append('user', [content, office, refs].filter(Boolean).join('\n\n'), parts)
    } else if (item.role === 'assistant') {
      const actions = item.toolCalls?.slice(-12).map(t =>
        [t.name, t.status, (t.resultSummary || t.error || '').slice(0, 240)].filter(Boolean).join(' ')).join('\n')
      append('assistant', [content, buildOfficeWorkingCopyContext(item), buildGeneratedImageContext(item),
        actions && '[Tool activity]\n' + actions].filter(Boolean).join('\n\n'))
    } else if (item.role === 'image_result' && item.images?.length) {
      const tag = item.iterationRound ? ' (Iteration Round ' + item.iterationRound + ')' : ''
      const text = '[Generated image' + tag + ' in timeline with prompt: "' +
        omitEmbeddedMedia(item.imageParams?.prompt || item.content) + '"]\n' + buildGeneratedImageContext(item)
      const first = item.images.find(img => img.receipt?.stage === 'final') ?? item.images[0]
      append('user', text, await imageParts([first], item))
    }
  }
  const profile = resolveModelProfile(model, settings.modelProfiles)
  const effort = (options.reasoningEffort ?? settings.reasoningEffort ?? '').trim()
  const tools = (responses ? getResponsesApiTools : getChatCompletionsTools)(mode, {
    enableAdobeTools: options.enableAdobeTools === true && settings.enableAdobeTools,
    enableOfficeTools: settings.enableOfficeTools === true,
    allowSubAgents: options.allowSubAgents ?? true, mcpTools: options.mcpTools
  })
  const common = {
    protocol, contextLimit: getModelContextLimit(model, settings.modelProfiles), offloaded,
    contextCheckpointId: active[0]?.compactionSummary ? active[0].id : undefined
  }
  if (protocol === 'gemini') {
    return { ...common, url: geminiEndpoint(baseUrl, model, true),
      ...prepareGeminiTurn(messages, tools, profile, effort, currentUserIndex) }
  }
  const fields: Data = responses ? {} : { stream_options: { include_usage: true } }
  if (profile.maxOutputTokens > 0) fields[responses ? 'max_output_tokens' : 'max_completion_tokens'] = profile.maxOutputTokens
  if (profile.supportsReasoning && effort && effort !== 'off') {
    if (responses) fields.reasoning = { effort, summary: 'auto' }
    else fields.reasoning_effort = effort
  }
  return { ...common, url: baseUrl + (responses ? '/responses' : '/chat/completions'),
    initialInput: messages, currentUserIndex: currentUserIndex ?? messages.length, tools, requestFields: fields }
}
