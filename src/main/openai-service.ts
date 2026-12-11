import fs from 'fs'
import path from 'path'
import type {
  ApiEndpointConfig,
  AppSettings,
  AttachmentItem,
  ControlMode,
  GeneratedImageItem,
  ImageGenEvent,
  ImageGenerationParams,
  IterationGoal,
  McpToolInfo,
  TextStreamEvent,
  TimelineItem,
  TokenUsageInfo,
  TraceEvent
} from '@shared/types'
import {
  getDefaultImageBaseUrl,
  isOfficeDocFile,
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
import { estimateTimelineTokens, pruneHistoryForPrompt } from './compaction'
import { withAutoRetry } from './retry'
import {
  redactSensitiveText,
  UNTRUSTED_CONTENT_SYSTEM_RULE,
  validateEndpointBaseUrl,
  wrapUntrustedContent
} from '@shared/security'
import { downgradeUnsupportedImageParams } from '@shared/model-capabilities'
import { buildOfficeWorkingCopyContext } from '../core/office-tools'

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  return 'image/png'
}

function fileToDataUri(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  const mime = guessMimeType(filePath)
  return `data:${mime};base64,${buf.toString('base64')}`
}

async function parseErrorResponse(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  if (!text) return `HTTP ${res.status} ${res.statusText}`
  try {
    const json = JSON.parse(text)
    if (json?.error?.message) return redactSensitiveText(`${res.status}: ${json.error.message}`)
  } catch {
    // raw text
  }
  return redactSensitiveText(`HTTP ${res.status}: ${text.slice(0, 400)}`)
}

async function* iterateSseEvents(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  try {
    while (true) {
      if (signal?.aborted) break
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let sepIdx: number
      while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const rawBlock = buffer.slice(0, sepIdx)
        const match = buffer.slice(sepIdx).match(/^\r?\n\r?\n/)
        buffer = buffer.slice(sepIdx + (match ? match[0].length : 2))

        let eventName: string | undefined
        const dataLines: string[] = []
        for (const line of rawBlock.split(/\r?\n/)) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart())
          }
        }
        if (dataLines.length > 0) {
          yield { event: eventName, data: dataLines.join('\n') }
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export interface FetchModelsResult {
  all: string[]
}

export interface ProviderHealthCheckResult {
  ok: boolean
  httpStatus: number
  status:
    | 'ok'
    | 'invalid_format'
    | 'invalid_key'
    | 'insufficient_quota'
    | 'model_mismatch'
    | 'network_error'
  latencyMs: number
  modelCount: number
  isLocalLoopback: boolean
  message: string
}

function extractHttpStatusCode(msg: string, fallback = 0): number {
  const m = /\bHTTP\s*(\d{3})\b|\bstatus[:\s]+(\d{3})\b|\b(400|401|402|403|404|408|422|429|500|502|503|504)\b/i.exec(msg)
  if (!m) return fallback
  const num = Number(m[1] || m[2] || m[3])
  return Number.isFinite(num) ? num : fallback
}

/**
 * F12 & Item 12: Lightweight provider & API key health check returning exact HTTP status code,
 * latency, and diagnostic detail.
 */
export async function checkProviderHealth(
  config: ApiEndpointConfig & { imageApiType?: string },
  fallbackBaseUrl: string = OFFICIAL_OPENAI_BASE_URL,
  expectedModel?: string
): Promise<ProviderHealthCheckResult> {
  const started = Date.now()
  const baseUrl = normalizeBaseUrl(config.useCustomBaseUrl, config.customBaseUrl, fallbackBaseUrl)
  const urlCheck = validateEndpointBaseUrl(baseUrl)
  if (!urlCheck.ok) {
    return {
      ok: false,
      httpStatus: 0,
      status: 'invalid_format',
      latencyMs: Date.now() - started,
      modelCount: 0,
      isLocalLoopback: false,
      message: urlCheck.error || 'Invalid Base URL'
    }
  }
  const key = (config.apiKey || '').trim()
  const isLocalEngine =
    config.imageApiType === 'comfyui' ||
    config.imageApiType === 'sd_webui' ||
    urlCheck.isLocalLoopback
  if (!key && !isLocalEngine) {
    return {
      ok: false,
      httpStatus: 400,
      status: 'invalid_format',
      latencyMs: Date.now() - started,
      modelCount: 0,
      isLocalLoopback: urlCheck.isLocalLoopback,
      message: 'API Key is empty'
    }
  }
  if (key && !isLocalEngine && /\s/.test(key)) {
    return {
      ok: false,
      httpStatus: 400,
      status: 'invalid_format',
      latencyMs: Date.now() - started,
      modelCount: 0,
      isLocalLoopback: urlCheck.isLocalLoopback,
      message: 'API Key contains whitespace characters'
    }
  }

  try {
    const fetched = await fetchOpenAIModels(config, fallbackBaseUrl)
    const latencyMs = Date.now() - started
    if (
      expectedModel &&
      fetched.all.length > 0 &&
      !fetched.all.some((m) => m.toLowerCase() === expectedModel.toLowerCase())
    ) {
      return {
        ok: false,
        httpStatus: 404,
        status: 'model_mismatch',
        latencyMs,
        modelCount: fetched.all.length,
        isLocalLoopback: urlCheck.isLocalLoopback,
        message: `Model "${expectedModel}" not found`
      }
    }
    return {
      ok: true,
      httpStatus: 200,
      status: 'ok',
      latencyMs,
      modelCount: fetched.all.length,
      isLocalLoopback: urlCheck.isLocalLoopback,
      message: 'OK'
    }
  } catch (err) {
    const latencyMs = Date.now() - started
    const msg = redactSensitiveText(err instanceof Error ? err.message : String(err))
    const httpStatus = extractHttpStatusCode(msg, 0)
    if (httpStatus === 401 || httpStatus === 403 || /\b401\b|\b403\b|invalid.*key|unauthoriz|authentication/i.test(msg)) {
      return {
        ok: false,
        httpStatus: httpStatus || 401,
        status: 'invalid_key',
        latencyMs,
        modelCount: 0,
        isLocalLoopback: urlCheck.isLocalLoopback,
        message: msg
      }
    }
    if (httpStatus === 402 || httpStatus === 429 || /\b402\b|\b429\b|quota|balance|insufficient|billing|credit/i.test(msg)) {
      return {
        ok: false,
        httpStatus: httpStatus || 429,
        status: 'insufficient_quota',
        latencyMs,
        modelCount: 0,
        isLocalLoopback: urlCheck.isLocalLoopback,
        message: msg
      }
    }
    return {
      ok: false,
      httpStatus,
      status: 'network_error',
      latencyMs,
      modelCount: 0,
      isLocalLoopback: urlCheck.isLocalLoopback,
      message: msg
    }
  }
}

export async function fetchOpenAIModels(
  config: ApiEndpointConfig & { imageApiType?: string },
  fallbackBaseUrl: string = OFFICIAL_OPENAI_BASE_URL
): Promise<FetchModelsResult> {
  const baseUrl = normalizeBaseUrl(config.useCustomBaseUrl, config.customBaseUrl, fallbackBaseUrl)
  const urlCheck = validateEndpointBaseUrl(baseUrl)
  if (!urlCheck.ok) {
    throw new Error(urlCheck.error || 'Invalid API endpoint URL')
  }
  const key = config.apiKey.trim()

  // F11: Native local ComfyUI checkpoint discovery
  if (config.imageApiType === 'comfyui' || baseUrl.includes(':8188')) {
    try {
      const res = await fetch(`${baseUrl}/object_info/CheckpointLoaderSimple`, { method: 'GET' })
      if (res.ok) {
        const json = (await res.json()) as Record<string, any>
        const ckpts: unknown = json?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0]
        if (Array.isArray(ckpts) && ckpts.length > 0) {
          return { all: ckpts.map((c) => String(c)) }
        }
        return { all: ['comfyui-default-checkpoint'] }
      }
    } catch {
      if (config.imageApiType === 'comfyui') {
        throw new Error(`Cannot reach local ComfyUI server at ${baseUrl}`)
      }
    }
  }

  // F11: Native local SD WebUI / Forge model discovery
  if (config.imageApiType === 'sd_webui' || baseUrl.includes(':7860')) {
    try {
      const res = await fetch(`${baseUrl}/sdapi/v1/sd-models`, { method: 'GET' })
      if (res.ok) {
        const json = (await res.json()) as Array<{ title?: string; model_name?: string }>
        if (Array.isArray(json)) {
          const names = json
            .map((m) => String(m.model_name || m.title || '').trim())
            .filter(Boolean)
          return { all: names.length > 0 ? names : ['sd-webui-active-model'] }
        }
      }
    } catch {
      if (config.imageApiType === 'sd_webui') {
        throw new Error(`Cannot reach local SD WebUI server at ${baseUrl}`)
      }
    }
  }

  if (!key && !urlCheck.isLocalLoopback) {
    throw new Error('API key is empty')
  }

  const isGemini = isGeminiApiUrlOrKey(baseUrl, key)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (key) {
    if (isGemini) {
      headers['x-goog-api-key'] = key
    } else {
      headers.Authorization = `Bearer ${key}`
    }
  }

  const res = await fetch(`${baseUrl}/models`, {
    method: 'GET',
    headers
  })

  if (!res.ok) {
    throw new Error(await parseErrorResponse(res))
  }

  const json = (await res.json()) as {
    data?: Array<{ id?: string; model?: string } | string>
    models?: Array<{ id?: string; name?: string } | string>
  }
  const rawList = Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.models)
      ? json.models
      : Array.isArray(json)
        ? (json as Array<unknown>)
        : []
  const ids = rawList
    .map((m) => {
      if (typeof m === 'string') return stripGeminiModelPrefix(m)
      if (m && typeof m === 'object') {
        const obj = m as Record<string, unknown>
        return stripGeminiModelPrefix(String(obj.id || obj.model || obj.name || ''))
      }
      return ''
    })
    .filter(Boolean)
  return { all: ids }
}

const ART_SYSTEM_PROMPT = `You are Aritsia, a professional game art AI co-pilot embedded in a desktop art studio client.
Help artists analyze PSD layers, sketches, color palettes, lighting, anatomy, silhouette, materials, and game-ready compositions.
When drafting prompts for image generation models (such as GPT-Image, Doubao Seedream, Bailian Wan, or SCNet models), provide clear, detailed, well-structured visual prompts (subject, pose, framing, lighting, palette, rendering style, clean edges/transparency when requested) so the artist or automated tools can execute them directly.`

export function resolveEffectiveTextConfig(settings: AppSettings, providerId?: string) {
  const targetId = providerId || settings.defaultTextProviderId
  const provider = targetId
    ? (settings.providers || []).find((p) => p.id === targetId)
    : (settings.providers || [])[0]
  if (
    provider &&
    (provider.apiKey.trim() ||
      (provider.useCustomBaseUrl && validateEndpointBaseUrl(provider.customBaseUrl).isLocalLoopback))
  ) {
    return {
      apiKey: provider.apiKey.trim() || 'local',
      apiType: provider.textApiType,
      baseUrl: normalizeBaseUrl(provider.useCustomBaseUrl, provider.customBaseUrl)
    }
  }
  return {
    apiKey: settings.textApi.apiKey.trim(),
    apiType: settings.textApi.apiType,
    baseUrl: normalizeBaseUrl(settings.textApi.useCustomBaseUrl, settings.textApi.customBaseUrl)
  }
}

export function resolveEffectiveImageConfig(settings: AppSettings, providerId?: string) {
  const targetId = providerId || settings.defaultImageProviderId
  const provider = targetId ? (settings.providers || []).find((p) => p.id === targetId) : undefined
  if (
    provider &&
    (provider.apiKey.trim() ||
      provider.imageApiType === 'comfyui' ||
      provider.imageApiType === 'sd_webui' ||
      (provider.useCustomBaseUrl && validateEndpointBaseUrl(provider.customBaseUrl).isLocalLoopback))
  ) {
    const defaultProviderUrl = getDefaultImageBaseUrl(provider.imageApiType)
    return {
      apiKey: provider.apiKey.trim() || 'local',
      apiType: provider.imageApiType,
      baseUrl: normalizeBaseUrl(provider.useCustomBaseUrl, provider.customBaseUrl, defaultProviderUrl)
    }
  }
  const defaultProviderUrl = getDefaultImageBaseUrl(settings.imageApi.apiType)
  const apiKey = settings.useSameApiKey
    ? settings.textApi.apiKey.trim()
    : settings.imageApi.apiKey.trim()
  const useCustomBaseUrl = settings.useSameApiKey
    ? settings.textApi.useCustomBaseUrl
    : settings.imageApi.useCustomBaseUrl
  const customBaseUrl = settings.useSameApiKey
    ? settings.textApi.customBaseUrl
    : settings.imageApi.customBaseUrl

  return {
    apiKey,
    apiType: settings.imageApi.apiType,
    baseUrl: normalizeBaseUrl(useCustomBaseUrl, customBaseUrl, defaultProviderUrl)
  }
}

/**
 * PSD container and raw Office document binaries are strictly local-only for image uploads
 * (PSD is used for layer extraction / Merge-to-PSD; Office docs inject parsed text context into text models
 * and are never uploaded as raw binary images). Extracted `psd_layer` PNGs and rendered screenshots ARE sent.
 */
export function isLocalOnlyAttachment(att: AttachmentItem): boolean {
  if (att.kind === 'psd' || att.kind === 'office') return true
  const target = att.selection?.extractedPath || att.path
  if (!target) return false
  const ext = path.extname(target).toLowerCase()
  return ext === '.psd' || ext === '.psb' || isOfficeDocFile(target)
}

export function buildOfficeAttachmentContextText(attachments?: AttachmentItem[]): string {
  if (!attachments || attachments.length === 0) return ''
  const blocks: string[] = []
  for (const att of attachments) {
    if (att.kind !== 'office' || !att.officeInfo) continue
    const info = att.officeInfo
    const unitLabel =
      info.category === 'excel' ? 'sheet(s)' : info.category === 'powerpoint' ? 'slide(s)' : 'page(s)'
    const header = `[office attachment id=${att.id}] ${att.name} (${info.format.toUpperCase()}, ${info.pageCount} ${unitLabel})`
    const body = (info.summaryText || '').trim().slice(0, 12_000)
    // S05: Wrap external document text inside explicit untrusted boundary markers
    blocks.push(
      body
        ? wrapUntrustedContent('office_document', att.name, `${header}\n${body}`)
        : wrapUntrustedContent('office_document', att.name, header)
    )
  }
  return blocks.join('\n\n')
}

export function getSendableAttachmentPaths(attachments?: AttachmentItem[]): string[] {
  if (!attachments || attachments.length === 0) return []
  const paths: string[] = []
  for (const att of attachments) {
    if (isLocalOnlyAttachment(att)) continue
    const p = att.selection?.extractedPath || att.path
    if (p && fs.existsSync(p)) {
      paths.push(p)
    }
  }
  return paths
}

/**
 * Item #10: Thinking counts as output context, and output speed strictly equals
 * total output tokens (including thinking) divided by active output time only.
 */
export function computeStepUsageMetrics(input: {
  serverInputTokens: number
  fallbackInputTokens: number
  serverOutputTokens: number
  serverReasoningTokens: number
  fullReasoningChars: number
  fullTextChars: number
  activeOutputDurationMs: number
}): TokenUsageInfo {
  const estReasoning =
    input.fullReasoningChars > 0 ? Math.max(1, Math.ceil(input.fullReasoningChars / 3.2)) : 0
  const estText =
    input.fullTextChars > 0 ? Math.max(1, Math.ceil(input.fullTextChars / 3.2)) : 0
  const reasoningTokens = Math.max(input.serverReasoningTokens, estReasoning)
  const outputTokens = Math.max(input.serverOutputTokens, reasoningTokens + estText)
  const inputTokens =
    input.serverInputTokens > 0 ? input.serverInputTokens : input.fallbackInputTokens
  const totalTokens = inputTokens + outputTokens
  const activeMs = Math.max(0, Math.round(input.activeOutputDurationMs))
  const tokensPerSecond =
    outputTokens > 0 && activeMs > 0
      ? Number((outputTokens / Math.max(0.05, activeMs / 1000)).toFixed(1))
      : 0
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    tokensPerSecond,
    activeOutputDurationMs: activeMs
  }
}

export type ToolCallExecutor = (
  callId: string,
  name: string,
  rawArgs: string
) => Promise<{ ok: boolean; summary: string; payload: Record<string, unknown> }>

export interface StreamTextParams {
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
  mcpTools?: McpToolInfo[]
  history: TimelineItem[]
  generatedDir: string
  signal: AbortSignal
  emit: (ev: TextStreamEvent) => void
  onTrace?: (ev: TraceEvent) => void
  executeTool?: ToolCallExecutor
}

export interface StreamTextOutcome {
  text: string
  reasoning: string
  responseId?: string
  usage: TokenUsageInfo
  inlineImages: GeneratedImageItem[]
}

export async function runTextStreamWithRetry(params: StreamTextParams): Promise<StreamTextOutcome> {
  const cfg = resolveEffectiveTextConfig(params.settings, params.providerId)
  const urlCheck = validateEndpointBaseUrl(cfg.baseUrl)
  if (!urlCheck.ok) {
    throw new Error(urlCheck.error || 'Invalid Text API Base URL')
  }
  if (!cfg.apiKey && !urlCheck.isLocalLoopback) {
    throw new Error('Text API key is not configured')
  }

  const emitWrapped = (ev: TextStreamEvent) =>
    params.emit({
      ...ev,
      agentId: ev.agentId ?? params.agentId
    })
  const wrappedParams: StreamTextParams = { ...params, emit: emitWrapped }

  const { result } = await withAutoRetry(
    async () => {
      if (cfg.apiType === 'responses') {
        return await executeResponsesTextStream(wrappedParams, cfg.baseUrl, cfg.apiKey)
      }
      return await executeChatCompletionsStream(wrappedParams, cfg.baseUrl, cfg.apiKey)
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

async function executeResponsesTextStream(
  params: StreamTextParams,
  baseUrl: string,
  apiKey: string
): Promise<StreamTextOutcome> {
  const mode: ControlMode = params.controlMode || 'read_only'
  const basePrompt = params.systemPromptOverride || ART_SYSTEM_PROMPT
  const systemText = `${basePrompt}\n\n${UNTRUSTED_CONTENT_SYSTEM_RULE}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`
  const traceAgentId = params.agentId || params.sessionId

  const inputMessages: Array<Record<string, unknown>> = [
    {
      role: 'developer',
      content: [{ type: 'input_text', text: systemText }]
    }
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
      if (combinedText) {
        content.push({ type: 'input_text', text: combinedText })
      }
      for (const imgPath of getSendableAttachmentPaths(item.attachments)) {
        content.push({
          type: 'input_image',
          image_url: fileToDataUri(imgPath),
          detail: 'auto'
        })
      }
      if (content.length > 0) {
        inputMessages.push({ role: 'user', content })
      }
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
      if (firstImg?.path && fs.existsSync(firstImg.path)) {
        content.push({
          type: 'input_image',
          image_url: fileToDataUri(firstImg.path),
          detail: 'auto'
        })
      }
      inputMessages.push({ role: 'user', content })
    }
  }

  const profile = resolveModelProfile(params.model, params.settings.modelProfiles)
  const effectiveEffort = (params.reasoningEffort ?? params.settings.reasoningEffort ?? '').trim()
  const tools = getResponsesApiTools(mode, {
    enableAdobeTools: (process.platform === 'win32' || process.platform === 'darwin') && params.settings.enableAdobeTools,
    enableOfficeTools: params.settings.enableOfficeTools === true,
    allowSubAgents: params.allowSubAgents ?? true,
    mcpTools: params.mcpTools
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

    if (tools.length > 0) {
      body.tools = tools
    }
    if (profile.maxOutputTokens > 0) {
      body.max_output_tokens = profile.maxOutputTokens
    }
    if (profile.supportsReasoning && effectiveEffort && effectiveEffort !== 'off') {
      body.reasoning = {
        effort: effectiveEffort,
        summary: 'auto'
      }
    }

    let res: Response
    try {
      res = await fetch(`${baseUrl}/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: params.signal
      })

      // Fallback: if reasoning.summary is rejected by a model/org tier, retry once without reasoning block
      if (!res.ok && res.status === 400 && body.reasoning) {
        const errText = await res.clone().text().catch(() => '')
        if (errText.toLowerCase().includes('summary') || errText.toLowerCase().includes('reasoning')) {
          delete body.reasoning
          res = await fetch(`${baseUrl}/responses`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(body),
            signal: params.signal
          })
        }
      }

      if (!res.ok) {
        throw new Error(await parseErrorResponse(res))
      }
      if (!res.body) {
        throw new Error('Empty streaming response body')
      }
    } catch (err) {
      if (fullReasoning.length > 0 || fullText.length > 0 || totalOutputTokens > 0) {
        const partial = emitStepUsage()
        ;(err as Error & { partialUsage?: TokenUsageInfo }).partialUsage = partial
      }
      throw err
    }

    let reasoningOpen = false
    let reasoningSpanStart: number | null = null
    let reasoningActiveCursor: number | null = null
    let reasoningSpanText = ''
    let reasoningStepChars = 0
    let outputSpanStart: number | null = null
    let outputActiveCursor: number | null = null
    let outputSpanText = ''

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
    const fnCallByItemId = new Map<
      string,
      { call_id: string; name: string; arguments: string }
    >()
    const completedFnCalls: Array<{ call_id: string; name: string; arguments: string }> = []

    try {
      for await (const sse of iterateSseEvents(res.body, params.signal)) {
        if (sse.data === '[DONE]') break
        let ev: Record<string, unknown>
        try {
          ev = JSON.parse(sse.data)
        } catch {
          continue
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
          const itemIdKey = String(ev.item_id || '')
          const entry = fnCallByItemId.get(itemIdKey)
          if (entry && typeof ev.delta === 'string') {
            entry.arguments += ev.delta
          }
        } else if (evType === 'response.function_call_arguments.done') {
          const itemIdKey = String(ev.item_id || '')
          const entry = fnCallByItemId.get(itemIdKey)
          if (entry && typeof ev.arguments === 'string') {
            entry.arguments = ev.arguments
          }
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
            // Account context & output rate once per reasoning step (paragraph boundary)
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
            const saved = saveBase64Image(item.result, params.generatedDir, 'resp_img')
            const imgEntry: GeneratedImageItem = {
              id: `img_${Date.now()}_${inlineImages.length}`,
              path: saved,
              revisedPrompt: item.revised_prompt ? String(item.revised_prompt) : undefined
            }
            inlineImages.push(imgEntry)
            params.emit({
              requestId: params.requestId,
              sessionId: params.sessionId,
              itemId: params.itemId,
              type: 'inline_image',
              imagePath: saved,
              revisedPrompt: imgEntry.revisedPrompt
            })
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
          throw new Error(String(errObj.message || 'OpenAI Responses stream failed'))
        }
      }

      if (params.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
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

    // If no function calls or no tool executor, we're done!
    if (completedFnCalls.length === 0 || !params.executeTool) {
      break
    }

    // Execute every safe tool call and feed function_call + function_call_output into next round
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

    // Separate assistant prose between tool rounds cleanly if text was already streamed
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

  const usage = buildCurrentUsage()

  return {
    text: fullText,
    reasoning: fullReasoning,
    responseId,
    usage,
    inlineImages
  }
}

async function executeChatCompletionsStream(
  params: StreamTextParams,
  baseUrl: string,
  apiKey: string
): Promise<StreamTextOutcome> {
  const mode: ControlMode = params.controlMode || 'read_only'
  const basePrompt = params.systemPromptOverride || ART_SYSTEM_PROMPT
  const systemText = `${basePrompt}\n\n${UNTRUSTED_CONTENT_SYSTEM_RULE}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`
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
      const imgPaths = getSendableAttachmentPaths(item.attachments)
      const officeContext = buildOfficeAttachmentContextText(item.attachments)
      const combinedText = [item.content.trim(), officeContext].filter(Boolean).join('\n\n')
      if (imgPaths.length === 0) {
        if (combinedText) {
          messages.push({ role: 'user', content: combinedText })
        }
      } else {
        const parts: Array<Record<string, unknown>> = []
        if (combinedText) {
          parts.push({ type: 'text', text: combinedText })
        }
        for (const p of imgPaths) {
          parts.push({
            type: 'image_url',
            image_url: { url: fileToDataUri(p), detail: 'auto' }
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
      if (firstImg?.path && fs.existsSync(firstImg.path)) {
        parts.push({
          type: 'image_url',
          image_url: { url: fileToDataUri(firstImg.path), detail: 'auto' }
        })
      }
      messages.push({ role: 'user', content: parts })
    }
  }

  const profile = resolveModelProfile(params.model, params.settings.modelProfiles)
  const effectiveEffort = (params.reasoningEffort ?? params.settings.reasoningEffort ?? '').trim()
  const tools = getChatCompletionsTools(mode, {
    enableAdobeTools: (process.platform === 'win32' || process.platform === 'darwin') && params.settings.enableAdobeTools,
    enableOfficeTools: params.settings.enableOfficeTools === true,
    allowSubAgents: params.allowSubAgents ?? true,
    mcpTools: params.mcpTools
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
    if (tools.length > 0) {
      body.tools = tools
    }
    if (profile.maxOutputTokens > 0) {
      body.max_completion_tokens = profile.maxOutputTokens
    }
    if (profile.supportsReasoning && effectiveEffort && effectiveEffort !== 'off') {
      body.reasoning_effort = effectiveEffort
    }

    let res: Response
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: params.signal
      })

      if (!res.ok) {
        throw new Error(await parseErrorResponse(res))
      }
      if (!res.body) {
        throw new Error('Empty streaming response body')
      }
    } catch (err) {
      if (fullReasoning.length > 0 || fullText.length > 0 || totalOutputTokens > 0) {
        const partial = emitStepUsage()
        ;(err as Error & { partialUsage?: TokenUsageInfo }).partialUsage = partial
      }
      throw err
    }

    let reasoningOpen = false
    let reasoningSpanStart: number | null = null
    let reasoningActiveCursor: number | null = null
    let reasoningSpanText = ''
    let reasoningStepChars = 0
    let outputSpanStart: number | null = null
    let outputActiveCursor: number | null = null
    let outputSpanText = ''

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
    let roundText = ''
    const toolCallsByIdx = new Map<
      number,
      { id: string; type: 'function'; function: { name: string; arguments: string } }
    >()

    try {
      for await (const sse of iterateSseEvents(res.body, params.signal)) {
        if (sse.data === '[DONE]') break
        let chunk: Record<string, unknown>
        try {
          chunk = JSON.parse(sse.data)
        } catch {
          continue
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
          // Account context & output rate once per reasoning step (paragraph boundary)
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

      if (params.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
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

    if (completedToolCalls.length === 0 || !params.executeTool) {
      break
    }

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

  const usage = buildCurrentUsage()

  return {
    text: fullText,
    reasoning: fullReasoning,
    usage,
    inlineImages: []
  }
}

function saveBase64Image(
  b64: string,
  destDir: string,
  prefix = 'gen',
  fallbackMime?: string
): string {
  fs.mkdirSync(destDir, { recursive: true })
  const parsed = parseBase64ImageData(b64, fallbackMime)
  const buf = Buffer.from(parsed.base64, 'base64')
  const filePath = path.join(
    destDir,
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${parsed.ext}`
  )
  fs.writeFileSync(filePath, buf)
  return filePath
}

async function downloadImageToFile(url: string, destDir: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`Failed to download generated image: HTTP ${res.status}`)
  const arr = await res.arrayBuffer()
  fs.mkdirSync(destDir, { recursive: true })
  const filePath = path.join(
    destDir,
    `gen_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.png`
  )
  fs.writeFileSync(filePath, Buffer.from(arr))
  return filePath
}

export interface GenerateImagesParams {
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

export async function runImageGenerationWithRetry(
  req: GenerateImagesParams
): Promise<GeneratedImageItem[]> {
  const executeSingleProvider = async (
    targetProviderId: string | undefined,
    targetModel: string
  ): Promise<GeneratedImageItem[]> => {
    const cfg = resolveEffectiveImageConfig(req.settings, targetProviderId)
    const isLocalEngine = cfg.apiType === 'comfyui' || cfg.apiType === 'sd_webui'
    if (!cfg.apiKey && !isLocalEngine) {
      throw new Error('Image API key is not configured')
    }
    const urlCheck = validateEndpointBaseUrl(cfg.baseUrl)
    if (!urlCheck.ok) {
      throw new Error(urlCheck.error || 'Invalid Image API Base URL')
    }

    // F09: Automatically downgrade unsupported parameters cleanly
    const profile = req.settings.modelProfiles?.[targetModel]
    const { params: safeParams } = downgradeUnsupportedImageParams(
      targetModel,
      { ...req.params, model: targetModel },
      profile
    )
    const effectiveReq: GenerateImagesParams = {
      ...req,
      providerId: targetProviderId,
      params: safeParams
    }

    const { result } = await withAutoRetry(
      async () => {
        switch (cfg.apiType) {
          case 'responses':
            return await executeResponsesImageGeneration(effectiveReq, cfg.baseUrl, cfg.apiKey)
          case 'volcengine':
            return await executeVolcengineImageGeneration(effectiveReq, cfg.baseUrl, cfg.apiKey)
          case 'bailian':
            return await executeBailianImageGeneration(effectiveReq, cfg.baseUrl, cfg.apiKey)
          case 'scnet':
            return await executeScnetImageGeneration(effectiveReq, cfg.baseUrl, cfg.apiKey)
          case 'gemini':
            return await executeGeminiImageGeneration(effectiveReq, cfg.baseUrl, cfg.apiKey)
          case 'comfyui':
            return await executeComfyUiImageGeneration(effectiveReq, cfg.baseUrl)
          case 'sd_webui':
            return await executeSdWebUiImageGeneration(effectiveReq, cfg.baseUrl)
          case 'images':
          default:
            return await executeImagesApiGeneration(effectiveReq, cfg.baseUrl, cfg.apiKey)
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
            error: redactSensitiveText(error.message)
          })
        }
      }
    )
    return result
  }

  req.emit({
    requestId: req.requestId,
    sessionId: req.sessionId,
    itemId: req.itemId,
    type: 'start'
  })

  try {
    return await executeSingleProvider(req.providerId, req.params.model)
  } catch (primaryErr) {
    // F10 & Item 37: Walk ordered custom failover backup image list on non-abort failure
    const isAbort =
      primaryErr instanceof Error &&
      (primaryErr.name === 'AbortError' || /abort/i.test(primaryErr.message))
    if (isAbort) throw primaryErr

    const candidates: Array<{ providerId?: string; model?: string }> = []
    if (Array.isArray(req.settings.taskRouting?.failoverImageList)) {
      candidates.push(...req.settings.taskRouting!.failoverImageList!)
    }
    if (req.settings.taskRouting?.failoverImage?.model) {
      candidates.push(req.settings.taskRouting.failoverImage)
    }

    let lastErr: unknown = primaryErr
    for (const cand of candidates) {
      const m = (cand.model || '').trim()
      if (!m) continue
      if (cand.providerId === req.providerId && m === req.params.model) continue
      try {
        return await executeSingleProvider(cand.providerId, m)
      } catch (e) {
        const subAbort = e instanceof Error && (e.name === 'AbortError' || /abort/i.test(e.message))
        if (subAbort) throw e
        lastErr = e
      }
    }
    throw lastErr
  }
}

async function executeImagesApiGeneration(
  req: GenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const validAttachments = (params.attachments || []).filter((att) => {
    if (isLocalOnlyAttachment(att)) return false
    const p =
      att.selection?.submissionMode === 'inpaint_mask'
        ? att.path
        : att.selection?.extractedPath || att.path
    return p && fs.existsSync(p)
  })

  const wantStreaming = supportsGptImageStreaming(params.model)

  const sendRequest = async (withStream: boolean): Promise<Response> => {
    if (validAttachments.length === 0) {
      // Text-to-image via /v1/images/generations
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

      return fetch(`${baseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          ...(withStream ? { Accept: 'text/event-stream, application/json' } : {})
        },
        body: JSON.stringify(body),
        signal
      })
    }

    // Image-to-image / selection-extract / inpaint edit via /v1/images/edits (multipart/form-data)
    const form = new FormData()
    form.append('model', params.model)
    form.append('prompt', params.prompt)
    form.append('n', String(Math.max(1, Math.min(10, params.n || 1))))
    if (params.size && params.size !== 'auto') form.append('size', params.size)
    if (params.quality && params.quality !== 'auto') form.append('quality', params.quality)
    if (params.background && params.background !== 'auto') form.append('background', params.background)
    if (params.inputFidelity) form.append('input_fidelity', params.inputFidelity)
    if (wantStreaming) {
      form.append('output_format', 'png')
      if (withStream) {
        form.append('stream', 'true')
        form.append('partial_images', '2')
      }
    }

    const useArrayField = validAttachments.length > 1
    let maskAttached = false

    for (const att of validAttachments) {
      const isInpaint = att.selection?.submissionMode === 'inpaint_mask'
      const imgPath = isInpaint ? att.path : att.selection?.extractedPath || att.path
      const buf = fs.readFileSync(imgPath)
      const mime = guessMimeType(imgPath)
      const blob = new Blob([buf], { type: mime })
      form.append(useArrayField ? 'image[]' : 'image', blob, path.basename(imgPath))

      if (
        isInpaint &&
        !maskAttached &&
        att.selection?.inpaintMaskPath &&
        fs.existsSync(att.selection.inpaintMaskPath)
      ) {
        const maskBuf = fs.readFileSync(att.selection.inpaintMaskPath)
        form.append('mask', new Blob([maskBuf], { type: 'image/png' }), 'mask.png')
        maskAttached = true
      }
    }

    return fetch(`${baseUrl}/images/edits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(withStream ? { Accept: 'text/event-stream, application/json' } : {})
      },
      body: form,
      signal
    })
  }

  let res = await sendRequest(wantStreaming)

  // Graceful fallback when a third-party OpenAI-compatible proxy rejects stream/partial_images with 400/422
  if (wantStreaming && !res.ok && (res.status === 400 || res.status === 422)) {
    res = await sendRequest(false)
  }

  if (!res.ok) {
    throw new Error(await parseErrorResponse(res))
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  if (contentType.includes('text/event-stream') && res.body) {
    const out: GeneratedImageItem[] = []
    for await (const sse of iterateSseEvents(res.body, signal)) {
      if (sse.data === '[DONE]') break
      let ev: Record<string, unknown>
      try {
        ev = JSON.parse(sse.data)
      } catch {
        continue
      }
      const parsed = parseImageSseEvent(ev, sse.event)
      if (parsed.kind === 'error') {
        throw new Error(parsed.message)
      }
      if (parsed.kind === 'partial') {
        const partialPath = saveBase64Image(parsed.b64, generatedDir, 'partial', parsed.mimeType)
        req.emit({
          requestId: req.requestId,
          sessionId: req.sessionId,
          itemId: req.itemId,
          type: 'partial_image',
          imagePath: partialPath,
          partialIndex: parsed.partialIndex
        })
      } else if (parsed.kind === 'completed') {
        for (const c of parsed.candidates) {
          let savedPath: string | null = null
          if (c.b64) {
            savedPath = saveBase64Image(c.b64, generatedDir, 'gen', c.mimeType)
          } else if (c.url) {
            savedPath = await downloadImageToFile(c.url, generatedDir, signal)
          }
          if (savedPath) {
            out.push({
              id: `img_${Date.now()}_${out.length}_${Math.random().toString(36).slice(2, 6)}`,
              path: savedPath,
              revisedPrompt: c.revisedPrompt
            })
          }
        }
      }
    }
    if (out.length === 0) {
      throw new Error('Image streaming API completed without returning final image data')
    }
    return out
  }

  const json = (await res.json()) as Record<string, unknown>
  const out = await extractImagesFromGenericResponse(json, generatedDir, signal)
  if (out.length === 0) {
    throw new Error('Image API response did not include base64 or image url')
  }
  return out
}

async function executeResponsesImageGeneration(
  req: GenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req

  const content: Array<Record<string, unknown>> = [
    {
      type: 'input_text',
      text: params.prompt
    }
  ]

  for (const att of params.attachments || []) {
    if (isLocalOnlyAttachment(att)) continue
    const imgPath = att.selection?.extractedPath || att.path
    if (imgPath && fs.existsSync(imgPath)) {
      content.push({
        type: 'input_image',
        image_url: fileToDataUri(imgPath),
        detail: 'high'
      })
    }
  }

  const toolConfig: Record<string, unknown> = {
    type: 'image_generation',
    partial_images: 2
  }
  if (params.size && params.size !== 'auto') toolConfig.size = params.size
  if (params.quality && params.quality !== 'auto') toolConfig.quality = params.quality
  if (params.background && params.background !== 'auto') toolConfig.background = params.background

  // Responses API image tool is orchestrated by a text-capable model (defaultTextModel) or chosen model
  const orchestratorModel =
    req.settings.defaultTextModel || params.model

  const body: Record<string, unknown> = {
    model: orchestratorModel,
    input: [{ role: 'user', content }],
    tools: [toolConfig],
    tool_choice: { type: 'image_generation' },
    stream: true
  }

  const res = await fetch(`${baseUrl}/responses`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal
  })

  if (!res.ok) {
    throw new Error(await parseErrorResponse(res))
  }
  if (!res.body) {
    throw new Error('Empty Responses API stream body')
  }

  const results: GeneratedImageItem[] = []
  for await (const sse of iterateSseEvents(res.body, signal)) {
    if (sse.data === '[DONE]') break
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(sse.data)
    } catch {
      continue
    }
    const parsed = parseImageSseEvent(ev, sse.event)
    if (parsed.kind === 'partial') {
      const partialPath = saveBase64Image(parsed.b64, generatedDir, 'partial', parsed.mimeType)
      req.emit({
        requestId: req.requestId,
        sessionId: req.sessionId,
        itemId: req.itemId,
        type: 'partial_image',
        imagePath: partialPath,
        partialIndex: parsed.partialIndex
      })
    } else if (parsed.kind === 'completed') {
      for (const c of parsed.candidates) {
        if (c.b64) {
          const savedPath = saveBase64Image(c.b64, generatedDir, 'gen', c.mimeType)
          results.push({
            id: `img_${Date.now()}_${results.length}_${Math.random().toString(36).slice(2, 6)}`,
            path: savedPath,
            revisedPrompt: c.revisedPrompt
          })
        }
      }
    } else if (parsed.kind === 'error') {
      throw new Error(parsed.message)
    }
  }

  if (results.length === 0) {
    throw new Error('Responses API completed without returning an image_generation_call result')
  }
  return results
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function collectValidAttachmentDataUris(attachments?: AttachmentItem[]): string[] {
  const uris: string[] = []
  for (const att of attachments || []) {
    if (isLocalOnlyAttachment(att)) continue
    const p =
      att.selection?.submissionMode === 'inpaint_mask'
        ? att.path
        : att.selection?.extractedPath || att.path
    if (p && fs.existsSync(p)) {
      uris.push(fileToDataUri(p))
    }
  }
  return uris
}

async function extractImagesFromGenericResponse(
  json: Record<string, unknown>,
  generatedDir: string,
  signal?: AbortSignal
): Promise<GeneratedImageItem[]> {
  const candidates = extractRawImageCandidates(json)
  const saved: GeneratedImageItem[] = []
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]
    let savedPath: string | null = null
    if (c.b64) {
      savedPath = saveBase64Image(c.b64, generatedDir, 'gen', c.mimeType)
    } else if (c.url) {
      if (c.url.startsWith('data:')) {
        savedPath = saveBase64Image(c.url, generatedDir, 'gen', c.mimeType)
      } else {
        savedPath = await downloadImageToFile(c.url, generatedDir, signal)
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

/**
 * Google Gemini / Nano Banana Native Image Generation & Editing:
 * POST {baseUrl}/models/{model}:generateContent
 * Auth header: x-goog-api-key (plus optional Authorization Bearer on custom proxies)
 * Supports reference image attachments via inlineData, aspectRatio / imageSize imageConfig,
 * and base64 inlineData / inline_data response extraction.
 */
async function executeGeminiImageGeneration(
  req: GenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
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
    if (imgPath && fs.existsSync(imgPath)) {
      const buf = fs.readFileSync(imgPath)
      parts.push({
        inlineData: {
          mimeType: guessMimeType(imgPath),
          data: buf.toString('base64')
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
      return {
        contents: [{ role: 'user', parts }],
        generationConfig
      }
    }

    let res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildBody(Boolean(imgCfg.imageSize))),
      signal
    })

    // Some Nano Banana / Gemini models reject imageConfig.imageSize with 400 -> retry with aspectRatio only
    if (!res.ok && res.status === 400 && imgCfg.imageSize) {
      res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(false)),
        signal
      })
    }

    if (!res.ok) {
      throw new Error(await parseErrorResponse(res))
    }

    const json = (await res.json()) as Record<string, unknown>
    const batch = await extractImagesFromGenericResponse(json, generatedDir, signal)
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

/**
 * Volcengine Ark Image Generation (Doubao Seedream / Seedance):
 * POST {baseUrl}/images/generations (default https://ark.cn-beijing.volces.com/api/v3/images/generations)
 */
async function executeVolcengineImageGeneration(
  req: GenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const targetCount = Math.max(1, Math.min(10, params.n || 1))
  const refUris = collectValidAttachmentDataUris(params.attachments)
  const out: GeneratedImageItem[] = []

  // Some Seedream models return 1 image per request; loop cleanly until targetCount is met
  let remaining = targetCount
  let guard = 0
  while (remaining > 0 && guard < targetCount) {
    guard++
    const body: Record<string, unknown> = {
      model: params.model,
      prompt: params.prompt,
      response_format: 'url'
    }
    if (params.size && params.size !== 'auto') {
      body.size = params.size
    }
    if (refUris.length === 1) {
      body.image = refUris[0]
    } else if (refUris.length > 1) {
      body.image = refUris
    }

    const res = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal
    })

    if (!res.ok) {
      throw new Error(await parseErrorResponse(res))
    }

    const json = (await res.json()) as Record<string, unknown>
    const batch = await extractImagesFromGenericResponse(json, generatedDir, signal)
    if (batch.length === 0) {
      throw new Error('Volcengine Ark returned no image data')
    }
    out.push(...batch)
    remaining = targetCount - out.length
  }

  return out.slice(0, targetCount)
}

/**
 * Alibaba Cloud Bailian (DashScope) Image Generation (Wan / Wanx / HappyHorse / Qwen-Image):
 * - Multimodal sync/async endpoint: {baseUrl}/services/aigc/multimodal-generation/generation
 * - Text-to-image async endpoint:   {baseUrl}/services/aigc/text2image/image-synthesis
 * - Task polling endpoint:          {baseUrl}/tasks/{task_id}
 */
async function executeBailianImageGeneration(
  req: GenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const refUris = collectValidAttachmentDataUris(params.attachments)
  const modelLower = (params.model || '').toLowerCase()
  const useMultimodal =
    refUris.length > 0 ||
    modelLower.includes('wan2.6-image') ||
    modelLower.includes('wan2.7-image') ||
    modelLower.includes('qwen-image')

  const parameters: Record<string, unknown> = {
    n: Math.max(1, Math.min(4, params.n || 1))
  }
  if (params.size && params.size !== 'auto') {
    // DashScope uses W*H format (e.g. 1024*1024)
    parameters.size = params.size.replace(/x/i, '*')
  }

  let endpoint: string
  let body: Record<string, unknown>
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  }

  if (useMultimodal) {
    endpoint = `${baseUrl}/services/aigc/multimodal-generation/generation`
    const contentParts: Array<Record<string, unknown>> = refUris.map((uri) => ({ image: uri }))
    contentParts.push({ text: params.prompt })
    body = {
      model: params.model,
      input: {
        messages: [
          {
            role: 'user',
            content: contentParts
          }
        ]
      },
      parameters
    }
  } else {
    endpoint = `${baseUrl}/services/aigc/text2image/image-synthesis`
    headers['X-DashScope-Async'] = 'enable'
    body = {
      model: params.model,
      input: {
        prompt: params.prompt
      },
      parameters
    }
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal
  })

  if (!res.ok) {
    throw new Error(await parseErrorResponse(res))
  }

  let json = (await res.json()) as Record<string, unknown>
  const outputObj = json.output as Record<string, unknown> | undefined
  const taskId = typeof outputObj?.task_id === 'string' ? outputObj.task_id : ''

  // If async task_id returned, poll until SUCCEEDED/FAILED
  if (taskId) {
    const pollDeadline = Date.now() + 180_000
    while (Date.now() < pollDeadline) {
      await sleepAbortable(2000, signal)
      const pollRes = await fetch(`${baseUrl}/tasks/${encodeURIComponent(taskId)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`
        },
        signal
      })
      if (!pollRes.ok) {
        throw new Error(await parseErrorResponse(pollRes))
      }
      json = (await pollRes.json()) as Record<string, unknown>
      const outStatus = String((json.output as Record<string, unknown> | undefined)?.task_status || '').toUpperCase()
      if (outStatus === 'SUCCEEDED') {
        break
      }
      if (outStatus === 'FAILED' || outStatus === 'CANCELED') {
        const msg =
          (json.output as Record<string, unknown> | undefined)?.message ||
          json.message ||
          `DashScope task ${outStatus}`
        throw new Error(String(msg))
      }
    }
  }

  const saved = await extractImagesFromGenericResponse(json, generatedDir, signal)
  if (saved.length === 0) {
    throw new Error('Alibaba Bailian (DashScope) completed without returning image URLs')
  }
  return saved
}

/**
 * SCNet (国家超算互联网) Image Generation:
 * Default POST https://api.scnet.cn/api/llm/v1/images/generations
 * Primary payload: { model, input: { prompt, image? }, parameters: { size?, n } }
 * Automatic fallback to OpenAI-compat flat JSON if custom gateway expects { model, prompt, size, n }.
 */
async function executeScnetImageGeneration(
  req: GenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const refUris = collectValidAttachmentDataUris(params.attachments)
  const n = Math.max(1, Math.min(4, params.n || 1))

  const input: Record<string, unknown> = { prompt: params.prompt }
  if (refUris.length === 1) input.image = refUris[0]
  else if (refUris.length > 1) input.images = refUris

  const parameters: Record<string, unknown> = { n }
  if (params.size && params.size !== 'auto') {
    parameters.size = params.size
  }

  let res = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: params.model,
      input,
      parameters
    }),
    signal
  })

  // Fallback for OpenAI-style SCNet proxy endpoints if structured input is rejected with 400/422
  if (!res.ok && (res.status === 400 || res.status === 422)) {
    const fallbackBody: Record<string, unknown> = {
      model: params.model,
      prompt: params.prompt,
      n
    }
    if (params.size && params.size !== 'auto') fallbackBody.size = params.size
    if (refUris.length > 0) fallbackBody.image = refUris[0]

    const retryRes = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(fallbackBody),
      signal
    })
    if (retryRes.ok) {
      res = retryRes
    }
  }

  if (!res.ok) {
    throw new Error(await parseErrorResponse(res))
  }

  const json = (await res.json()) as Record<string, unknown>
  const saved = await extractImagesFromGenericResponse(json, generatedDir, signal)
  if (saved.length === 0) {
    throw new Error('SCNet image endpoint returned no image URLs or data')
  }
  return saved
}

function parseWxH(sizeStr: string | undefined): { width: number; height: number } {
  const m = /^(\d+)\s*[x*×]\s*(\d+)$/i.exec((sizeStr || '').trim())
  if (m) {
    return {
      width: Math.max(256, Math.min(2048, parseInt(m[1], 10))),
      height: Math.max(256, Math.min(2048, parseInt(m[2], 10)))
    }
  }
  return { width: 1024, height: 1024 }
}

/**
 * F11: Local ComfyUI Native Image Generation Adapter (100% offline/intranet).
 * Queues a clean Checkpoint -> CLIPTextEncode (+/-) -> KSampler -> VAEDecode -> SaveImage graph
 * against `${baseUrl}/prompt`, polls `/history/{prompt_id}`, and fetches PNGs from `/view`.
 */
async function executeComfyUiImageGeneration(
  req: GenerateImagesParams,
  baseUrl: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const { width, height } = parseWxH(params.size)
  const batchSize = Math.max(1, Math.min(4, params.n || 1))
  const seed =
    typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? Math.max(0, Math.floor(params.seed))
      : Math.floor(Math.random() * 2_147_483_647)

  let ckptName = params.model
  if (!ckptName || ckptName === 'comfyui-default-checkpoint') {
    const infoRes = await fetch(`${baseUrl}/object_info/CheckpointLoaderSimple`, { signal })
    if (infoRes.ok) {
      const infoJson = (await infoRes.json()) as Record<string, any>
      const list = infoJson?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0]
      if (Array.isArray(list) && list.length > 0) {
        ckptName = String(list[0])
      }
    }
  }

  const graph = {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: 24,
        cfg: 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0]
      }
    },
    '4': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: ckptName }
    },
    '5': {
      class_type: 'EmptyLatentImage',
      inputs: { width, height, batch_size: batchSize }
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: { text: params.prompt, clip: ['4', 1] }
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.negativePrompt || 'lowres, blurry, watermark, extra fingers, deformed',
        clip: ['4', 1]
      }
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: { samples: ['3', 0], vae: ['4', 2] }
    },
    '9': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'Aritsia', images: ['8', 0] }
    }
  }

  const clientId = `aritsia_${Date.now()}`
  const queueRes = await fetch(`${baseUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: clientId }),
    signal
  })
  if (!queueRes.ok) {
    throw new Error(`ComfyUI /prompt failed: ${await parseErrorResponse(queueRes)}`)
  }
  const queueJson = (await queueRes.json()) as { prompt_id?: string }
  const promptId = queueJson.prompt_id
  if (!promptId) {
    throw new Error('ComfyUI did not return a prompt_id')
  }

  const deadline = Date.now() + 240_000
  let outputs: Array<{ filename: string; subfolder?: string; type?: string }> = []
  while (Date.now() < deadline) {
    await sleepAbortable(1200, signal)
    const histRes = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, { signal })
    if (!histRes.ok) continue
    const histJson = (await histRes.json()) as Record<string, any>
    const entry = histJson[promptId]
    if (entry?.outputs) {
      for (const nodeOut of Object.values(entry.outputs as Record<string, any>)) {
        if (Array.isArray(nodeOut?.images)) {
          outputs.push(...nodeOut.images)
        }
      }
      if (outputs.length > 0) break
    }
  }

  if (outputs.length === 0) {
    throw new Error('ComfyUI generation timed out or produced no images')
  }

  const saved: GeneratedImageItem[] = []
  for (const out of outputs) {
    const viewUrl = `${baseUrl}/view?filename=${encodeURIComponent(out.filename)}&subfolder=${encodeURIComponent(out.subfolder || '')}&type=${encodeURIComponent(out.type || 'output')}`
    const filePath = await downloadImageToFile(viewUrl, generatedDir, signal)
    saved.push({
      id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      path: filePath
    })
  }
  return saved
}

/**
 * F11: Local Stable Diffusion WebUI (Automatic1111 / Forge) Adapter.
 * Automatically uses `/sdapi/v1/txt2img` or `/sdapi/v1/img2img` (with optional inpaint mask).
 */
async function executeSdWebUiImageGeneration(
  req: GenerateImagesParams,
  baseUrl: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const { width, height } = parseWxH(params.size)
  const batchSize = Math.max(1, Math.min(4, params.n || 1))
  const seed =
    typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? Math.floor(params.seed)
      : -1

  const validAtts = (params.attachments || []).filter((a) => !isLocalOnlyAttachment(a))
  const firstRef = validAtts[0]
  const refPath = firstRef
    ? firstRef.selection?.submissionMode === 'inpaint_mask'
      ? firstRef.path
      : firstRef.selection?.extractedPath || firstRef.path
    : null
  const maskPath =
    firstRef?.selection?.submissionMode === 'inpaint_mask'
      ? firstRef.selection.inpaintMaskPath
      : null

  const useImg2Img = Boolean(refPath && fs.existsSync(refPath))
  const endpoint = useImg2Img ? `${baseUrl}/sdapi/v1/img2img` : `${baseUrl}/sdapi/v1/txt2img`
  const body: Record<string, unknown> = {
    prompt: params.prompt,
    negative_prompt: params.negativePrompt || '',
    width,
    height,
    batch_size: batchSize,
    steps: 24,
    cfg_scale: 7,
    seed
  }
  if (params.model && params.model !== 'sd-webui-active-model') {
    body.override_settings = { sd_model_checkpoint: params.model }
  }
  if (useImg2Img && refPath) {
    body.init_images = [fs.readFileSync(refPath).toString('base64')]
    body.denoising_strength = 0.65
    if (maskPath && fs.existsSync(maskPath)) {
      body.mask = fs.readFileSync(maskPath).toString('base64')
      body.inpainting_fill = 1
      body.inpaint_full_res = true
    }
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  })
  if (!res.ok) {
    throw new Error(`SD WebUI ${useImg2Img ? 'img2img' : 'txt2img'} failed: ${await parseErrorResponse(res)}`)
  }
  const json = (await res.json()) as { images?: string[] }
  const imgs = Array.isArray(json.images) ? json.images : []
  if (imgs.length === 0) {
    throw new Error('SD WebUI returned no images')
  }
  return imgs.slice(0, batchSize).map((b64) => ({
    id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    path: saveBase64Image(b64, generatedDir, 'sdwebui', 'image/png')
  }))
}
