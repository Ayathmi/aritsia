/**
 * Platform-agnostic OpenAI / Multi-Provider Text & Image client for Android WebView,
 * routed through Kotlin OkHttp 4 (zero WebView CORS issues, native SSE streaming & multipart uploads).
 */
import type {
  ApiEndpointConfig,
  AppSettings,
  AttachmentItem,
  ControlMode,
  GeneratedImageItem,
  ImageGenEvent,
  ImageGenerationParams,
  IterationGoal,
  TextStreamEvent,
  TimelineItem,
  TokenUsageInfo,
  TraceEvent
} from '@shared/types'
import {
  filterImageModels,
  filterTextModels,
  normalizeBaseUrl,
  OFFICIAL_OPENAI_BASE_URL,
  resolveModelProfile
} from '@shared/models'
import {
  buildModeSystemInstruction,
  getChatCompletionsTools,
  getResponsesApiTools
} from '@shared/agent-tools'
import {
  extractGeminiBlockReason,
  extractRawImageCandidates,
  isGeminiApiUrlOrKey,
  parseBase64ImageData,
  parseImageSseEvent,
  sizeToGeminiImageConfig,
  stripGeminiModelPrefix,
  supportsGptImageStreaming
} from '@shared/image-response'
import {
  buildOfficeAttachmentContextText,
  buildTranscriptForCompaction,
  COMPACTION_SYSTEM_PROMPT,
  computeStepUsageMetrics,
  estimateTimelineTokens,
  getActiveContextSlice,
  heuristicFallbackSummary,
  isLocalOnlyAttachment,
  pruneHistoryForPrompt,
  resolveEffectiveImageConfig,
  resolveEffectiveTextConfig,
  sleepAbortable,
  withAutoRetry
} from './pure-engine'
import { basename, guessImageMimeType, joinPath } from './path-utils'
import { buildOfficeWorkingCopyContext } from './office-tools'
import { invokeNative, onNativeEvent, type NativeHttpResponse, type NativeSsePayload } from './native-protocol'

const ART_SYSTEM_PROMPT = `You are Aritsia, a professional game art AI co-pilot embedded in a mobile & tablet art studio client.
Help artists analyze PSD layers, sketches, color palettes, lighting, anatomy, silhouette, materials, and game-ready compositions.
When drafting prompts for image generation models (such as GPT-Image, Doubao Seedream, Bailian Wan, or SCNet models), provide clear, detailed, well-structured visual prompts (subject, pose, framing, lighting, palette, rendering style, clean edges/transparency when requested) so the artist or automated tools can execute them directly.`

function parseHttpErrorText(status: number, text: string): string {
  if (!text) return `HTTP ${status}`
  try {
    const json = JSON.parse(text) as { error?: { message?: string }; message?: string }
    if (json?.error?.message) return `${status}: ${json.error.message}`
    if (json?.message) return `${status}: ${json.message}`
  } catch {
    // raw text
  }
  return `HTTP ${status}: ${text.slice(0, 400)}`
}

async function fileToDataUri(filePath: string): Promise<string> {
  const b64 = await invokeNative<string>('fs.readBase64', { path: filePath })
  const mime = guessImageMimeType(filePath)
  return `data:${mime};base64,${b64}`
}

async function saveBase64ImageNative(
  b64: string,
  destDir: string,
  prefix = 'gen',
  fallbackMime?: string
): Promise<string> {
  const parsed = parseBase64ImageData(b64, fallbackMime)
  const filePath = joinPath(
    destDir,
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${parsed.ext}`
  )
  await invokeNative('fs.writeBase64', { path: filePath, base64: parsed.base64 })
  return filePath
}

async function downloadImageNative(
  url: string,
  destDir: string,
  requestId: string
): Promise<string> {
  const filePath = joinPath(
    destDir,
    `gen_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.png`
  )
  const res = await invokeNative<{ path: string }>('http.downloadFile', {
    requestId,
    url,
    destPath: filePath
  })
  return res.path || filePath
}

async function getSendableAttachmentPathsNative(attachments?: AttachmentItem[]): Promise<string[]> {
  if (!attachments || attachments.length === 0) return []
  const out: string[] = []
  for (const att of attachments) {
    if (isLocalOnlyAttachment(att)) continue
    const p = att.selection?.extractedPath || att.path
    if (p && (await invokeNative<boolean>('fs.exists', { path: p }))) {
      out.push(p)
    }
  }
  return out
}

async function collectValidAttachmentDataUrisNative(
  attachments?: AttachmentItem[]
): Promise<string[]> {
  const uris: string[] = []
  for (const att of attachments || []) {
    if (isLocalOnlyAttachment(att)) continue
    const p =
      att.selection?.submissionMode === 'inpaint_mask'
        ? att.path
        : att.selection?.extractedPath || att.path
    if (p && (await invokeNative<boolean>('fs.exists', { path: p }))) {
      uris.push(await fileToDataUri(p))
    }
  }
  return uris
}

export async function fetchModelsNative(
  config: ApiEndpointConfig,
  fallbackBaseUrl: string = OFFICIAL_OPENAI_BASE_URL
): Promise<{ all: string[]; textModels: string[]; imageModels: string[] }> {
  const baseUrl = normalizeBaseUrl(config.useCustomBaseUrl, config.customBaseUrl, fallbackBaseUrl)
  const key = config.apiKey.trim()
  if (!key) throw new Error('API key is empty')

  const isGemini = isGeminiApiUrlOrKey(baseUrl, key)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (isGemini) {
    headers['x-goog-api-key'] = key
  } else {
    headers.Authorization = `Bearer ${key}`
  }

  const res = await invokeNative<NativeHttpResponse>('http.request', {
    requestId: `models_${Date.now()}`,
    url: `${baseUrl}/models`,
    method: 'GET',
    headers
  })

  if (!res.ok) {
    throw new Error(parseHttpErrorText(res.status, res.text || res.error || ''))
  }

  const json = JSON.parse(res.text || '{}') as {
    data?: Array<{ id?: string; model?: string } | string>
    models?: Array<{ id?: string; name?: string } | string>
  }
  const rawList = Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.models)
      ? json.models
      : Array.isArray(json)
        ? (json as unknown[])
        : []
  const all = rawList
    .map((m) => {
      if (typeof m === 'string') return stripGeminiModelPrefix(m)
      if (m && typeof m === 'object') {
        const obj = m as Record<string, unknown>
        return stripGeminiModelPrefix(String(obj.id || obj.model || obj.name || ''))
      }
      return ''
    })
    .filter(Boolean)

  return {
    all,
    textModels: filterTextModels(all),
    imageModels: filterImageModels(all)
  }
}

export async function runContextCompactionNative(params: {
  settings: AppSettings
  providerId?: string
  model: string
  items: TimelineItem[]
  tailKeepCount?: number
  requestId?: string
}): Promise<{
  beforeItemId: string
  compactedCount: number
  estimatedSavedTokens: number
  summary: string
} | null> {
  const active = getActiveContextSlice(params.items)
  const tailKeep = Math.max(2, params.tailKeepCount ?? 4)
  if (active.length <= tailKeep) return null

  const splitIdx = active.length - tailKeep
  const olderItems = active.slice(0, splitIdx)
  const beforeItemId = active[splitIdx].id
  const beforeTokens = estimateTimelineTokens(olderItems)
  const transcript = buildTranscriptForCompaction(olderItems)
  const cfg = resolveEffectiveTextConfig(params.settings, params.providerId)

  let summary = ''
  if (cfg.apiKey && params.model) {
    try {
      const reqId = params.requestId || `cmp_${Date.now()}`
      if (cfg.apiType === 'responses') {
        const res = await invokeNative<NativeHttpResponse>('http.request', {
          requestId: reqId,
          url: `${cfg.baseUrl}/responses`,
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: params.model,
            input: [
              {
                role: 'developer',
                content: [{ type: 'input_text', text: COMPACTION_SYSTEM_PROMPT }]
              },
              {
                role: 'user',
                content: [
                  {
                    type: 'input_text',
                    text: `Compact the following conversation history:\n\n${transcript}`
                  }
                ]
              }
            ],
            max_output_tokens: 2048
          })
        })
        if (res.ok && res.text) {
          const json = JSON.parse(res.text) as Record<string, unknown>
          if (typeof json.output_text === 'string' && json.output_text.trim()) {
            summary = json.output_text.trim()
          } else if (Array.isArray(json.output)) {
            const texts: string[] = []
            for (const o of json.output as Array<Record<string, unknown>>) {
              if (Array.isArray(o.content)) {
                for (const c of o.content as Array<Record<string, unknown>>) {
                  if (typeof c.text === 'string') texts.push(c.text)
                }
              }
            }
            summary = texts.join('\n').trim()
          }
        }
      } else {
        const res = await invokeNative<NativeHttpResponse>('http.request', {
          requestId: reqId,
          url: `${cfg.baseUrl}/chat/completions`,
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: params.model,
            messages: [
              { role: 'system', content: COMPACTION_SYSTEM_PROMPT },
              {
                role: 'user',
                content: `Compact the following conversation history:\n\n${transcript}`
              }
            ],
            max_completion_tokens: 2048
          })
        })
        if (res.ok && res.text) {
          const json = JSON.parse(res.text) as {
            choices?: Array<{ message?: { content?: string } }>
          }
          summary = (json.choices?.[0]?.message?.content || '').trim()
        }
      }
    } catch {
      // fallback heuristic below
    }
  }

  if (!summary) {
    summary = heuristicFallbackSummary(olderItems)
  }

  const afterTokens = Math.ceil(summary.length / 3.2)
  return {
    beforeItemId,
    compactedCount: olderItems.length,
    estimatedSavedTokens: Math.max(0, beforeTokens - afterTokens),
    summary
  }
}

export type NativeToolCallExecutor = (
  callId: string,
  name: string,
  rawArgs: string
) => Promise<{ ok: boolean; summary: string; payload: Record<string, unknown> }>

export interface NativeStreamTextParams {
  requestId: string
  sessionId: string
  agentId?: string
  itemId: string
  settings: AppSettings
  providerId?: string
  model: string
  reasoningEffort?: string
  controlMode?: ControlMode
  allowSubAgents?: boolean
  systemPromptOverride?: string
  activeGoal?: IterationGoal | null
  history: TimelineItem[]
  generatedDir: string
  signal: AbortSignal
  emit: (ev: TextStreamEvent) => void
  onTrace?: (ev: TraceEvent) => void
  executeTool?: NativeToolCallExecutor
}

export interface NativeStreamTextOutcome {
  text: string
  reasoning: string
  responseId?: string
  usage: TokenUsageInfo
  inlineImages: GeneratedImageItem[]
}

async function streamSseViaNative(
  req: {
    requestId: string
    url: string
    headers: Record<string, string>
    body?: string
    multipart?: {
      fields: Record<string, string>
      files: Array<{ field: string; filePath: string; fileName: string; mimeType: string }>
    }
  },
  signal: AbortSignal,
  onEvent: (ev: { event?: string; data: string }) => void
): Promise<{
  status: number
  ok: boolean
  errorText?: string
  isJsonFallback?: boolean
  text?: string
}> {
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const onAbort = () => {
    void invokeNative('http.abort', { requestId: req.requestId }).catch(() => {})
  }
  signal.addEventListener('abort', onAbort, { once: true })

  const off = onNativeEvent<NativeSsePayload>('http:sse', (payload) => {
    if (payload && payload.requestId === req.requestId) {
      onEvent({ event: payload.event, data: payload.data })
    }
  })

  try {
    const res = await invokeNative<{
      status: number
      ok: boolean
      errorText?: string
      isJsonFallback?: boolean
      text?: string
    }>('http.streamSse', {
      requestId: req.requestId,
      url: req.url,
      method: 'POST',
      headers: req.headers,
      ...(req.multipart ? { multipart: req.multipart } : { body: req.body ?? '' })
    })
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    return res
  } finally {
    off()
    signal.removeEventListener('abort', onAbort)
  }
}

export async function runTextStreamNativeWithRetry(
  params: NativeStreamTextParams
): Promise<NativeStreamTextOutcome> {
  const cfg = resolveEffectiveTextConfig(params.settings, params.providerId)
  if (!cfg.apiKey) throw new Error('Text API key is not configured')

  const emitWrapped = (ev: TextStreamEvent) =>
    params.emit({ ...ev, agentId: ev.agentId ?? params.agentId })
  const wrapped: NativeStreamTextParams = { ...params, emit: emitWrapped }

  const { result } = await withAutoRetry(
    async () => {
      if (cfg.apiType === 'responses') {
        return await executeResponsesNative(wrapped, cfg.baseUrl, cfg.apiKey)
      }
      return await executeChatCompletionsNative(wrapped, cfg.baseUrl, cfg.apiKey)
    },
    {
      signal: params.signal,
      onRetry: (attempt, delayMs, error) => {
        emitWrapped({
          requestId: params.requestId,
          sessionId: params.sessionId,
          itemId: params.itemId,
          type: 'retry',
          retryAttempt: attempt,
          retryDelayMs: delayMs,
          error: error.message
        })
      }
    }
  )
  return result
}

async function executeResponsesNative(
  params: NativeStreamTextParams,
  baseUrl: string,
  apiKey: string
): Promise<NativeStreamTextOutcome> {
  const mode: ControlMode = params.controlMode || 'read_only'
  const basePrompt = params.systemPromptOverride || ART_SYSTEM_PROMPT
  const systemText = `${basePrompt}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`
  const traceAgentId = params.agentId || params.sessionId

  const inputMessages: Array<Record<string, unknown>> = [
    { role: 'developer', content: [{ type: 'input_text', text: systemText }] }
  ]

  const prunedHistory = pruneHistoryForPrompt(params.history)
  for (const item of prunedHistory) {
    if (item.compactionSummary?.summary) {
      inputMessages.push({
        role: 'developer',
        content: [
          {
            type: 'input_text',
            text: `[Compacted Earlier Conversation Summary]\n${item.compactionSummary.summary}`
          }
        ]
      })
      continue
    }
    if (item.role === 'system' && item.content.trim()) {
      inputMessages.push({
        role: 'developer',
        content: [{ type: 'input_text', text: item.content }]
      })
    } else if (item.role === 'user' && item.mode === 'text') {
      const content: Array<Record<string, unknown>> = []
      const officeContext = buildOfficeAttachmentContextText(item.attachments)
      const combinedText = [item.content.trim(), officeContext].filter(Boolean).join('\n\n')
      if (combinedText) content.push({ type: 'input_text', text: combinedText })
      for (const imgPath of await getSendableAttachmentPathsNative(item.attachments)) {
        content.push({
          type: 'input_image',
          image_url: await fileToDataUri(imgPath),
          detail: 'auto'
        })
      }
      if (content.length > 0) inputMessages.push({ role: 'user', content })
    } else if (item.role === 'assistant') {
      const text = [item.content.trim(), buildOfficeWorkingCopyContext(item)].filter(Boolean).join('\n\n')
      if (text) inputMessages.push({
        role: 'assistant',
        content: [{ type: 'output_text', text }]
      })
    } else if (item.role === 'image_result' && item.images && item.images.length > 0) {
      const roundTag = item.iterationRound ? ` (Iteration Round ${item.iterationRound})` : ''
      const content: Array<Record<string, unknown>> = [
        {
          type: 'input_text',
          text: `[Generated image${roundTag} in timeline with prompt: "${item.imageParams?.prompt || item.content}"]`
        }
      ]
      const firstImg = item.images[0]
      if (firstImg?.path && (await invokeNative<boolean>('fs.exists', { path: firstImg.path }))) {
        content.push({
          type: 'input_image',
          image_url: await fileToDataUri(firstImg.path),
          detail: 'auto'
        })
      }
      inputMessages.push({ role: 'user', content })
    }
  }

  const profile = resolveModelProfile(params.model, params.settings.modelProfiles)
  const effectiveEffort = (params.reasoningEffort ?? params.settings.reasoningEffort ?? '').trim()
  const tools = getResponsesApiTools(mode, {
    enableAdobeTools: false,
    enableOfficeTools: params.settings.enableOfficeTools === true,
    allowSubAgents: params.allowSubAgents ?? true
  })

  params.emit({
    requestId: params.requestId,
    sessionId: params.sessionId,
    itemId: params.itemId,
    type: 'start'
  })

  const fallbackInputTokens = estimateTimelineTokens(prunedHistory)
  let fullText = ''
  let fullReasoning = ''
  let responseId: string | undefined
  const inlineImages: GeneratedImageItem[] = []
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalReasoningTokens = 0
  let activeOutputDurationMs = 0

  const buildCurrentUsage = (): TokenUsageInfo =>
    computeStepUsageMetrics({
      serverInputTokens: totalInputTokens,
      fallbackInputTokens,
      serverOutputTokens: totalOutputTokens,
      serverReasoningTokens: totalReasoningTokens,
      fullReasoningChars: fullReasoning.length,
      fullTextChars: fullText.length,
      activeOutputDurationMs
    })

  const emitStepUsage = (): TokenUsageInfo => {
    const u = buildCurrentUsage()
    params.emit({
      requestId: params.requestId,
      sessionId: params.sessionId,
      itemId: params.itemId,
      type: 'usage',
      usage: u,
      tokensPerSecond: u.tokensPerSecond
    })
    return u
  }

  const MAX_TOOL_ROUNDS = 10
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const body: Record<string, unknown> = {
      model: params.model,
      input: inputMessages,
      stream: true
    }
    if (tools.length > 0) body.tools = tools
    if (profile.maxOutputTokens > 0) body.max_output_tokens = profile.maxOutputTokens
    if (profile.supportsReasoning && effectiveEffort && effectiveEffort !== 'off') {
      body.reasoning = { effort: effectiveEffort, summary: 'auto' }
    }

    let reasoningOpen = false
    let reasoningSpanStart: number | null = null
    let reasoningActiveCursor: number | null = null
    let reasoningSpanText = ''
    let reasoningStepChars = 0
    let outputSpanStart: number | null = null
    let outputActiveCursor: number | null = null
    let outputSpanText = ''
    let streamError: string | null = null

    const flushReasoningSpan = (emitUsageNow = true) => {
      const now = Date.now()
      if (reasoningActiveCursor !== null) {
        activeOutputDurationMs += Math.max(1, now - reasoningActiveCursor)
        reasoningActiveCursor = null
      }
      if (reasoningSpanStart !== null) {
        params.onTrace?.({
          id: `tr_thk_${now}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: traceAgentId,
          phase: 'thinking',
          startAt: reasoningSpanStart,
          endAt: Math.max(reasoningSpanStart + 50, now),
          label: `Thinking (${params.model})`,
          detail: reasoningSpanText.trim().slice(0, 16_000) || undefined
        })
        reasoningSpanStart = null
        reasoningSpanText = ''
        reasoningStepChars = 0
        if (emitUsageNow) emitStepUsage()
      }
    }

    const flushOutputSpan = (emitUsageNow = true) => {
      const now = Date.now()
      if (outputActiveCursor !== null) {
        activeOutputDurationMs += Math.max(1, now - outputActiveCursor)
        outputActiveCursor = null
      }
      if (outputSpanStart !== null) {
        params.onTrace?.({
          id: `tr_out_${now}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: traceAgentId,
          phase: 'output',
          startAt: outputSpanStart,
          endAt: Math.max(outputSpanStart + 50, now),
          label: `Output (${params.model})`,
          detail: outputSpanText.trim().slice(0, 16_000) || undefined
        })
        outputSpanStart = null
        outputSpanText = ''
        if (emitUsageNow) emitStepUsage()
      }
    }

    const fnCallByItemId = new Map<string, { call_id: string; name: string; arguments: string }>()
    const completedFnCalls: Array<{ call_id: string; name: string; arguments: string }> = []
    const pendingInlineSaves: Array<Promise<void>> = []

    const handleSse = (sse: { event?: string; data: string }) => {
      if (sse.data === '[DONE]') return
      let ev: Record<string, unknown>
      try {
        ev = JSON.parse(sse.data)
      } catch {
        return
      }
      const evType = String(ev.type || sse.event || '')

      if (evType === 'response.created') {
        const resp = ev.response as Record<string, unknown> | undefined
        if (resp?.id) responseId = String(resp.id)
      } else if (evType === 'response.output_item.added') {
        const item = ev.item as Record<string, unknown> | undefined
        if (item?.type === 'reasoning') {
          flushOutputSpan()
          reasoningOpen = true
          if (reasoningSpanStart === null) reasoningSpanStart = Date.now()
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_start'
          })
        } else if (item?.type === 'function_call') {
          const itemIdKey = String(item.id || item.call_id || `fc_${fnCallByItemId.size}`)
          fnCallByItemId.set(itemIdKey, {
            call_id: String(item.call_id || itemIdKey),
            name: String(item.name || ''),
            arguments: String(item.arguments || '')
          })
        }
      } else if (evType === 'response.function_call_arguments.delta') {
        const entry = fnCallByItemId.get(String(ev.item_id || ''))
        if (entry && typeof ev.delta === 'string') entry.arguments += ev.delta
      } else if (evType === 'response.function_call_arguments.done') {
        const entry = fnCallByItemId.get(String(ev.item_id || ''))
        if (entry && typeof ev.arguments === 'string') entry.arguments = ev.arguments
      } else if (
        evType === 'response.reasoning_summary_text.delta' ||
        evType === 'response.reasoning_text.delta'
      ) {
        if (!reasoningOpen) {
          flushOutputSpan()
          reasoningOpen = true
          if (reasoningSpanStart === null) reasoningSpanStart = Date.now()
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_start'
          })
        }
        const delta = String(ev.delta || '')
        if (delta) {
          const now = Date.now()
          if (reasoningActiveCursor === null) reasoningActiveCursor = now
          fullReasoning += delta
          reasoningSpanText += delta
          reasoningStepChars += delta.length
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_delta',
            delta
          })
          if (delta.includes('\n\n') && reasoningStepChars >= 60) {
            activeOutputDurationMs += Math.max(1, now - reasoningActiveCursor)
            reasoningActiveCursor = now
            reasoningStepChars = 0
            emitStepUsage()
          }
        }
      } else if (
        evType === 'response.reasoning_summary_part.done' ||
        evType === 'response.reasoning_summary_text.done'
      ) {
        if (reasoningOpen) {
          reasoningOpen = false
          flushReasoningSpan()
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_done'
          })
        }
      } else if (evType === 'response.output_item.done') {
        const item = ev.item as Record<string, unknown> | undefined
        if (item?.type === 'reasoning' && reasoningOpen) {
          reasoningOpen = false
          flushReasoningSpan()
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_done'
          })
        } else if (item?.type === 'function_call') {
          const itemIdKey = String(item.id || item.call_id || '')
          const cached = fnCallByItemId.get(itemIdKey)
          completedFnCalls.push({
            call_id: String(item.call_id || cached?.call_id || itemIdKey),
            name: String(item.name || cached?.name || ''),
            arguments: String(item.arguments || cached?.arguments || '{}')
          })
        } else if (item?.type === 'image_generation_call' && typeof item.result === 'string') {
          const b64 = item.result
          const rev = item.revised_prompt ? String(item.revised_prompt) : undefined
          pendingInlineSaves.push(
            saveBase64ImageNative(b64, params.generatedDir, 'resp_img').then((saved) => {
              const imgEntry: GeneratedImageItem = {
                id: `img_${Date.now()}_${inlineImages.length}`,
                path: saved,
                revisedPrompt: rev
              }
              inlineImages.push(imgEntry)
              params.emit({
                requestId: params.requestId,
                sessionId: params.sessionId,
                itemId: params.itemId,
                type: 'inline_image',
                imagePath: saved,
                revisedPrompt: rev
              })
            })
          )
        }
      } else if (evType === 'response.output_text.delta' || evType === 'response.text.delta') {
        if (reasoningOpen) {
          reasoningOpen = false
          flushReasoningSpan()
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_done'
          })
        }
        const delta = String(ev.delta || '')
        if (delta) {
          const now = Date.now()
          if (outputSpanStart === null) outputSpanStart = now
          if (outputActiveCursor === null) outputActiveCursor = now
          fullText += delta
          outputSpanText += delta
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'text_delta',
            delta
          })
        }
      } else if (evType === 'response.completed') {
        const resp = (ev.response || {}) as Record<string, unknown>
        if (resp.id) responseId = String(resp.id)
        const u = (resp.usage || {}) as Record<string, unknown>
        const outDetails = (u.output_tokens_details || {}) as Record<string, unknown>
        totalInputTokens = Math.max(totalInputTokens, Number(u.input_tokens || 0))
        totalOutputTokens += Number(u.output_tokens || 0)
        totalReasoningTokens += Number(outDetails.reasoning_tokens || 0)
      } else if (evType === 'response.failed' || evType === 'error') {
        const errObj = (ev.error ||
          (ev.response as Record<string, unknown> | undefined)?.error ||
          {}) as Record<string, unknown>
        streamError = String(errObj.message || 'OpenAI Responses stream failed')
      }
    }

    try {
      const roundReqId = `${params.requestId}_r${round}`
      let res = await streamSseViaNative(
        {
          requestId: roundReqId,
          url: `${baseUrl}/responses`,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(body)
        },
        params.signal,
        handleSse
      )

      if (!res.ok && res.status === 400 && body.reasoning) {
        const errLower = (res.errorText || '').toLowerCase()
        if (errLower.includes('summary') || errLower.includes('reasoning')) {
          delete body.reasoning
          res = await streamSseViaNative(
            {
              requestId: `${roundReqId}_nr`,
              url: `${baseUrl}/responses`,
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify(body)
            },
            params.signal,
            handleSse
          )
        }
      }

      if (pendingInlineSaves.length > 0) await Promise.all(pendingInlineSaves)
      if (!res.ok) throw new Error(parseHttpErrorText(res.status, res.errorText || ''))
      if (streamError) throw new Error(streamError)
    } catch (err) {
      flushReasoningSpan(false)
      flushOutputSpan(false)
      const partial = emitStepUsage()
      ;(err as Error & { partialUsage?: TokenUsageInfo }).partialUsage = partial
      throw err
    }

    if (reasoningOpen) {
      flushReasoningSpan(false)
      params.emit({
        requestId: params.requestId,
        sessionId: params.sessionId,
        itemId: params.itemId,
        type: 'reasoning_done'
      })
    }
    flushOutputSpan(false)
    emitStepUsage()

    if (completedFnCalls.length === 0 || !params.executeTool) break

    for (const fc of completedFnCalls) {
      const toolOut = await params.executeTool(fc.call_id, fc.name, fc.arguments)
      inputMessages.push({
        type: 'function_call',
        call_id: fc.call_id,
        name: fc.name,
        arguments: fc.arguments
      })
      inputMessages.push({
        type: 'function_call_output',
        call_id: fc.call_id,
        output: JSON.stringify(toolOut.payload)
      })
    }

    if (fullText.length > 0 && !fullText.endsWith('\n')) {
      fullText += '\n\n'
      params.emit({
        requestId: params.requestId,
        sessionId: params.sessionId,
        itemId: params.itemId,
        type: 'text_delta',
        delta: '\n\n'
      })
    }
  }

  return {
    text: fullText,
    reasoning: fullReasoning,
    responseId,
    usage: buildCurrentUsage(),
    inlineImages
  }
}

async function executeChatCompletionsNative(
  params: NativeStreamTextParams,
  baseUrl: string,
  apiKey: string
): Promise<NativeStreamTextOutcome> {
  const mode: ControlMode = params.controlMode || 'read_only'
  const basePrompt = params.systemPromptOverride || ART_SYSTEM_PROMPT
  const systemText = `${basePrompt}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`
  const traceAgentId = params.agentId || params.sessionId

  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: systemText }]
  const prunedHistory = pruneHistoryForPrompt(params.history)

  for (const item of prunedHistory) {
    if (item.compactionSummary?.summary) {
      messages.push({
        role: 'system',
        content: `[Compacted Earlier Conversation Summary]\n${item.compactionSummary.summary}`
      })
      continue
    }
    if (item.role === 'system' && item.content.trim()) {
      messages.push({ role: 'system', content: item.content })
    } else if (item.role === 'user' && item.mode === 'text') {
      const imgPaths = await getSendableAttachmentPathsNative(item.attachments)
      const officeContext = buildOfficeAttachmentContextText(item.attachments)
      const combinedText = [item.content.trim(), officeContext].filter(Boolean).join('\n\n')
      if (imgPaths.length === 0) {
        if (combinedText) messages.push({ role: 'user', content: combinedText })
      } else {
        const parts: Array<Record<string, unknown>> = []
        if (combinedText) parts.push({ type: 'text', text: combinedText })
        for (const p of imgPaths) {
          parts.push({
            type: 'image_url',
            image_url: { url: await fileToDataUri(p), detail: 'auto' }
          })
        }
        messages.push({ role: 'user', content: parts })
      }
    } else if (item.role === 'assistant') {
      const text = [item.content.trim(), buildOfficeWorkingCopyContext(item)].filter(Boolean).join('\n\n')
      if (text) messages.push({ role: 'assistant', content: text })
    } else if (item.role === 'image_result' && item.images && item.images.length > 0) {
      const roundTag = item.iterationRound ? ` (Iteration Round ${item.iterationRound})` : ''
      const parts: Array<Record<string, unknown>> = [
        {
          type: 'text',
          text: `[Generated image${roundTag} in timeline with prompt: "${item.imageParams?.prompt || item.content}"]`
        }
      ]
      const firstImg = item.images[0]
      if (firstImg?.path && (await invokeNative<boolean>('fs.exists', { path: firstImg.path }))) {
        parts.push({
          type: 'image_url',
          image_url: { url: await fileToDataUri(firstImg.path), detail: 'auto' }
        })
      }
      messages.push({ role: 'user', content: parts })
    }
  }

  const profile = resolveModelProfile(params.model, params.settings.modelProfiles)
  const effectiveEffort = (params.reasoningEffort ?? params.settings.reasoningEffort ?? '').trim()
  const tools = getChatCompletionsTools(mode, {
    enableAdobeTools: false,
    enableOfficeTools: params.settings.enableOfficeTools === true,
    allowSubAgents: params.allowSubAgents ?? true
  })

  params.emit({
    requestId: params.requestId,
    sessionId: params.sessionId,
    itemId: params.itemId,
    type: 'start'
  })

  const fallbackInputTokens = estimateTimelineTokens(prunedHistory)
  let fullText = ''
  let fullReasoning = ''
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalReasoningTokens = 0
  let activeOutputDurationMs = 0

  const buildCurrentUsage = (): TokenUsageInfo =>
    computeStepUsageMetrics({
      serverInputTokens: totalInputTokens,
      fallbackInputTokens,
      serverOutputTokens: totalOutputTokens,
      serverReasoningTokens: totalReasoningTokens,
      fullReasoningChars: fullReasoning.length,
      fullTextChars: fullText.length,
      activeOutputDurationMs
    })

  const emitStepUsage = (): TokenUsageInfo => {
    const u = buildCurrentUsage()
    params.emit({
      requestId: params.requestId,
      sessionId: params.sessionId,
      itemId: params.itemId,
      type: 'usage',
      usage: u,
      tokensPerSecond: u.tokensPerSecond
    })
    return u
  }

  const MAX_TOOL_ROUNDS = 10
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const body: Record<string, unknown> = {
      model: params.model,
      messages,
      stream: true,
      stream_options: { include_usage: true }
    }
    if (tools.length > 0) body.tools = tools
    if (profile.maxOutputTokens > 0) body.max_completion_tokens = profile.maxOutputTokens
    if (profile.supportsReasoning && effectiveEffort && effectiveEffort !== 'off') {
      body.reasoning_effort = effectiveEffort
    }

    let reasoningOpen = false
    let reasoningSpanStart: number | null = null
    let reasoningActiveCursor: number | null = null
    let reasoningSpanText = ''
    let reasoningStepChars = 0
    let outputSpanStart: number | null = null
    let outputActiveCursor: number | null = null
    let outputSpanText = ''
    let roundText = ''

    const flushReasoningSpan = (emitUsageNow = true) => {
      const now = Date.now()
      if (reasoningActiveCursor !== null) {
        activeOutputDurationMs += Math.max(1, now - reasoningActiveCursor)
        reasoningActiveCursor = null
      }
      if (reasoningSpanStart !== null) {
        params.onTrace?.({
          id: `tr_thk_${now}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: traceAgentId,
          phase: 'thinking',
          startAt: reasoningSpanStart,
          endAt: Math.max(reasoningSpanStart + 50, now),
          label: `Thinking (${params.model})`,
          detail: reasoningSpanText.trim().slice(0, 16_000) || undefined
        })
        reasoningSpanStart = null
        reasoningSpanText = ''
        reasoningStepChars = 0
        if (emitUsageNow) emitStepUsage()
      }
    }

    const flushOutputSpan = (emitUsageNow = true) => {
      const now = Date.now()
      if (outputActiveCursor !== null) {
        activeOutputDurationMs += Math.max(1, now - outputActiveCursor)
        outputActiveCursor = null
      }
      if (outputSpanStart !== null) {
        params.onTrace?.({
          id: `tr_out_${now}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'span',
          agentId: traceAgentId,
          phase: 'output',
          startAt: outputSpanStart,
          endAt: Math.max(outputSpanStart + 50, now),
          label: `Output (${params.model})`,
          detail: outputSpanText.trim().slice(0, 16_000) || undefined
        })
        outputSpanStart = null
        outputSpanText = ''
        if (emitUsageNow) emitStepUsage()
      }
    }

    const toolCallsByIdx = new Map<
      number,
      { id: string; type: 'function'; function: { name: string; arguments: string } }
    >()

    const handleSse = (sse: { event?: string; data: string }) => {
      if (sse.data === '[DONE]') return
      let chunk: Record<string, unknown>
      try {
        chunk = JSON.parse(sse.data)
      } catch {
        return
      }
      const choices = (chunk.choices || []) as Array<Record<string, unknown>>
      const delta = (choices[0]?.delta || {}) as Record<string, unknown>

      const reasoningDelta = String(delta.reasoning_content || delta.reasoning || '')
      if (reasoningDelta) {
        if (!reasoningOpen) {
          flushOutputSpan()
          reasoningOpen = true
          if (reasoningSpanStart === null) reasoningSpanStart = Date.now()
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_start'
          })
        }
        const now = Date.now()
        if (reasoningActiveCursor === null) reasoningActiveCursor = now
        fullReasoning += reasoningDelta
        reasoningSpanText += reasoningDelta
        reasoningStepChars += reasoningDelta.length
        params.emit({
          requestId: params.requestId,
          sessionId: params.sessionId,
          itemId: params.itemId,
          type: 'reasoning_delta',
          delta: reasoningDelta
        })
        if (reasoningDelta.includes('\n\n') && reasoningStepChars >= 60) {
          activeOutputDurationMs += Math.max(1, now - reasoningActiveCursor)
          reasoningActiveCursor = now
          reasoningStepChars = 0
          emitStepUsage()
        }
      }

      const contentDelta = typeof delta.content === 'string' ? delta.content : ''
      if (contentDelta) {
        if (reasoningOpen) {
          reasoningOpen = false
          flushReasoningSpan()
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_done'
          })
        }
        const now = Date.now()
        if (outputSpanStart === null) outputSpanStart = now
        if (outputActiveCursor === null) outputActiveCursor = now
        roundText += contentDelta
        fullText += contentDelta
        outputSpanText += contentDelta
        params.emit({
          requestId: params.requestId,
          sessionId: params.sessionId,
          itemId: params.itemId,
          type: 'text_delta',
          delta: contentDelta
        })
      }

      const deltaTools = delta.tool_calls as Array<Record<string, unknown>> | undefined
      if (Array.isArray(deltaTools)) {
        for (const tc of deltaTools) {
          const idx = Number(tc.index ?? 0)
          const fn = (tc.function || {}) as Record<string, unknown>
          let existing = toolCallsByIdx.get(idx)
          if (!existing) {
            existing = {
              id: String(tc.id || `call_${round}_${idx}`),
              type: 'function',
              function: {
                name: String(fn.name || ''),
                arguments: String(fn.arguments || '')
              }
            }
            toolCallsByIdx.set(idx, existing)
          } else {
            if (tc.id) existing.id = String(tc.id)
            if (fn.name) existing.function.name += String(fn.name)
            if (fn.arguments) existing.function.arguments += String(fn.arguments)
          }
        }
      }

      if (chunk.usage && typeof chunk.usage === 'object') {
        const u = chunk.usage as Record<string, unknown>
        const compDetails = (u.completion_tokens_details || {}) as Record<string, unknown>
        totalInputTokens = Math.max(totalInputTokens, Number(u.prompt_tokens || 0))
        totalOutputTokens += Number(u.completion_tokens || 0)
        totalReasoningTokens += Number(compDetails.reasoning_tokens || 0)
      }
    }

    try {
      const res = await streamSseViaNative(
        {
          requestId: `${params.requestId}_r${round}`,
          url: `${baseUrl}/chat/completions`,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(body)
        },
        params.signal,
        handleSse
      )
      if (!res.ok) throw new Error(parseHttpErrorText(res.status, res.errorText || ''))
    } catch (err) {
      flushReasoningSpan(false)
      flushOutputSpan(false)
      const partial = emitStepUsage()
      ;(err as Error & { partialUsage?: TokenUsageInfo }).partialUsage = partial
      throw err
    }

    if (reasoningOpen) {
      flushReasoningSpan(false)
      params.emit({
        requestId: params.requestId,
        sessionId: params.sessionId,
        itemId: params.itemId,
        type: 'reasoning_done'
      })
    }
    flushOutputSpan(false)
    emitStepUsage()

    const completedToolCalls = Array.from(toolCallsByIdx.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)

    if (completedToolCalls.length === 0 || !params.executeTool) break

    messages.push({
      role: 'assistant',
      content: roundText || null,
      tool_calls: completedToolCalls
    })

    for (const tc of completedToolCalls) {
      const toolOut = await params.executeTool(tc.id, tc.function.name, tc.function.arguments)
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolOut.payload)
      })
    }

    if (fullText.length > 0 && !fullText.endsWith('\n')) {
      fullText += '\n\n'
      params.emit({
        requestId: params.requestId,
        sessionId: params.sessionId,
        itemId: params.itemId,
        type: 'text_delta',
        delta: '\n\n'
      })
    }
  }

  return {
    text: fullText,
    reasoning: fullReasoning,
    usage: buildCurrentUsage(),
    inlineImages: []
  }
}

// --- Multi-Provider Native Image Generation ---

export interface NativeGenerateImagesParams {
  requestId: string
  sessionId: string
  itemId: string
  settings: AppSettings
  providerId?: string
  params: ImageGenerationParams
  generatedDir: string
  signal: AbortSignal
  emit: (ev: ImageGenEvent) => void
}

async function extractImagesFromResponseNative(
  json: Record<string, unknown>,
  generatedDir: string,
  requestId: string
): Promise<GeneratedImageItem[]> {
  const candidates = extractRawImageCandidates(json)
  const saved: GeneratedImageItem[] = []
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]
    let savedPath: string | null = null
    if (c.b64) {
      savedPath = await saveBase64ImageNative(c.b64, generatedDir, 'gen', c.mimeType)
    } else if (c.url) {
      if (c.url.startsWith('data:')) {
        savedPath = await saveBase64ImageNative(c.url, generatedDir, 'gen', c.mimeType)
      } else {
        savedPath = await downloadImageNative(c.url, generatedDir, `${requestId}_dl_${i}`)
      }
    }
    if (savedPath) {
      saved.push({
        id: `img_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        path: savedPath,
        revisedPrompt: c.revisedPrompt
      })
    }
  }
  return saved
}

export async function runImageGenerationNativeWithRetry(
  req: NativeGenerateImagesParams
): Promise<GeneratedImageItem[]> {
  const cfg = resolveEffectiveImageConfig(req.settings, req.providerId)
  if (!cfg.apiKey) throw new Error('Image API key is not configured')

  req.emit({
    requestId: req.requestId,
    sessionId: req.sessionId,
    itemId: req.itemId,
    type: 'start'
  })

  const { result } = await withAutoRetry(
    async () => {
      switch (cfg.apiType) {
        case 'responses':
          return await executeResponsesImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'volcengine':
          return await executeVolcengineImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'bailian':
          return await executeBailianImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'scnet':
          return await executeScnetImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'gemini':
          return await executeGeminiImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'images':
        default:
          return await executeImagesApiNative(req, cfg.baseUrl, cfg.apiKey)
      }
    },
    {
      signal: req.signal,
      onRetry: (attempt, delayMs, error) => {
        req.emit({
          requestId: req.requestId,
          sessionId: req.sessionId,
          itemId: req.itemId,
          type: 'retry',
          retryAttempt: attempt,
          retryDelayMs: delayMs,
          error: error.message
        })
      }
    }
  )
  return result
}

async function executeImagesApiNative(
  req: NativeGenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const validAttachments: AttachmentItem[] = []
  for (const att of params.attachments || []) {
    if (isLocalOnlyAttachment(att)) continue
    const p =
      att.selection?.submissionMode === 'inpaint_mask'
        ? att.path
        : att.selection?.extractedPath || att.path
    if (p && (await invokeNative<boolean>('fs.exists', { path: p }))) {
      validAttachments.push(att)
    }
  }

  const wantStreaming = supportsGptImageStreaming(params.model)

  const buildMultipart = async (withStream: boolean) => {
    const fields: Record<string, string> = {
      model: params.model,
      prompt: params.prompt,
      n: String(Math.max(1, Math.min(10, params.n || 1)))
    }
    if (params.size && params.size !== 'auto') fields.size = params.size
    if (params.quality && params.quality !== 'auto') fields.quality = params.quality
    if (params.background && params.background !== 'auto') fields.background = params.background
    if (params.inputFidelity) fields.input_fidelity = params.inputFidelity
    if (wantStreaming) {
      fields.output_format = 'png'
      if (withStream) {
        fields.stream = 'true'
        fields.partial_images = '2'
      }
    }

    const files: Array<{ field: string; filePath: string; fileName: string; mimeType: string }> = []
    let maskPath: string | null = null
    for (const att of validAttachments) {
      const p =
        att.selection?.submissionMode === 'inpaint_mask'
          ? att.path
          : att.selection?.extractedPath || att.path
      files.push({
        field: validAttachments.length > 1 ? 'image[]' : 'image',
        filePath: p,
        fileName: basename(p),
        mimeType: guessImageMimeType(p)
      })
      if (
        !maskPath &&
        att.selection?.submissionMode === 'inpaint_mask' &&
        att.selection.inpaintMaskPath &&
        (await invokeNative<boolean>('fs.exists', { path: att.selection.inpaintMaskPath }))
      ) {
        maskPath = att.selection.inpaintMaskPath
      }
    }
    if (maskPath) {
      files.push({
        field: 'mask',
        filePath: maskPath,
        fileName: basename(maskPath),
        mimeType: 'image/png'
      })
    }
    return { fields, files }
  }

  const buildJsonBody = (withStream: boolean) => {
    const body: Record<string, unknown> = {
      model: params.model,
      prompt: params.prompt,
      n: Math.max(1, Math.min(10, params.n || 1))
    }
    if (params.size && params.size !== 'auto') body.size = params.size
    if (params.quality && params.quality !== 'auto') body.quality = params.quality
    if (params.background && params.background !== 'auto') body.background = params.background
    if (wantStreaming) {
      body.output_format = 'png'
      if (withStream) {
        body.stream = true
        body.partial_images = 2
      }
    }
    return JSON.stringify(body)
  }

  if (wantStreaming) {
    const streamResults: GeneratedImageItem[] = []
    const pendingSaves: Array<Promise<void>> = []
    let streamErr: string | null = null

    const sseRes = await streamSseViaNative(
      validAttachments.length === 0
        ? {
            requestId: `${req.requestId}_sse`,
            url: `${baseUrl}/images/generations`,
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json'
            },
            body: buildJsonBody(true)
          }
        : {
            requestId: `${req.requestId}_sse`,
            url: `${baseUrl}/images/edits`,
            headers: { Authorization: `Bearer ${apiKey}` },
            multipart: await buildMultipart(true)
          },
      signal,
      (sse) => {
        if (sse.data === '[DONE]') return
        let ev: Record<string, unknown>
        try {
          ev = JSON.parse(sse.data)
        } catch {
          return
        }
        const parsed = parseImageSseEvent(ev, sse.event)
        if (parsed.kind === 'error') {
          streamErr = parsed.message
        } else if (parsed.kind === 'partial') {
          pendingSaves.push(
            saveBase64ImageNative(parsed.b64, generatedDir, 'partial', parsed.mimeType).then(
              (partialPath) => {
                req.emit({
                  requestId: req.requestId,
                  sessionId: req.sessionId,
                  itemId: req.itemId,
                  type: 'partial_image',
                  imagePath: partialPath,
                  partialIndex: parsed.partialIndex
                })
              }
            )
          )
        } else if (parsed.kind === 'completed') {
          for (const c of parsed.candidates) {
            if (c.b64) {
              pendingSaves.push(
                saveBase64ImageNative(c.b64, generatedDir, 'gen', c.mimeType).then((savedPath) => {
                  streamResults.push({
                    id: `img_${Date.now()}_${streamResults.length}_${Math.random().toString(36).slice(2, 6)}`,
                    path: savedPath,
                    revisedPrompt: c.revisedPrompt
                  })
                })
              )
            } else if (c.url) {
              pendingSaves.push(
                downloadImageNative(c.url, generatedDir, `${req.requestId}_dl`).then((savedPath) => {
                  streamResults.push({
                    id: `img_${Date.now()}_${streamResults.length}_${Math.random().toString(36).slice(2, 6)}`,
                    path: savedPath,
                    revisedPrompt: c.revisedPrompt
                  })
                })
              )
            }
          }
        }
      }
    )

    if (pendingSaves.length > 0) await Promise.all(pendingSaves)
    if (sseRes.ok && sseRes.isJsonFallback && sseRes.text) {
      const json = JSON.parse(sseRes.text) as Record<string, unknown>
      const out = await extractImagesFromResponseNative(json, generatedDir, req.requestId)
      if (out.length > 0) return out
    }
    if (sseRes.ok && !streamErr && streamResults.length > 0) {
      return streamResults
    }
    if (streamErr) throw new Error(streamErr)
    // Fall through cleanly to non-streaming request on 400/422 proxy rejections
    if (!sseRes.ok && sseRes.status !== 400 && sseRes.status !== 422) {
      throw new Error(parseHttpErrorText(sseRes.status, sseRes.errorText || ''))
    }
  }

  let res: NativeHttpResponse
  if (validAttachments.length === 0) {
    res = await invokeNative<NativeHttpResponse>('http.request', {
      requestId: req.requestId,
      url: `${baseUrl}/images/generations`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: buildJsonBody(false)
    })
  } else {
    res = await invokeNative<NativeHttpResponse>('http.request', {
      requestId: req.requestId,
      url: `${baseUrl}/images/edits`,
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      multipart: await buildMultipart(false)
    })
  }

  if (!res.ok) throw new Error(parseHttpErrorText(res.status, res.text || res.error || ''))
  const json = JSON.parse(res.text || '{}') as Record<string, unknown>
  const out = await extractImagesFromResponseNative(json, generatedDir, req.requestId)
  if (out.length === 0) throw new Error('Image API response did not include base64 or image url')
  return out
}

async function executeResponsesImageNative(
  req: NativeGenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const content: Array<Record<string, unknown>> = [{ type: 'input_text', text: params.prompt }]
  for (const uri of await collectValidAttachmentDataUrisNative(params.attachments)) {
    content.push({ type: 'input_image', image_url: uri, detail: 'high' })
  }

  const toolConfig: Record<string, unknown> = { type: 'image_generation', partial_images: 2 }
  if (params.size && params.size !== 'auto') toolConfig.size = params.size
  if (params.quality && params.quality !== 'auto') toolConfig.quality = params.quality
  if (params.background && params.background !== 'auto') toolConfig.background = params.background

  const body = {
    model: req.settings.defaultTextModel || params.model,
    input: [{ role: 'user', content }],
    tools: [toolConfig],
    tool_choice: { type: 'image_generation' },
    stream: true
  }

  const results: GeneratedImageItem[] = []
  const pendingSaves: Array<Promise<void>> = []
  let streamErr: string | null = null

  const res = await streamSseViaNative(
    {
      requestId: req.requestId,
      url: `${baseUrl}/responses`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    },
    signal,
    (sse) => {
      if (sse.data === '[DONE]') return
      let ev: Record<string, unknown>
      try {
        ev = JSON.parse(sse.data)
      } catch {
        return
      }
      const parsed = parseImageSseEvent(ev, sse.event)
      if (parsed.kind === 'partial') {
        pendingSaves.push(
          saveBase64ImageNative(parsed.b64, generatedDir, 'partial', parsed.mimeType).then(
            (partialPath) => {
              req.emit({
                requestId: req.requestId,
                sessionId: req.sessionId,
                itemId: req.itemId,
                type: 'partial_image',
                imagePath: partialPath,
                partialIndex: parsed.partialIndex
              })
            }
          )
        )
      } else if (parsed.kind === 'completed') {
        for (const c of parsed.candidates) {
          if (c.b64) {
            pendingSaves.push(
              saveBase64ImageNative(c.b64, generatedDir, 'gen', c.mimeType).then((savedPath) => {
                results.push({
                  id: `img_${Date.now()}_${results.length}_${Math.random().toString(36).slice(2, 6)}`,
                  path: savedPath,
                  revisedPrompt: c.revisedPrompt
                })
              })
            )
          }
        }
      } else if (parsed.kind === 'error') {
        streamErr = parsed.message
      }
    }
  )

  if (pendingSaves.length > 0) await Promise.all(pendingSaves)
  if (!res.ok) throw new Error(parseHttpErrorText(res.status, res.errorText || ''))
  if (streamErr) throw new Error(streamErr)
  if (results.length === 0) throw new Error('Responses API returned no image_generation_call result')
  return results
}

async function executeVolcengineImageNative(
  req: NativeGenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir } = req
  const targetCount = Math.max(1, Math.min(10, params.n || 1))
  const refUris = await collectValidAttachmentDataUrisNative(params.attachments)
  const out: GeneratedImageItem[] = []

  let remaining = targetCount
  let guard = 0
  while (remaining > 0 && guard < targetCount) {
    guard++
    const body: Record<string, unknown> = {
      model: params.model,
      prompt: params.prompt,
      response_format: 'url'
    }
    if (params.size && params.size !== 'auto') body.size = params.size
    if (refUris.length === 1) body.image = refUris[0]
    else if (refUris.length > 1) body.image = refUris

    const res = await invokeNative<NativeHttpResponse>('http.request', {
      requestId: `${req.requestId}_v${guard}`,
      url: `${baseUrl}/images/generations`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    if (!res.ok) throw new Error(parseHttpErrorText(res.status, res.text || res.error || ''))
    const json = JSON.parse(res.text || '{}') as Record<string, unknown>
    const batch = await extractImagesFromResponseNative(json, generatedDir, `${req.requestId}_${guard}`)
    if (batch.length === 0) throw new Error('Volcengine Ark returned no image data')
    out.push(...batch)
    remaining = targetCount - out.length
  }
  return out.slice(0, targetCount)
}

async function executeBailianImageNative(
  req: NativeGenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const refUris = await collectValidAttachmentDataUrisNative(params.attachments)
  const modelLower = (params.model || '').toLowerCase()
  const useMultimodal =
    refUris.length > 0 ||
    modelLower.includes('wan2.6-image') ||
    modelLower.includes('wan2.7-image') ||
    modelLower.includes('qwen-image')

  const parameters: Record<string, unknown> = { n: Math.max(1, Math.min(4, params.n || 1)) }
  if (params.size && params.size !== 'auto') parameters.size = params.size.replace(/x/i, '*')

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  }
  let endpoint: string
  let body: Record<string, unknown>

  if (useMultimodal) {
    endpoint = `${baseUrl}/services/aigc/multimodal-generation/generation`
    const contentParts: Array<Record<string, unknown>> = refUris.map((uri) => ({ image: uri }))
    contentParts.push({ text: params.prompt })
    body = {
      model: params.model,
      input: { messages: [{ role: 'user', content: contentParts }] },
      parameters
    }
  } else {
    endpoint = `${baseUrl}/services/aigc/text2image/image-synthesis`
    headers['X-DashScope-Async'] = 'enable'
    body = { model: params.model, input: { prompt: params.prompt }, parameters }
  }

  const res = await invokeNative<NativeHttpResponse>('http.request', {
    requestId: req.requestId,
    url: endpoint,
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new Error(parseHttpErrorText(res.status, res.text || res.error || ''))

  let json = JSON.parse(res.text || '{}') as Record<string, unknown>
  const taskId =
    typeof (json.output as Record<string, unknown> | undefined)?.task_id === 'string'
      ? String((json.output as Record<string, unknown>).task_id)
      : ''

  if (taskId) {
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      await sleepAbortable(2000, signal)
      const pollRes = await invokeNative<NativeHttpResponse>('http.request', {
        requestId: `${req.requestId}_poll`,
        url: `${baseUrl}/tasks/${encodeURIComponent(taskId)}`,
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` }
      })
      if (!pollRes.ok) {
        throw new Error(parseHttpErrorText(pollRes.status, pollRes.text || pollRes.error || ''))
      }
      json = JSON.parse(pollRes.text || '{}') as Record<string, unknown>
      const st = String(
        (json.output as Record<string, unknown> | undefined)?.task_status || ''
      ).toUpperCase()
      if (st === 'SUCCEEDED') break
      if (st === 'FAILED' || st === 'CANCELED') {
        throw new Error(
          String(
            (json.output as Record<string, unknown> | undefined)?.message ||
              json.message ||
              `DashScope task ${st}`
          )
        )
      }
    }
  }

  const saved = await extractImagesFromResponseNative(json, generatedDir, req.requestId)
  if (saved.length === 0) throw new Error('Alibaba Bailian returned no image URLs')
  return saved
}

async function executeScnetImageNative(
  req: NativeGenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir } = req
  const refUris = await collectValidAttachmentDataUrisNative(params.attachments)
  const n = Math.max(1, Math.min(4, params.n || 1))

  const input: Record<string, unknown> = { prompt: params.prompt }
  if (refUris.length === 1) input.image = refUris[0]
  else if (refUris.length > 1) input.images = refUris

  const parameters: Record<string, unknown> = { n }
  if (params.size && params.size !== 'auto') parameters.size = params.size

  let res = await invokeNative<NativeHttpResponse>('http.request', {
    requestId: req.requestId,
    url: `${baseUrl}/images/generations`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ model: params.model, input, parameters })
  })

  if (!res.ok && (res.status === 400 || res.status === 422)) {
    const fb: Record<string, unknown> = { model: params.model, prompt: params.prompt, n }
    if (params.size && params.size !== 'auto') fb.size = params.size
    if (refUris.length > 0) fb.image = refUris[0]
    const retryRes = await invokeNative<NativeHttpResponse>('http.request', {
      requestId: `${req.requestId}_fb`,
      url: `${baseUrl}/images/generations`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(fb)
    })
    if (retryRes.ok) res = retryRes
  }

  if (!res.ok) throw new Error(parseHttpErrorText(res.status, res.text || res.error || ''))
  const json = JSON.parse(res.text || '{}') as Record<string, unknown>
  const saved = await extractImagesFromResponseNative(json, generatedDir, req.requestId)
  if (saved.length === 0) throw new Error('SCNet image endpoint returned no image data')
  return saved
}

/**
 * Google Gemini / Nano Banana Native Image Generation & Editing on Android (OkHttp 4):
 * POST {baseUrl}/models/{model}:generateContent
 */
async function executeGeminiImageNative(
  req: NativeGenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir } = req
  const cleanModel = stripGeminiModelPrefix(params.model) || 'gemini-2.5-flash-image'
  const endpoint = `${baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent`
  const targetCount = Math.max(1, Math.min(10, params.n || 1))

  const parts: Array<Record<string, unknown>> = []
  if (params.prompt.trim()) {
    parts.push({ text: params.prompt })
  }

  for (const att of params.attachments || []) {
    if (isLocalOnlyAttachment(att)) continue
    const imgPath =
      att.selection?.submissionMode === 'inpaint_mask'
        ? att.path
        : att.selection?.extractedPath || att.path
    if (imgPath && (await invokeNative<boolean>('fs.exists', { path: imgPath }))) {
      const b64 = await invokeNative<string>('fs.readBase64', { path: imgPath })
      parts.push({
        inlineData: {
          mimeType: guessImageMimeType(imgPath),
          data: b64
        }
      })
    }
  }

  const imgCfg = sizeToGeminiImageConfig(params.size, params.quality, cleanModel)
  const isOfficialGoogle = baseUrl.toLowerCase().includes('generativelanguage.googleapis.com')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey
  }
  if (!isOfficialGoogle) {
    headers.Authorization = `Bearer ${apiKey}`
  }

  const out: GeneratedImageItem[] = []
  let guard = 0
  while (out.length < targetCount && guard < targetCount) {
    guard++
    const buildBody = (includeImageSize: boolean) => {
      const generationConfig: Record<string, unknown> = {
        responseModalities: ['TEXT', 'IMAGE']
      }
      const nextImgCfg: Record<string, string> = {}
      if (imgCfg.aspectRatio) nextImgCfg.aspectRatio = imgCfg.aspectRatio
      if (includeImageSize && imgCfg.imageSize) nextImgCfg.imageSize = imgCfg.imageSize
      if (Object.keys(nextImgCfg).length > 0) {
        generationConfig.imageConfig = nextImgCfg
      }
      return JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig
      })
    }

    let res = await invokeNative<NativeHttpResponse>('http.request', {
      requestId: `${req.requestId}_g${guard}`,
      url: endpoint,
      method: 'POST',
      headers,
      body: buildBody(Boolean(imgCfg.imageSize))
    })

    if (!res.ok && res.status === 400 && imgCfg.imageSize) {
      res = await invokeNative<NativeHttpResponse>('http.request', {
        requestId: `${req.requestId}_g${guard}_fb`,
        url: endpoint,
        method: 'POST',
        headers,
        body: buildBody(false)
      })
    }

    if (!res.ok) {
      throw new Error(parseHttpErrorText(res.status, res.text || res.error || ''))
    }

    const json = JSON.parse(res.text || '{}') as Record<string, unknown>
    const batch = await extractImagesFromResponseNative(
      json,
      generatedDir,
      `${req.requestId}_g${guard}`
    )
    if (batch.length === 0) {
      const blocked = extractGeminiBlockReason(json)
      throw new Error(blocked || 'Google Gemini / Nano Banana returned no image data')
    }
    out.push(...batch)

    if (out.length < targetCount && batch[0]?.path) {
      req.emit({
        requestId: req.requestId,
        sessionId: req.sessionId,
        itemId: req.itemId,
        type: 'partial_image',
        imagePath: batch[0].path,
        partialIndex: out.length
      })
    }
  }

  return out.slice(0, targetCount)
}
