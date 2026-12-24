import {
  ImageDelivery, ImageDecoder, isOpenRouterImageApi, openRouterImageBody, scnetInput,
  jsonHeaders, imageToolBody, requestImageMode, streamArk, streamImages, type DeliveryMode, type ImageProtocol
} from './image-delivery'
import type { NetworkRecorder } from '@shared/request-audit'
import type { ToolRejectionHandler } from './tool-audit'
import { modelTrace, NetworkTrace } from './network-trace'
/**
 * Platform-agnostic OpenAI / Multi-Provider Text & Image client for Android WebView,
 * routed through Kotlin OkHttp 4 (zero WebView CORS issues, native SSE streaming & multipart uploads).
 */
import { textInstructions } from '@shared/agent-instructions'
import type {
  ApiEndpointConfig,
  AppSettings,
  AttachmentItem,
  ControlMode,
  GeneratedImageItem,
  ImageGenEvent,
  ImageGenerationParams,
  IterationGoal,
  ModelCatalog,
  TextStreamEvent,
  TimelineItem,
  TokenUsageInfo,
  TraceEvent
} from '@shared/types'
import {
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
  parseBase64ImageData,
  supportsGptImageStreaming
} from '@shared/image-response'
import {
  buildOfficeAttachmentContextText,
  HttpRequestError,
  isLocalOnlyAttachment,
  pruneHistoryForPrompt,
  resolveEffectiveImageConfig,
  resolveEffectiveTextConfig,
  retryEvent,
  supportsGeminiLayers,
  sleepAbortable,
  withAutoRetry
} from './pure-engine'
import { basename, guessImageMimeType, joinPath } from './path-utils'
import { buildOfficeWorkingCopyContext } from './office-tools'
import { buildGeneratedImageContext, getReferenceImageMimeType } from './generated-image-tools'
import { prepareMessageTurn, runTextTurn, TextRequestError, type TextFrameDisposition, type TextProtocol, type TextSseEvent } from './text-turn'
import { geminiEndpoint, geminiHeaders, geminiImageBody } from './gemini'
import { collectGeminiImages, geminiHttpFailure } from './gemini-images'
import { listRemoteModels } from './model-discovery'
import { generateComfyUi } from './comfyui'
import { generateSdWebUi, isLocalImageApi, localCheckpoints } from './local-images'
import { localJson } from './android/local-images'
import { validateEndpointBaseUrl } from '@shared/security'
import { runContextCompaction } from './compaction'
import { invokeNative, nativeTransfer, onNativeEvent, type NativeHttpResponse, type NativeSsePayload } from './native-protocol'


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

async function fileToDataUri(filePath: string, mime = guessImageMimeType(filePath)): Promise<string> {
  const b64 = await invokeNative<string>('fs.readBase64', { path: filePath })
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
    `${prefix}_${crypto.randomUUID()}.${parsed.ext}`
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
    `gen_${crypto.randomUUID()}.png`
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
      uris.push(await fileToDataUri(p, getReferenceImageMimeType(att, p)))
    }
  }
  return uris
}

export async function fetchModelsNative(
  config: ApiEndpointConfig & { imageApiType?: string },
  fallbackBaseUrl: string = OFFICIAL_OPENAI_BASE_URL,
  audit?: NetworkRecorder,
  probe?: { expectedModel?: string }
): Promise<ModelCatalog> {
  const baseUrl = normalizeBaseUrl(config.useCustomBaseUrl, config.customBaseUrl, fallbackBaseUrl)
  const endpoint = validateEndpointBaseUrl(baseUrl)
  if (!endpoint.ok) throw new Error(endpoint.error || 'Invalid API endpoint URL')
  const key = config.apiKey.trim()
  if (!key && !endpoint.isLocalLoopback && !isLocalImageApi(config.imageApiType)) throw new Error('API key is empty')

  const trace = new NetworkTrace(audit, {
    kind: probe ? 'probe' : 'models', model: probe?.expectedModel ?? '', providerName: '', apiKey: key
  })
  const local = config.imageApiType
  if (isLocalImageApi(local)) {
    return trace.discover(async () => {
      const url = baseUrl + (local === 'comfyui' ? '/object_info/CheckpointLoaderSimple' : '/sdapi/v1/sd-models')
      const all = localCheckpoints(local, await localJson(trace)(url, new AbortController().signal))
      if (!all.length) all.push(local === 'comfyui' ? 'comfyui-default-checkpoint' : 'sd-webui-active-model')
      return { all, textModels: [], imageModels: all }
    })
  }
  return trace.discover(() => listRemoteModels(baseUrl, key, fallbackBaseUrl, async (url, headers) => {
    const res = await nativeHttp(trace, {
      requestId: crypto.randomUUID(), url, method: 'GET', headers, noRedirect: true, timeoutMs: 30_000
    })
    if (!res.ok) throw new HttpRequestError(res.status, parseHttpErrorText(res.status, res.text || res.error || ''))
    return JSON.parse(res.text || '{}')
  }))
}

export function runContextCompactionNative(params: {
  audit?: NetworkRecorder
  settings: AppSettings
  providerId?: string
  model: string
  items: TimelineItem[]
  requestId?: string
}) {
  const endpoint = resolveEffectiveTextConfig(params.settings, params.providerId)
  const trace = modelTrace(params, 'text', params.model, endpoint.apiKey)
  return runContextCompaction({
    endpoint, trace,
    model: params.model,
    items: params.items,
    strategy: params.settings.compactionStrategy
  }, async ({ url, headers, body }) => {
    const res = await invokeNative<NativeHttpResponse>('http.request', {
      requestId: params.requestId ?? crypto.randomUUID(),
      method: 'POST',
      url,
      headers,
      body
    })
    trace.received(res.status, !res.ok ? res.text : undefined)
    if (!res.ok) throw new HttpRequestError(res.status, parseHttpErrorText(res.status, res.text || res.error || ''))
    if (!res.text) throw new Error('Context compaction returned no summary.')
    return JSON.parse(res.text)
  })
}

export type NativeToolCallExecutor = (
  callId: string,
  name: string,
  rawArgs: string
) => Promise<{ ok: boolean; summary: string; payload: Record<string, unknown> }>

export interface NativeStreamTextParams {
  audit?: NetworkRecorder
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
  maxToolCalls?: number
  systemPromptOverride?: string
  activeGoal?: IterationGoal | null
  history: TimelineItem[]
  generatedDir: string
  generatedImages?: Map<string, GeneratedImageItem>
  signal: AbortSignal
  emit: (ev: TextStreamEvent) => void
  onTrace?: (ev: TraceEvent) => void
  executeTool?: NativeToolCallExecutor
  onToolRejected?: ToolRejectionHandler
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
    textProtocol?: TextProtocol
    imageProtocol?: ImageProtocol | 'gemini'
    imageCount?: number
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
      ...(req.textProtocol ? { textProtocol: req.textProtocol } : {}),
      ...(req.imageProtocol ? { imageProtocol: req.imageProtocol, imageCount: req.imageCount } : {}),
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
  const endpoint = validateEndpointBaseUrl(cfg.baseUrl)
  if (!endpoint.ok) throw new Error(endpoint.error || 'Invalid Text API Base URL')
  if (!cfg.apiKey && !endpoint.isLocalLoopback) throw new Error('Text API key is not configured')
  if (cfg.apiType === 'responses') return executeResponsesNative(params, cfg.baseUrl, cfg.apiKey)
  return executeMessageStreamNative(params, cfg.baseUrl, cfg.apiKey, cfg.apiType)
}

async function fetchTextStreamNative(
  trace: NetworkTrace,
  url: string,
  apiKey: string,
  protocol: TextProtocol,
  signal: AbortSignal,
  body: Record<string, unknown>,
  requestId: string,
  consume: (event: TextSseEvent) => TextFrameDisposition
): Promise<string | undefined> {
  const response = await streamSseViaNative({
    requestId, url, textProtocol: protocol,
    headers: protocol === 'gemini'
      ? geminiHeaders(url, apiKey)
      : { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, signal, consume)
  trace.received(response.status, response.errorText)
  if (!response.ok) throw new TextRequestError(response.status, parseHttpErrorText(response.status, response.errorText || ''))
  return response.isJsonFallback ? response.text ?? '' : undefined
}

async function executeResponsesNative(
  params: NativeStreamTextParams,
  baseUrl: string,
  apiKey: string
): Promise<NativeStreamTextOutcome> {
  const mode: ControlMode = params.controlMode || 'read_only'
  const basePrompt = textInstructions(params.systemPromptOverride)
  const systemText = `${basePrompt}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`

  const inputMessages: Array<Record<string, unknown>> = [
    { role: 'developer', content: [{ type: 'input_text', text: systemText }] }
  ]

  const prunedHistory = pruneHistoryForPrompt(params.history, 6, params.settings.compactionStrategy)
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
      const text = [item.content.trim(), buildOfficeWorkingCopyContext(item), buildGeneratedImageContext(item)].filter(Boolean).join('\n\n')
      if (text) inputMessages.push({
        role: 'assistant',
        content: [{ type: 'output_text', text }]
      })
    } else if (item.role === 'image_result' && item.images && item.images.length > 0) {
      const roundTag = item.iterationRound ? ` (Iteration Round ${item.iterationRound})` : ''
      const content: Array<Record<string, unknown>> = [
        {
          type: 'input_text',
          text: `[Generated image${roundTag} in timeline with prompt: "${item.imageParams?.prompt || item.content}"]\n${buildGeneratedImageContext(item)}`
        }
      ]
      const firstImg = item.images.find((img) => img.receipt?.stage === 'final') || item.images[0]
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

  const requestFields: Record<string, unknown> = {}
  if (profile.maxOutputTokens > 0) requestFields.max_output_tokens = profile.maxOutputTokens
  if (profile.supportsReasoning && effectiveEffort && effectiveEffort !== 'off') {
    requestFields.reasoning = { effort: effectiveEffort, summary: 'auto' }
  }
  const trace = modelTrace(params, 'text', params.model, apiKey, prunedHistory.flatMap((it) => it.attachments ?? []))
  return runTextTurn({
    ...params,
    protocol: 'responses',
    network: { trace, url: baseUrl + '/responses' },
    initialInput: inputMessages,
    requestFields,
    tools,
    maxToolCalls: params.maxToolCalls ?? params.settings.budgetLimits?.maxToolCallsPerTask,
    preferPreviousResponseId: new URL(baseUrl).hostname === 'api.openai.com',
    saveInlineImage: (base64) => saveBase64ImageNative(base64, params.generatedDir, 'resp_img'),
    generatedImages: params.generatedImages,
    request: (body, requestId, consume) =>
      fetchTextStreamNative(trace, baseUrl + '/responses', apiKey, 'responses', params.signal, body, requestId, consume)
  })
}

async function executeMessageStreamNative(
  params: NativeStreamTextParams,
  baseUrl: string,
  apiKey: string,
  protocol: 'chat_completions' | 'gemini'
): Promise<NativeStreamTextOutcome> {
  const mode: ControlMode = params.controlMode || 'read_only'
  const basePrompt = textInstructions(params.systemPromptOverride)
  const systemText = `${basePrompt}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`

  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: systemText }]
  const prunedHistory = pruneHistoryForPrompt(params.history, 6, params.settings.compactionStrategy)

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
      const text = [item.content.trim(), buildOfficeWorkingCopyContext(item), buildGeneratedImageContext(item)].filter(Boolean).join('\n\n')
      if (text) messages.push({ role: 'assistant', content: text })
    } else if (item.role === 'image_result' && item.images && item.images.length > 0) {
      const roundTag = item.iterationRound ? ` (Iteration Round ${item.iterationRound})` : ''
      const parts: Array<Record<string, unknown>> = [
        {
          type: 'text',
          text: `[Generated image${roundTag} in timeline with prompt: "${item.imageParams?.prompt || item.content}"]\n${buildGeneratedImageContext(item)}`
        }
      ]
      const firstImg = item.images.find((img) => img.receipt?.stage === 'final') || item.images[0]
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

  const { url, ...request } = prepareMessageTurn(protocol, baseUrl, messages, tools, profile, effectiveEffort)
  const trace = modelTrace(params, 'text', params.model, apiKey, prunedHistory.flatMap((it) => it.attachments ?? []))
  return runTextTurn({
    ...params,
    ...request,
    network: { trace, url },
    protocol,
    maxToolCalls: params.maxToolCalls ?? params.settings.budgetLimits?.maxToolCallsPerTask,
    request: (body, requestId, consume) =>
      fetchTextStreamNative(trace, url, apiKey, protocol, params.signal, body, requestId, consume)
  })
}

// --- Multi-Provider Native Image Generation ---

export interface NativeGenerateImagesParams {
  singleAttempt?: boolean
  safeRetryOnly?: boolean
  audit?: NetworkRecorder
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

type TracedImages = NativeGenerateImagesParams & { trace: NetworkTrace; delivery: ImageDelivery; mode: DeliveryMode }

function nativeHttp(trace: NetworkTrace, input: Record<string, unknown> & { url: string; method: string }) {
  return trace.send(input, () => invokeNative<NativeHttpResponse>('http.request', input))
}

function nativeImageHttp(req: TracedImages, input: Record<string, unknown> & { url: string; method: string }) {
  return nativeTransfer(req.signal, (requestId) => nativeHttp(req.trace, { ...input, requestId }))
}

function nativeDecoder(req: TracedImages, protocol: ImageProtocol, count = 1) {
  return new ImageDecoder(req.delivery, async (c, stage) => {
    if (c.b64) return saveBase64ImageNative(c.b64, req.generatedDir, stage === 'preview' ? 'partial' : 'gen', c.mimeType)
    return req.trace.download(c.url!, () => nativeTransfer(req.signal, id => downloadImageNative(c.url!, req.generatedDir, id)))
  }, protocol, count)
}

type NativeImagePost = Pick<Parameters<typeof streamSseViaNative>[0], 'url' | 'headers' | 'body' | 'multipart'>

async function nativeImageStream(req: TracedImages, input: NativeImagePost, protocol: ImageProtocol | 'gemini',
  onFrame: (frame: { data: string; event?: string }) => Promise<boolean>, count = 1, decoder?: ImageDecoder) {
  const post = { ...input, requestId: req.requestId + '_sse', imageProtocol: protocol, imageCount: count }
  // Native events are synchronous notifications. Drain accepted frames in order even on timeout or abort.
  let pending = Promise.resolve()
  let failure: unknown
  let terminal = false
  const response = await req.trace.send(post, async () => {
    try {
      return await streamSseViaNative(post, req.signal, (frame) => {
        pending = pending.then(async () => {
          if (!terminal && !failure) terminal = await onFrame(frame)
        }).catch((error) => { failure = error })
      })
    } finally {
      await pending
    }
  })
  if (failure) throw failure
  if (!response.ok && decoder) return decoder.httpFailure(response.status, response.errorText || '')
  if (!response.ok && protocol === 'gemini') return geminiHttpFailure(response.status, response.errorText || '', onFrame)
  if (!response.ok) throw new HttpRequestError(response.status, parseHttpErrorText(response.status, response.errorText || ''))
  return response.isJsonFallback ? response.text : undefined
}

async function nativeImageResponse(req: TracedImages, protocol: ImageProtocol, stream: boolean,
  input: NativeImagePost, count = 1) {
  const decoder = nativeDecoder(req, protocol, count)
  if (stream) {
    const text = await nativeImageStream(req, input, protocol, (ev) => decoder.event(ev), count, decoder)
    if (text) await decoder.json(JSON.parse(text))
  } else {
    const res = await nativeImageHttp(req, { ...input, method: 'POST' })
    if (!res.ok) return decoder.httpFailure(res.status, res.text || res.error || '')
    await decoder.json(JSON.parse(res.text))
  }
  return decoder.finish()
}

export async function runImageGenerationNativeWithRetry(
  request: NativeGenerateImagesParams
): Promise<GeneratedImageItem[]> {
  const delivery = new ImageDelivery(request)
  return delivery.run(() => generateNativeImages(request, delivery))
}

async function generateNativeImages(request: NativeGenerateImagesParams, delivery: ImageDelivery) {
  const cfg = resolveEffectiveImageConfig(request.settings, request.providerId)
  const trace = modelTrace(request, 'image', request.params.model, cfg.apiKey, request.params.attachments)
  const req = { ...request, trace, delivery, mode: cfg.imageDelivery }
  if (req.params.geminiLayerMode && !supportsGeminiLayers(req.settings, req.params.model, req.providerId)) {
    throw new Error('Layered image generation requires Gemini Nano Banana 3 with Google generateContent.')
  }
  const endpoint = validateEndpointBaseUrl(cfg.baseUrl)
  if (!endpoint.ok) throw new Error(endpoint.error || 'Invalid Image API Base URL')
  if (!cfg.apiKey && !isLocalImageApi(cfg.apiType)) throw new Error('Image API key is not configured')

  req.emit({
    requestId: req.requestId,
    sessionId: req.sessionId,
    itemId: req.itemId,
    type: 'start'
  })

  if (cfg.apiType === 'gemini') return trace.run(() => executeGeminiImageNative(req, cfg.baseUrl, cfg.apiKey))
  const { result } = await withAutoRetry(
    () => trace.run(async () => {
      switch (cfg.apiType) {
        case 'responses':
          return await executeResponsesImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'volcengine':
          return await executeVolcengineImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'bailian':
          return await executeBailianImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'scnet':
          return await executeScnetImageNative(req, cfg.baseUrl, cfg.apiKey)
        case 'comfyui':
          return generateComfyUi(req, cfg.baseUrl, {
            json: localJson(trace),
            download: url => trace.download(url, () =>
              nativeTransfer(req.signal, id => downloadImageNative(url, req.generatedDir, id)))
          })
        case 'sd_webui':
          return generateSdWebUi(req, cfg.baseUrl, {
            json: localJson(trace),
            read: path => invokeNative<string>('fs.readBase64', { path }),
            write: data => saveBase64ImageNative(data, req.generatedDir, 'sdwebui')
          })
        case 'images':
        default:
          return await executeImagesApiNative(req, cfg.baseUrl, cfg.apiKey)
      }
    }),
    {
      signal: req.signal,
      shouldRetry: error => delivery.canRetry(error) && !delivery.hasFinal,
      onRetry: (attempt, _delay, error, limit) => {
        delivery.retry()
        req.emit({
          requestId: req.requestId,
          sessionId: req.sessionId,
          itemId: req.itemId,
          ...retryEvent(attempt, limit, error, trace)
        })
      }
    }
  )
  return result
}

async function executeImagesApiNative(
  req: TracedImages,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params } = req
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

  const wantStreaming = streamImages(req.mode, params.model)
  const gpt = supportsGptImageStreaming(params.model)
  const legacy = /dall-e-[23]/i.test(params.model)
  if (isOpenRouterImageApi(baseUrl)) {
    const refs = await collectValidAttachmentDataUrisNative(validAttachments)
    return requestImageMode(req.mode, wantStreaming, req.delivery, (stream) =>
      nativeImageResponse(req, 'images', stream, {
        url: baseUrl + '/images/generations', headers: jsonHeaders(apiKey),
        body: openRouterImageBody(params, refs, stream)
      }, params.n))
  }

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
    if (legacy) fields.response_format = 'b64_json'
    if (gpt) fields.output_format = 'png'
    if (withStream) {
      fields.stream = 'true'
      if (gpt) fields.partial_images = '2'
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
        mimeType: getReferenceImageMimeType(att, p) || guessImageMimeType(p)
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
    if (legacy) body.response_format = 'b64_json'
    if (gpt) body.output_format = 'png'
    if (withStream) {
      body.stream = true
      if (gpt) body.partial_images = 2
    }
    return JSON.stringify(body)
  }

  return requestImageMode(req.mode, wantStreaming, req.delivery, async (stream) =>
    nativeImageResponse(req, 'images', stream, validAttachments.length === 0
      ? { url: baseUrl + '/images/generations', headers: jsonHeaders(apiKey), body: buildJsonBody(stream) }
      : { url: baseUrl + '/images/edits', headers: { Authorization: 'Bearer ' + apiKey }, multipart: await buildMultipart(stream) },
      params.n))
}

async function executeResponsesImageNative(
  req: TracedImages,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params } = req
  const content: Array<Record<string, unknown>> = [{ type: 'input_text', text: params.prompt }]
  for (const uri of await collectValidAttachmentDataUrisNative(params.attachments)) {
    content.push({ type: 'input_image', image_url: uri, detail: 'high' })
  }

  return requestImageMode(req.mode, req.mode !== 'json', req.delivery, (stream) =>
    nativeImageResponse(req, 'responses', stream, {
      url: baseUrl + '/responses', headers: jsonHeaders(apiKey),
      body: JSON.stringify(imageToolBody(params, req.settings.defaultTextModel || params.model, content, stream))
    }))
}

async function executeVolcengineImageNative(
  req: TracedImages,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params } = req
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
      response_format: 'b64_json'
    }
    if (params.size && params.size !== 'auto') body.size = params.size
    if (refUris.length === 1) body.image = refUris[0]
    else if (refUris.length > 1) body.image = refUris

    const batch = await requestImageMode(req.mode, streamArk(req.mode, params.model), req.delivery, (stream) =>
      nativeImageResponse(req, 'ark', stream, {
        url: baseUrl + '/images/generations', headers: jsonHeaders(apiKey),
        body: JSON.stringify(stream ? { ...body, stream } : body)
      }))
    out.push(...batch)
    remaining = targetCount - out.length
  }
  return out.slice(0, targetCount)
}

async function executeBailianImageNative(
  req: TracedImages,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, signal } = req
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

  if (modelLower.includes('wan2.6-image') && refUris.length === 0) {
    headers['X-DashScope-Sse'] = 'enable'
    delete parameters.n
    parameters.enable_interleave = true
    parameters.stream = true
    parameters.max_images = Math.max(1, Math.min(4, params.n))
    return nativeImageResponse(req, 'bailian', true, { url: endpoint, headers, body: JSON.stringify(body) })
  }

  const res = await nativeImageHttp(req, {
    url: endpoint,
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new HttpRequestError(res.status, parseHttpErrorText(res.status, res.text || res.error || ''))

  let json = JSON.parse(res.text || '{}') as Record<string, unknown>
  const taskId =
    typeof (json.output as Record<string, unknown> | undefined)?.task_id === 'string'
      ? String((json.output as Record<string, unknown>).task_id)
      : ''

  if (taskId) {
    req.delivery.markAccepted()
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      await sleepAbortable(2000, signal)
      const pollRes = await nativeImageHttp(req, {
        url: `${baseUrl}/tasks/${encodeURIComponent(taskId)}`,
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` }
      })
      if (!pollRes.ok) {
        throw new HttpRequestError(pollRes.status, parseHttpErrorText(pollRes.status, pollRes.text || pollRes.error || ''))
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

  const decoder = nativeDecoder(req, 'bailian')
  await decoder.json(json)
  return decoder.finish()
}

async function executeScnetImageNative(
  req: TracedImages,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params } = req
  const refUris = await collectValidAttachmentDataUrisNative(params.attachments)
  const { input, parameters } = scnetInput(params, refUris)
  const { n } = parameters

  let res = await nativeImageHttp(req, {
    url: `${baseUrl}/images/generations`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ model: params.model, input, parameters })
  })

  if (req.delivery.canChangeRoute && !res.ok && (res.status === 400 || res.status === 422)) {
    const fb: Record<string, unknown> = { model: params.model, prompt: params.prompt, n }
    if (params.size && params.size !== 'auto') fb.size = params.size
    if (refUris.length > 0) fb.image = refUris[0]
    const retryRes = await nativeImageHttp(req, {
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

  if (!res.ok) throw new HttpRequestError(res.status, parseHttpErrorText(res.status, res.text || res.error || ''))
  const json = JSON.parse(res.text || '{}') as Record<string, unknown>
  const decoder = nativeDecoder(req, 'scnet')
  await decoder.json(json)
  return decoder.finish()
}

/**
 * Google Gemini / Nano Banana Native Image Generation & Editing on Android (OkHttp 4):
 * POST {baseUrl}/models/{model}:generateContent
 */
async function executeGeminiImageNative(
  req: TracedImages,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir } = req
  const stream = req.mode === 'stream'
  const endpoint = geminiEndpoint(baseUrl, params.model, stream)
  const parts: Array<Record<string, unknown>> = []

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
          mimeType: getReferenceImageMimeType(att, imgPath) || guessImageMimeType(imgPath),
          data: b64
        }
      })
    }
  }

  const headers = geminiHeaders(baseUrl, apiKey)
  const body = JSON.stringify(geminiImageBody(params, parts))
  return collectGeminiImages(req, async (accept) => {
    if (stream) return nativeImageStream(req, { url: endpoint, headers, body }, 'gemini', accept)
    const res = await nativeImageHttp(req, {
      url: endpoint, method: 'POST', headers, body
    })
    req.signal.throwIfAborted()
    if (!res.ok) return geminiHttpFailure(res.status, res.text || res.error || '', accept)
    return res.text
  }, async (fileName, source) => {
    const filePath = joinPath(generatedDir, fileName)
    if ('url' in source) {
      await req.trace.download(source.url, () =>
        nativeTransfer(req.signal, (requestId) => invokeNative('http.downloadFile', { requestId, url: source.url, destPath: filePath })))
    } else {
      await invokeNative('fs.writeBase64', { path: filePath, base64: source.base64 })
    }
    return filePath
  })
}
