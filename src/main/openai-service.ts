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
  TextStreamEvent,
  TimelineItem,
  TokenUsageInfo
} from '@shared/types'
import { normalizeBaseUrl, resolveModelProfile } from '@shared/models'
import {
  buildModeSystemInstruction,
  getChatCompletionsTools,
  getResponsesApiTools
} from '@shared/agent-tools'
import { withAutoRetry } from './retry'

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
    if (json?.error?.message) return `${res.status}: ${json.error.message}`
  } catch {
    // raw text
  }
  return `HTTP ${res.status}: ${text.slice(0, 400)}`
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

export async function fetchOpenAIModels(config: ApiEndpointConfig): Promise<FetchModelsResult> {
  const baseUrl = normalizeBaseUrl(config.useCustomBaseUrl, config.customBaseUrl)
  const key = config.apiKey.trim()
  if (!key) {
    throw new Error('API key is empty')
  }

  const res = await fetch(`${baseUrl}/models`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json'
    }
  })

  if (!res.ok) {
    throw new Error(await parseErrorResponse(res))
  }

  const json = (await res.json()) as { data?: Array<{ id: string }> }
  const ids = (json.data || []).map((m) => m.id).filter(Boolean)
  return { all: ids }
}

const ART_SYSTEM_PROMPT = `You are Aritsia, a professional game art AI co-pilot embedded in a desktop art studio client.
Help artists analyze PSD layers, sketches, color palettes, lighting, anatomy, silhouette, materials, and game-ready compositions.
When drafting prompts for OpenAI image generation models (like gpt-image-1 / gpt-image-1.5), provide clear, detailed, well-structured visual prompts (subject, pose, framing, lighting, palette, rendering style, clean edges/transparency when requested) so the artist can right-click and extract the prompt directly into Image Generation mode.`

function resolveEffectiveTextConfig(settings: AppSettings) {
  return {
    apiKey: settings.textApi.apiKey.trim(),
    apiType: settings.textApi.apiType,
    baseUrl: normalizeBaseUrl(settings.textApi.useCustomBaseUrl, settings.textApi.customBaseUrl)
  }
}

function resolveEffectiveImageConfig(settings: AppSettings) {
  const apiKey = settings.useSameApiKey
    ? settings.textApi.apiKey.trim()
    : settings.imageApi.apiKey.trim()
  return {
    apiKey,
    apiType: settings.imageApi.apiType,
    baseUrl: normalizeBaseUrl(settings.imageApi.useCustomBaseUrl, settings.imageApi.customBaseUrl)
  }
}

function getSendableAttachmentPaths(attachments?: AttachmentItem[]): string[] {
  if (!attachments || attachments.length === 0) return []
  const paths: string[] = []
  for (const att of attachments) {
    const p = att.selection?.extractedPath || att.path
    if (p && fs.existsSync(p)) {
      paths.push(p)
    }
  }
  return paths
}

export type ToolCallExecutor = (
  callId: string,
  name: string,
  rawArgs: string
) => Promise<{ ok: boolean; summary: string; payload: Record<string, unknown> }>

export interface StreamTextParams {
  requestId: string
  sessionId: string
  itemId: string
  settings: AppSettings
  model: string
  reasoningEffort?: string
  controlMode?: ControlMode
  activeGoal?: IterationGoal | null
  history: TimelineItem[]
  generatedDir: string
  signal: AbortSignal
  emit: (ev: TextStreamEvent) => void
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
  const cfg = resolveEffectiveTextConfig(params.settings)
  if (!cfg.apiKey) {
    throw new Error('Text API key is not configured')
  }

  const { result } = await withAutoRetry(
    async () => {
      if (cfg.apiType === 'responses') {
        return await executeResponsesTextStream(params, cfg.baseUrl, cfg.apiKey)
      }
      return await executeChatCompletionsStream(params, cfg.baseUrl, cfg.apiKey)
    },
    {
      signal: params.signal,
      onRetry: (attempt, delayMs, error) => {
        params.emit({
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
  const systemText = `${ART_SYSTEM_PROMPT}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`

  const inputMessages: Array<Record<string, unknown>> = [
    {
      role: 'developer',
      content: [{ type: 'input_text', text: systemText }]
    }
  ]

  for (const item of params.history) {
    if (item.role === 'user' && item.mode === 'text') {
      const content: Array<Record<string, unknown>> = []
      if (item.content.trim()) {
        content.push({ type: 'input_text', text: item.content })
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
    } else if (item.role === 'assistant' && item.content.trim()) {
      inputMessages.push({
        role: 'assistant',
        content: [{ type: 'output_text', text: item.content }]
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
  const effectiveEffort = (params.reasoningEffort ?? params.settings.reasoningEffort ?? 'medium').trim()
  const tools = getResponsesApiTools(mode)

  params.emit({
    requestId: params.requestId,
    sessionId: params.sessionId,
    itemId: params.itemId,
    type: 'start'
  })

  const streamStart = Date.now()
  let firstTokenTime: number | null = null
  let fullText = ''
  let fullReasoning = ''
  let responseId: string | undefined
  let approxChars = 0
  const inlineImages: GeneratedImageItem[] = []
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalReasoningTokens = 0

  const MAX_TOOL_ROUNDS = 6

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

    let res = await fetch(`${baseUrl}/responses`, {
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

    let reasoningOpen = false
    const fnCallByItemId = new Map<
      string,
      { call_id: string; name: string; arguments: string }
    >()
    const completedFnCalls: Array<{ call_id: string; name: string; arguments: string }> = []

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
          reasoningOpen = true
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
          reasoningOpen = true
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_start'
          })
        }
        const delta = String(ev.delta || '')
        if (delta) {
          if (!firstTokenTime) firstTokenTime = Date.now()
          fullReasoning += delta
          approxChars += delta.length
          const elapsed = Math.max(0.15, (Date.now() - (firstTokenTime || streamStart)) / 1000)
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_delta',
            delta,
            tokensPerSecond: Number((approxChars / 3.5 / elapsed).toFixed(1))
          })
        }
      } else if (
        evType === 'response.reasoning_summary_part.done' ||
        evType === 'response.reasoning_summary_text.done'
      ) {
        if (reasoningOpen) {
          reasoningOpen = false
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
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_done'
          })
        }
        const delta = String(ev.delta || '')
        if (delta) {
          if (!firstTokenTime) firstTokenTime = Date.now()
          fullText += delta
          approxChars += delta.length
          const elapsed = Math.max(0.15, (Date.now() - (firstTokenTime || streamStart)) / 1000)
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'text_delta',
            delta,
            tokensPerSecond: Number((approxChars / 3.5 / elapsed).toFixed(1))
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

    if (reasoningOpen) {
      params.emit({
        requestId: params.requestId,
        sessionId: params.sessionId,
        itemId: params.itemId,
        type: 'reasoning_done'
      })
    }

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

  const elapsedSec = Math.max(0.1, (Date.now() - (firstTokenTime || streamStart)) / 1000)
  let outputTokens = totalOutputTokens
  if (outputTokens === 0 && (fullText.length > 0 || fullReasoning.length > 0)) {
    outputTokens = Math.max(1, Math.round((fullText.length + fullReasoning.length) / 3.5))
  }
  const usage: TokenUsageInfo = {
    inputTokens: totalInputTokens,
    outputTokens,
    reasoningTokens: totalReasoningTokens,
    totalTokens: totalInputTokens + outputTokens,
    tokensPerSecond: outputTokens > 0 ? Number((outputTokens / elapsedSec).toFixed(1)) : 0
  }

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
  const systemText = `${ART_SYSTEM_PROMPT}\n\n${buildModeSystemInstruction(mode, params.activeGoal)}`

  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: systemText }]

  for (const item of params.history) {
    if (item.role === 'user' && item.mode === 'text') {
      const imgPaths = getSendableAttachmentPaths(item.attachments)
      if (imgPaths.length === 0) {
        if (item.content.trim()) {
          messages.push({ role: 'user', content: item.content })
        }
      } else {
        const parts: Array<Record<string, unknown>> = []
        if (item.content.trim()) {
          parts.push({ type: 'text', text: item.content })
        }
        for (const p of imgPaths) {
          parts.push({
            type: 'image_url',
            image_url: { url: fileToDataUri(p), detail: 'auto' }
          })
        }
        messages.push({ role: 'user', content: parts })
      }
    } else if (item.role === 'assistant' && item.content.trim()) {
      messages.push({ role: 'assistant', content: item.content })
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
  const effectiveEffort = (params.reasoningEffort ?? params.settings.reasoningEffort ?? 'medium').trim()
  const tools = getChatCompletionsTools(mode)

  params.emit({
    requestId: params.requestId,
    sessionId: params.sessionId,
    itemId: params.itemId,
    type: 'start'
  })

  const streamStart = Date.now()
  let firstTokenTime: number | null = null
  let fullText = ''
  let fullReasoning = ''
  let approxChars = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalReasoningTokens = 0

  const MAX_TOOL_ROUNDS = 6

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

    const res = await fetch(`${baseUrl}/chat/completions`, {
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

    let reasoningOpen = false
    let roundText = ''
    const toolCallsByIdx = new Map<
      number,
      { id: string; type: 'function'; function: { name: string; arguments: string } }
    >()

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
          reasoningOpen = true
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_start'
          })
        }
        if (!firstTokenTime) firstTokenTime = Date.now()
        fullReasoning += reasoningDelta
        approxChars += reasoningDelta.length
        const elapsed = Math.max(0.15, (Date.now() - firstTokenTime) / 1000)
        params.emit({
          requestId: params.requestId,
          sessionId: params.sessionId,
          itemId: params.itemId,
          type: 'reasoning_delta',
          delta: reasoningDelta,
          tokensPerSecond: Number((approxChars / 3.5 / elapsed).toFixed(1))
        })
      }

      const contentDelta = typeof delta.content === 'string' ? delta.content : ''
      if (contentDelta) {
        if (reasoningOpen) {
          reasoningOpen = false
          params.emit({
            requestId: params.requestId,
            sessionId: params.sessionId,
            itemId: params.itemId,
            type: 'reasoning_done'
          })
        }
        if (!firstTokenTime) firstTokenTime = Date.now()
        roundText += contentDelta
        fullText += contentDelta
        approxChars += contentDelta.length
        const elapsed = Math.max(0.15, (Date.now() - firstTokenTime) / 1000)
        params.emit({
          requestId: params.requestId,
          sessionId: params.sessionId,
          itemId: params.itemId,
          type: 'text_delta',
          delta: contentDelta,
          tokensPerSecond: Number((approxChars / 3.5 / elapsed).toFixed(1))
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

    if (reasoningOpen) {
      params.emit({
        requestId: params.requestId,
        sessionId: params.sessionId,
        itemId: params.itemId,
        type: 'reasoning_done'
      })
    }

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

  const elapsedSec = Math.max(0.1, (Date.now() - (firstTokenTime || streamStart)) / 1000)
  let outputTokens = totalOutputTokens
  if (outputTokens === 0 && (fullText.length > 0 || fullReasoning.length > 0)) {
    outputTokens = Math.max(1, Math.round((fullText.length + fullReasoning.length) / 3.5))
  }
  const usage: TokenUsageInfo = {
    inputTokens: totalInputTokens,
    outputTokens,
    reasoningTokens: totalReasoningTokens,
    totalTokens: totalInputTokens + outputTokens,
    tokensPerSecond: outputTokens > 0 ? Number((outputTokens / elapsedSec).toFixed(1)) : 0
  }

  return {
    text: fullText,
    reasoning: fullReasoning,
    usage,
    inlineImages: []
  }
}

function saveBase64Image(b64: string, destDir: string, prefix = 'gen'): string {
  fs.mkdirSync(destDir, { recursive: true })
  const raw = b64.includes(',') ? b64.split(',')[1] : b64
  const buf = Buffer.from(raw, 'base64')
  const filePath = path.join(
    destDir,
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.png`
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
  params: ImageGenerationParams
  generatedDir: string
  signal: AbortSignal
  emit: (ev: ImageGenEvent) => void
}

export async function runImageGenerationWithRetry(
  req: GenerateImagesParams
): Promise<GeneratedImageItem[]> {
  const cfg = resolveEffectiveImageConfig(req.settings)
  if (!cfg.apiKey) {
    throw new Error('Image API key is not configured')
  }

  req.emit({
    requestId: req.requestId,
    sessionId: req.sessionId,
    itemId: req.itemId,
    type: 'start'
  })

  const { result } = await withAutoRetry(
    async () => {
      if (cfg.apiType === 'responses') {
        return await executeResponsesImageGeneration(req, cfg.baseUrl, cfg.apiKey)
      }
      return await executeImagesApiGeneration(req, cfg.baseUrl, cfg.apiKey)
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

async function executeImagesApiGeneration(
  req: GenerateImagesParams,
  baseUrl: string,
  apiKey: string
): Promise<GeneratedImageItem[]> {
  const { params, generatedDir, signal } = req
  const validAttachments = (params.attachments || []).filter((att) => {
    const p = att.selection?.submissionMode === 'inpaint_mask' ? att.path : att.selection?.extractedPath || att.path
    return p && fs.existsSync(p)
  })

  let res: Response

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
    if (params.model.toLowerCase().includes('gpt-image')) {
      body.output_format = 'png'
    }

    res = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal
    })
  } else {
    // Image-to-image / selection-extract / inpaint edit via /v1/images/edits (multipart/form-data)
    const form = new FormData()
    form.append('model', params.model)
    form.append('prompt', params.prompt)
    form.append('n', String(Math.max(1, Math.min(10, params.n || 1))))
    if (params.size && params.size !== 'auto') form.append('size', params.size)
    if (params.quality && params.quality !== 'auto') form.append('quality', params.quality)
    if (params.background && params.background !== 'auto') form.append('background', params.background)
    if (params.inputFidelity) form.append('input_fidelity', params.inputFidelity)
    if (params.model.toLowerCase().includes('gpt-image')) {
      form.append('output_format', 'png')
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

      if (isInpaint && !maskAttached && att.selection?.inpaintMaskPath && fs.existsSync(att.selection.inpaintMaskPath)) {
        const maskBuf = fs.readFileSync(att.selection.inpaintMaskPath)
        form.append('mask', new Blob([maskBuf], { type: 'image/png' }), 'mask.png')
        maskAttached = true
      }
    }

    res = await fetch(`${baseUrl}/images/edits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`
      },
      body: form,
      signal
    })
  }

  if (!res.ok) {
    throw new Error(await parseErrorResponse(res))
  }

  const json = (await res.json()) as {
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>
  }

  const items = json.data || []
  if (items.length === 0) {
    throw new Error('Image API returned no images')
  }

  const out: GeneratedImageItem[] = []
  for (let i = 0; i < items.length; i++) {
    const entry = items[i]
    let savedPath: string
    if (entry.b64_json) {
      savedPath = saveBase64Image(entry.b64_json, generatedDir, 'gen')
    } else if (entry.url) {
      savedPath = await downloadImageToFile(entry.url, generatedDir, signal)
    } else {
      continue
    }
    out.push({
      id: `img_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      path: savedPath,
      revisedPrompt: entry.revised_prompt
    })
  }

  if (out.length === 0) {
    throw new Error('Image API response did not include b64_json or url')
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
    partial_images: 1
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
    const evType = String(ev.type || sse.event || '')

    if (evType === 'response.image_generation_call.partial_image' && typeof ev.partial_image_b64 === 'string') {
      const partialPath = saveBase64Image(ev.partial_image_b64, generatedDir, 'partial')
      req.emit({
        requestId: req.requestId,
        sessionId: req.sessionId,
        itemId: req.itemId,
        type: 'partial_image',
        imagePath: partialPath
      })
    } else if (evType === 'response.output_item.done') {
      const item = ev.item as Record<string, unknown> | undefined
      if (item?.type === 'image_generation_call' && typeof item.result === 'string') {
        const savedPath = saveBase64Image(item.result, generatedDir, 'gen')
        results.push({
          id: `img_${Date.now()}_${results.length}_${Math.random().toString(36).slice(2, 6)}`,
          path: savedPath,
          revisedPrompt: item.revised_prompt ? String(item.revised_prompt) : undefined
        })
      }
    } else if (evType === 'response.failed' || evType === 'error') {
      const errObj = (ev.error || (ev.response as Record<string, unknown> | undefined)?.error || {}) as Record<
        string,
        unknown
      >
      throw new Error(String(errObj.message || 'Responses API image generation failed'))
    }
  }

  if (results.length === 0) {
    throw new Error('Responses API completed without returning an image_generation_call result')
  }
  return results
}
