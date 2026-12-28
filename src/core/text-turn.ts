import { taskFor } from './task-run'
import { taskCount } from '@shared/task-limits'
import { scheduleTools } from './tool-scheduler'
import { taskAllows } from '@shared/agent-task'
import { InlineImages } from './inline-images'
import { sendMarkdownAsText } from './markdown-input'
import type { NetworkTrace } from './network-trace'
import { redactSensitiveText } from '@shared/security'
import type { ContextBreakdown, GeneratedImageItem, TextApiType, TextStreamEvent, TokenUsageInfo, TraceEvent } from '@shared/types'
import { geminiChunk } from './gemini'
import { getModelContextLimit } from '@shared/models'
import { boundToolOutput, fitRequest, isContextOverflow, wireBytes } from './request-budget'
import { loadTokenCounter } from './tokenizer'
import { computeStepUsageMetrics, contextTotal, InvocationCounters, measureStep, replayedContext, type RoundUsage } from './token-usage'
import { HttpRequestError, isAbortError, retryEvent, withAutoRetry } from './pure-engine'
import type { ToolRejectionHandler } from './tool-audit'

type Data = Record<string, unknown>
export type TextProtocol = TextApiType
export type TextSseEvent = { event?: string; data: string }
export type TextFrameDisposition = 'reading' | 'finished' | 'stop'

const FINAL_ANSWER_INSTRUCTION = 'Give the user a final answer using the results already available. Identify anything still incomplete. Do not call another tool.'

export class TextRequestError extends HttpRequestError {}

class StreamProtocolError extends Error {
  constructor(message: string, readonly retryable = false) { super(message) }
}

type TurnFailure = Error & { partialUsage?: TokenUsageInfo; textTurnHasProgress?: boolean }

export function canFailoverTextTurn(error: unknown): boolean {
  return !isAbortError(error) && !(error as TurnFailure | undefined)?.textTurnHasProgress
}

function asData(input: unknown): Data {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Data : {}
}

function string(input: unknown): string {
  return typeof input === 'string' ? input : ''
}

interface FunctionCall { id: string; name: string; arguments: string; geminiId?: string }
interface RoundOutcome {
  finished: boolean
  visible: boolean
  assistantText: string
  reasoningContent?: string
  calls: FunctionCall[]
  responseId?: string
  responseStored: boolean
  output: Data[]
  usage: RoundUsage
  input: ContextBreakdown
  estimateReasoning: () => number
  finishTrace: (includeUsage: boolean) => void
  consume: (frame: TextSseEvent) => TextFrameDisposition
  consumeJson: (text: string) => void
  validate: () => void
}

export interface TextTurnOptions {
  network?: { trace: NetworkTrace; url: string }
  protocol: TextProtocol
  model: string
  requestId: string
  sessionId: string
  agentId?: string
  itemId: string
  initialInput: Data[]
  currentUserIndex?: number
  contextLimit?: number
  contextCheckpointId?: string
  providerId?: string
  offloaded?: boolean
  tools: unknown[]
  requestFields: Data
  maxToolCalls?: number
  mcpTools?: import('@shared/types').McpToolInfo[]
  preferPreviousResponseId?: boolean
  signal: AbortSignal
  emit: (event: TextStreamEvent) => void
  onTrace?: (event: TraceEvent) => void
  executeTool?: (id: string, name: string, args: string) => Promise<{ payload: Data }>
  onToolRejected?: ToolRejectionHandler
  request: (body: Data, requestId: string, consume: (event: TextSseEvent) => TextFrameDisposition) => Promise<string | undefined>
  saveInlineImage?: (base64: string) => Promise<string> | string
  generatedImages?: Map<string, GeneratedImageItem>
}

export interface TextTurnOutcome {
  text: string
  reasoning: string
  responseId?: string
  usage: TokenUsageInfo
  inlineImages: GeneratedImageItem[]
}

function isRetryableTransportFailure(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof TextRequestError && error.status === 0)
}

function isPreviousResponseRejection(error: unknown): boolean {
  return error instanceof TextRequestError && [400, 404, 422].includes(error.status) &&
    /previous.response|response.*(?:not found|unknown|does not exist)/i.test(error.message)
}

function isUnsupportedParameter(error: unknown, pattern: RegExp): boolean {
  return error instanceof TextRequestError && [400, 422].includes(error.status) &&
    pattern.test(error.message) && /unknown|unsupported|unrecognized|unexpected|not permitted|not supported|extra/i.test(error.message)
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
}

function errorMessage(data: Data, fallback: string): string {
  return redactSensitiveText(string(data.message) || fallback)
}

export async function runTextTurn(options: TextTurnOptions): Promise<TextTurnOutcome> {
  const count = await loadTokenCounter(options.model)
  const input = [...options.initialInput]
  const contextLimit = options.contextLimit ?? getModelContextLimit(options.model)
  let groupStart = input.length
  let reduced = options.offloaded ?? false
  let byteLimit: number | undefined
  const responses = options.protocol === 'responses'
  const gemini = options.protocol === 'gemini'
  const inlineImages: GeneratedImageItem[] = []
  const toolResults = new Map<string, { call: FunctionCall; output: string }>()
  const task = taskFor(options.signal)
  // TaskRun checks the shared, live budget when each tool acquires its slot.
  const limit = task ? Infinity : taskCount(options.maxToolCalls) ?? Infinity
  const availableTools = options.tools.flatMap((tool): unknown[] => {
    const declaration = asData(tool)
    const fns = declaration.functionDeclarations
    if (Array.isArray(fns)) {
      const allowed = fns.filter(fn => taskAllows(task?.task.plan, string(fn.name)))
      return allowed.length ? [{ ...declaration, functionDeclarations: allowed }] : []
    }
    const name = string(declaration.name || asData(declaration.function).name)
    return taskAllows(task?.task.plan, name) ? [tool] : []
  })
  const concurrentReads = new Set(options.mcpTools?.filter(t => t.readOnlyHint).map(t => t.qualifiedName))
  let batchStart = 0
  let geminiCall = 0
  const note = (text: string) => gemini ? { role: 'user', parts: [{ text }] } : { role: 'user', content: text }
  let callsUsed = 0
  let repeatedCalls = false
  let responseId: string | undefined
  let previousResponseId: string | undefined
  let pendingResults: Data[] = []
  let usePreviousResponseId = Boolean(options.preferPreviousResponseId)
  let useChatReasoning = true
  let useStreamOptions = true
  let useResponsesReasoning = true
  let hasProgress = false
  let text = ''
  let reasoning = ''
  let activeOutputDurationMs = 0
  let finishedUsage: TokenUsageInfo | undefined
  let contextSequence = 0

  const emit = (event: Omit<TextStreamEvent, 'requestId' | 'sessionId' | 'agentId' | 'itemId'>) => {
    options.emit({
      requestId: options.requestId, sessionId: options.sessionId, agentId: options.agentId, itemId: options.itemId, ...event
    })
  }
  const reportUsage = (round?: RoundOutcome) => {
    let result: TokenUsageInfo = finishedUsage ?? { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 }
    if (round) {
      const visible = count(round.assistantText)
      const calls = round.calls.reduce((n, call) => n + count(call.name) + count(call.arguments) + 4, 0)
      result = computeStepUsageMetrics(finishedUsage, round.usage, {
        input: () => contextTotal(round.input), reasoning: round.estimateReasoning, visible: () => visible + calls
      }, activeOutputDurationMs)
      const thought = result.reasoningTokens - (finishedUsage?.reasoningTokens ?? 0)
      const output = result.outputTokens - (finishedUsage?.outputTokens ?? 0)
      result.contextBreakdown = measureStep(round.input, result.inputTokens - (finishedUsage?.inputTokens ?? 0),
        visible, calls, thought, output)
      result.replayedContext = replayedContext(round.input, round.usage.input, visible, calls, thought, output)
      result.contextModel = options.model
      result.contextProviderId = options.providerId
      result.contextCheckpointId = options.contextCheckpointId
      result.contextSequence = ++contextSequence
      if (reduced) result.contextReduced = true
    }
    emit({ type: 'usage', usage: result, tokensPerSecond: result.tokensPerSecond })
    return result
  }

  let inline: InlineImages
  const newRound = (): RoundOutcome => {
    const counters = new InvocationCounters()
    const responseItems = new Map<number, Data>()
    const pendingCalls = new Map<string, { index: number; item: Data }>()
    const chatCalls = new Map<number, FunctionCall>()
    let problem: Error | undefined
    let finishReason = ''
    let span: { phase: 'thinking' | 'output'; start: number; cursor: number; detail: string; paragraphLength: number } | undefined
    let round: RoundOutcome
    let reasoningStart = reasoning.length
    let reasoningCount = 0
    let lastReading = Date.now()

    const closeSpan = (includeUsage = true) => {
      if (!span) return
      const now = Date.now()
      const current = span
      span = undefined
      activeOutputDurationMs += Math.max(1, now - current.cursor)
      options.onTrace?.({
        id: `tr_${current.phase}_${now}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'span', agentId: options.agentId || options.sessionId, phase: current.phase,
        startAt: current.start, endAt: Math.max(current.start + 50, now),
        label: `${current.phase === 'thinking' ? 'Thinking' : 'Output'} (${options.model})`,
        detail: current.detail.trim().slice(0, 16_000) || undefined
      })
      if (current.phase === 'thinking') emit({ type: 'reasoning_done' })
      if (includeUsage) reportUsage(round)
    }

    const addDelta = (phase: 'thinking' | 'output', delta: string) => {
      if (!delta) return
      hasProgress = round.visible = true
      const now = Date.now()
      if (span?.phase !== phase) {
        closeSpan()
        span = { phase, start: now, cursor: now, detail: '', paragraphLength: 0 }
        if (phase === 'thinking') emit({ type: 'reasoning_start' })
      }
      span.detail += delta
      if (phase === 'thinking') {
        reasoning += delta
        emit({ type: 'reasoning_delta', delta })
        span.paragraphLength += delta.length
        if (delta.includes('\n\n') && span.paragraphLength >= 60 && now - lastReading >= 400) {
          activeOutputDurationMs += Math.max(1, now - span.cursor)
          span.cursor = now
          span.paragraphLength = 0
          lastReading = now
          reportUsage(round)
        }
      } else {
        round.assistantText += delta
        text += delta
        emit({ type: 'text_delta', delta })
        if (now - lastReading >= 600) {
          activeOutputDurationMs += Math.max(1, now - span.cursor)
          span.cursor = lastReading = now
          reportUsage(round)
        }
      }
    }

    const responseOutput = (nodes: Data[]) => {
      nodes.forEach((item, i) => {
        if (inline.final(item, i, 'response.output')) hasProgress = round.visible = true
      })
      round.output = nodes
      if (round.assistantText) return
      const outputText = nodes.flatMap((item) =>
        item.type === 'message' && Array.isArray(item.content) ? item.content.map(asData) : []
      ).map((part) => string(part.text || part.refusal)).join('')
      addDelta('output', outputText)
    }

    const completeResponse = (response: Data) => {
      round.responseId = string(response.id) || round.responseId
      round.responseStored = response.store !== false
      if (response.usage) round.usage = counters.read(asData(response.usage))
      const responseStatus = string(response.status)
      if (responseStatus && responseStatus !== 'completed') {
        const reason = string(asData(response.incomplete_details).reason)
        problem = new StreamProtocolError(errorMessage(asData(response.error), `Responses API ended with ${responseStatus}${reason ? ` (${reason})` : ''}.`))
      }
      if (Array.isArray(response.output) && response.output.length > 0) {
        responseOutput(response.output.map(asData))
      }
      round.finished = true
    }

    const consumeResponses = (ev: Data, event?: string): boolean => {
      const type = string(ev.type) || event
      if (type === 'response.created') {
        round.responseId = string(asData(ev.response).id) || round.responseId
      } else if (type === 'response.output_item.added') {
        const item = asData(ev.item)
        if (item.type === 'function_call') {
          pendingCalls.set(string(item.id || item.call_id), { index: Number(ev.output_index ?? responseItems.size), item: { ...item } })
        }
      } else if (type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done') {
        const id = string(ev.item_id)
        const pending = pendingCalls.get(id) || { index: Number(ev.output_index ?? responseItems.size), item: { type: 'function_call', id } }
        if (type.endsWith('.done')) {
          pending.item.arguments = string(ev.arguments) || string(pending.item.arguments)
          if (ev.name) pending.item.name = ev.name
          responseItems.set(pending.index, pending.item)
        } else {
          pending.item.arguments = string(pending.item.arguments) + string(ev.delta)
        }
        pendingCalls.set(id, pending)
      } else if (type === 'response.image_generation_call.partial_image' && typeof ev.partial_image_b64 === 'string') {
        inline.preview(ev.partial_image_b64, Number(ev.partial_image_index || 0) + 1)
      } else if (type === 'response.output_item.done') {
        const item = asData(ev.item)
        const pending = pendingCalls.get(string(item.id || item.call_id))
        const index = Number(ev.output_index ?? pending?.index ?? responseItems.size)
        const completeItem = item.type === 'function_call' && pending
          ? { ...pending.item, ...item, arguments: string(item.arguments) || pending.item.arguments }
          : item
        responseItems.set(index, completeItem)
        if (inline.final(item, index, type)) hasProgress = round.visible = true
        if (item.type === 'reasoning' && span?.phase === 'thinking') closeSpan()
      } else if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
        addDelta('thinking', string(ev.delta))
      } else if (type === 'response.reasoning_summary_text.done' || type === 'response.reasoning_summary_part.done') {
        if (span?.phase === 'thinking') closeSpan()
      } else if (type === 'response.output_text.delta' || type === 'response.text.delta' || type === 'response.refusal.delta') {
        addDelta('output', string(ev.delta))
      } else if (type === 'response.output_text.done' && !round.assistantText) {
        addDelta('output', string(ev.text))
      } else if (type === 'response.completed' || type === 'response.done') {
        completeResponse(asData(ev.response))
        return true
      } else if (type === 'response.incomplete' || type === 'response.failed' || type === 'response.cancelled') {
        const data = asData(ev.response)
        completeResponse({ ...data, status: data.status || type.slice('response.'.length) })
        return true
      } else if (type === 'error') {
        problem = new StreamProtocolError(errorMessage(asData(ev.error || ev), 'Responses stream failed.'))
        return true
      }
      return false
    }

    const consumeGemini = (chunk: Data) => {
      const { parts, error, finished } = geminiChunk(chunk)
      if (error) {
        problem = new StreamProtocolError(error)
        return
      }
      round.responseId = string(chunk.responseId) || round.responseId
      if (chunk.usageMetadata) round.usage = counters.read(asData(chunk.usageMetadata), true)
      for (const part of parts) {
        // Keep the provider's exact part boundaries, including signature-only parts.
        round.output.push(part)
        if (part.text) addDelta(part.thought ? 'thinking' : 'output', string(part.text))
        if (part.functionCall) {
          const fn = asData(part.functionCall)
          const geminiId = string(fn.id)
          round.calls.push({
            id: geminiId || `${options.requestId}_gemini_${++geminiCall}`,
            name: string(fn.name), arguments: JSON.stringify(fn.args ?? {}), geminiId
          })
        }
      }
      if (finished) round.finished = true
    }

    const consumeChat = (chunk: Data) => {
      if (chunk.error) {
        problem = new StreamProtocolError(errorMessage(asData(chunk.error), 'Chat Completions stream failed.'))
        return
      }
      if (chunk.usage) round.usage = counters.read(asData(chunk.usage))
      const choice = asData(Array.isArray(chunk.choices) ? chunk.choices[0] : undefined)
      finishReason = string(choice.finish_reason) || finishReason
      if (finishReason) round.finished = true
      const delta = asData(choice.delta || choice.message)
      const providerReasoning = string(delta.reasoning_content)
      if (typeof delta.reasoning_content === 'string') round.reasoningContent = (round.reasoningContent || '') + providerReasoning
      addDelta('thinking', providerReasoning || string(delta.reasoning))
      addDelta('output', string(delta.content) || string(delta.refusal))
      if (Array.isArray(delta.tool_calls)) {
        for (const [index, value] of delta.tool_calls.entries()) {
          const part = asData(value)
          const fn = asData(part.function)
          const key = Number(part.index ?? index)
          const call = chatCalls.get(key) || { id: '', name: '', arguments: '' }
          call.id = string(part.id) || call.id
          call.name += string(fn.name)
          call.arguments += string(fn.arguments)
          chatCalls.set(key, call)
        }
      }
    }

    round = {
      finished: false, visible: false, assistantText: '', calls: [], responseStored: true,
      output: [], usage: {}, finishTrace: closeSpan,
      input: { conversation: 0, tools: 0, other: 0 },
      estimateReasoning: () => {
        reasoningCount += count(reasoning.slice(reasoningStart))
        reasoningStart = reasoning.length
        return reasoningCount
      },
      consume: (frame) => {
        if (problem || (responses && round.finished)) return 'stop'
        if (frame.data.trim() === '[DONE]') {
          round.finished = true
          return 'stop'
        }
        let data: Data
        try { data = asData(JSON.parse(frame.data)) } catch { return 'reading' }
        if (responses) return consumeResponses(data, frame.event) ? 'stop' : 'reading'
        if (gemini) {
          consumeGemini(data)
          if (problem) return 'stop'
          return round.finished ? 'finished' : 'reading'
        }
        consumeChat(data)
        // A finish_reason may carry zero placeholders before a final usage-only frame.
        if (problem || (round.finished && (!Array.isArray(data.choices) || !data.choices.length) &&
          round.usage.input && round.usage.output && Number(asData(data.usage).completion_tokens) > 0)) return 'stop'
        return round.finished ? 'finished' : 'reading'
      },
      consumeJson: (json) => {
        let data: Data
        try { data = JSON.parse(json) } catch { throw new StreamProtocolError('Invalid text API response.') }
        if (!data || typeof data !== 'object') throw new StreamProtocolError('Invalid text API response.')
        if (gemini) {
          for (const chunk of Array.isArray(data) ? data : [data]) consumeGemini(chunk)
        } else if (responses) {
          if (!Array.isArray(data.output) && !data.error) throw new StreamProtocolError('Responses API returned no output.')
          completeResponse({ ...data, status: data.status || (data.error ? 'failed' : 'completed') })
        } else {
          consumeChat(data)
        }
      },
      validate: () => {
        if (problem) throw problem
        if (!round.finished) throw new StreamProtocolError('The text stream closed before the provider finished its response.', true)
        if (finishReason === 'length' || finishReason === 'content_filter') {
          throw new StreamProtocolError(`Chat Completions did not finish the answer (${finishReason}).`)
        }
        if (responses) {
          if (!round.output.length) responseOutput([...responseItems].sort(([a], [b]) => a - b).map(([, item]) => item))
          const calls = round.output.filter((item) => item.type === 'function_call')
          round.calls = calls.map((item) => ({ id: string(item.call_id), name: string(item.name), arguments: string(item.arguments) }))
          const completeIds = new Set(calls.flatMap((item) => [item.id, item.call_id].map(string)))
          if ([...pendingCalls.keys()].some((id) => id && !completeIds.has(id))) {
            throw new StreamProtocolError('Responses API ended without completing its tool calls.', true)
          }
        } else if (!gemini) {
          round.calls = [...chatCalls].sort(([a], [b]) => a - b).map(([, call]) => call)
          if (finishReason === 'tool_calls' && !round.calls.length) {
            throw new StreamProtocolError('Chat Completions did not include its announced tool calls.', true)
          }
        }
        if (round.calls.some((call) => !call.id || !call.name)) {
          throw new StreamProtocolError('The provider returned an incomplete tool call identifier or name.', true)
        }
        if (new Set(round.calls.map((call) => call.id)).size !== round.calls.length) {
          throw new StreamProtocolError('The provider included a duplicate tool call ID.')
        }
        if (!round.calls.length && !round.assistantText && !round.output.some((item) =>
          item.type === 'image_generation_call' && typeof item.result === 'string' && item.result.length > 0)) {
          throw new StreamProtocolError('The provider ended the turn without an answer or a tool call.', true)
        }
      }
    }
    return round
  }

  const toolOutput = async (call: FunctionCall): Promise<string> => {
    checkAbort(options.signal)
    const existing = toolResults.get(call.id)
    if (existing) {
      if (existing.call.name !== call.name || existing.call.arguments !== call.arguments) {
        const error = 'The provider reused a tool call ID with different arguments.'
        await options.onToolRejected?.(call, error, true)
        throw new StreamProtocolError(error)
      }
      return existing.output
    }
    let payload: Data
    if (callsUsed < limit && options.executeTool) {
      if (!task?.replaying) callsUsed += 1
      try {
        const value = JSON.parse(call.arguments || '{}')
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
      } catch {
        const error = 'Tool arguments must be a complete JSON object.'
        await options.onToolRejected?.(call, error, false)
        payload = { ok: false, error }
        const output = JSON.stringify(payload)
        toolResults.set(call.id, { call, output })
        return output
      }
      hasProgress = true
      try {
        const execute = () => options.executeTool!(call.id, call.name, call.arguments || '{}')
        payload = task ? await task.perform(options.signal, options.agentId || options.sessionId, call, execute)
          : (await execute()).payload
      } catch (error) {
        if (options.signal.aborted || isAbortError(error)) throw error
        payload = { ok: false, error: errorMessage(asData(error), 'Tool execution failed.') }
      }
    } else {
      const error = 'Tool call limit reached. Use the results already available.'
      await options.onToolRejected?.(call, error, true)
      payload = { ok: false, error }
    }
    let output: string
    try { output = JSON.stringify(payload) || '{}' } catch {
      output = JSON.stringify({ ok: false, error: 'Tool output could not be serialized.' })
    }
    const bounded = boundToolOutput(output)
    if (bounded !== output) reduced = true
    toolResults.set(call.id, { call, output: bounded })
    return bounded
  }

  emit({ type: 'start' })
  let activeRound: RoundOutcome | undefined
  try {
    const resume = await task?.resume(options.signal, toolOutput)
    if (resume) {
      input.push(note(resume))
      groupStart = input.length
    }
    let sentPlan = task?.task.plan
    for (let index = 0; ; index++) {
      checkAbort(options.signal)
      if (task?.paused && finishedUsage) break
      if (task && sentPlan !== task.task.plan) {
        sentPlan = task.task.plan
        const { images, calls, tokens, estimatedUSD, limits } = task.task
        const change = note('Updated task quotas. Use these totals for the remaining work: ' +
          JSON.stringify({ targetImages: sentPlan?.targetImages ?? null, limits, images, calls, tokens, estimatedUSD }))
        input.push(change)
        if (responses) pendingResults.push(change)
      }
      const stopReason = repeatedCalls ? 'All requested tool call IDs have already been completed.'
        : callsUsed >= limit ? 'The configured tool call budget was reached.'
        : task?.exhausted ? 'Further tool execution is paused. Check the task and tool results.' : ''
      const finalAnswer = !!stopReason
      const finalMessage = stopReason + ' ' + FINAL_ANSWER_INSTRUCTION
      let removedTools = 0
      let acceptedGroup: Data[] | undefined
      await withAutoRetry(async (attempt) => {
        let safeFallback = 0
        let rejected: { error: unknown; bytes: number } | undefined
        while (true) {
          const priorId = responses && usePreviousResponseId ? previousResponseId : undefined
          const finalInstruction: Data | undefined = finalAnswer ? {
            role: responses ? 'developer' : 'system', content: finalMessage
          } : undefined
          const outbound = finalInstruction ? [...input, finalInstruction] : input
          let body: Data = gemini ? {
            ...options.requestFields,
            contents: input,
            ...(finalAnswer && {
              systemInstruction: {
                parts: [...(options.requestFields.systemInstruction as { parts: Data[] }).parts, { text: finalMessage }]
              }
            })
          } : {
            ...options.requestFields, stream: true, model: options.model,
            [responses ? 'input' : 'messages']: !responses && !useChatReasoning
              ? outbound.map(({ reasoning_content: _ignored, ...message }) => message) : outbound
          }
          if (!useStreamOptions) delete body.stream_options
          if (!useResponsesReasoning) delete body.reasoning
          if (availableTools.length && options.executeTool && !finalAnswer) body.tools = availableTools
          const fitted = fitRequest(body, options.model, count, contextLimit, options.initialInput.length, groupStart,
            { rejectedBytes: rejected?.bytes, byteLimit, currentUserIndex: options.currentUserIndex })
          if (rejected && fitted.bytes >= rejected.bytes) throw rejected.error
          removedTools = fitted.removedTools
          acceptedGroup = fitted.reduced ? fitted.tail : undefined
          // A rejected SSE response may have already closed the parser and image collector.
          inline = new InlineImages(options, attempt + 1)
          const round = activeRound = newRound()
          reduced ||= fitted.reduced
          round.input = fitted.breakdown
          body = fitted.request
          // A server-side continuation is valid only for the exact previous history.
          if (priorId && !reduced) {
            body.input = finalInstruction ? [...pendingResults, finalInstruction] : pendingResults
            body.previous_response_id = priorId
          }
          // A pending continuation has no new measured usage. Don't replace the
          // previous completed invocation with the next call's preflight estimate.
          if (!finishedUsage) reportUsage(round)
          checkAbort(options.signal)
          const trace = options.network?.trace
          if (options.network) await trace?.begin({ url: options.network.url, body, attempt: attempt + 1 })
          try {
            const json = await options.request(body, `${options.requestId}_r${index}_a${attempt}_f${safeFallback}`, round.consume)
            if (json !== undefined) round.consumeJson(json)
            checkAbort(options.signal)
            round.validate()
            if (rejected) byteLimit = Math.min(rejected.bytes - 1, fitted.bytes + 4096)
            await trace?.finish(undefined, JSON.stringify({
              textLength: round.assistantText.length,
              tools: round.calls.map((call) => call.name),
              usage: round.usage
            }))
            return
          } catch (error) {
            await trace?.finish(error)
            if (responses) await inline.publish(inlineImages, !round.finished || options.signal.aborted || error instanceof StreamProtocolError)
            if (round.finished && !options.signal.aborted && !isAbortError(error) && isRetryableTransportFailure(error)) {
              round.validate()
              return
            }
            if (!round.visible && !rejected && !options.signal.aborted && isContextOverflow(error)) {
              // Rebuild this invocation only. Completed tool calls and earlier answers never run twice.
              rejected = { error, bytes: body.previous_response_id ? wireBytes(body) : fitted.bytes }
              usePreviousResponseId = false
            } else if (!round.visible && priorId && isPreviousResponseRejection(error)) {
              usePreviousResponseId = false
            } else if (!round.visible && !priorId && isUnsupportedParameter(error,
              /input_file|file_data|text\/markdown|text\/plain|inline_?data/i) && sendMarkdownAsText(input)) {
              usePreviousResponseId = false
            } else if (!round.visible && options.protocol === 'chat_completions' && useChatReasoning && isUnsupportedParameter(error, /reasoning_content/i)) {
              useChatReasoning = false
            } else if (!round.visible && body.stream_options && isUnsupportedParameter(error, /stream_options|include_usage/i)) {
              useStreamOptions = false
            } else if (!round.visible && body.reasoning && isUnsupportedParameter(error, /summary|reasoning/i)) {
              useResponsesReasoning = false
            } else {
              throw error
            }
            safeFallback += 1
          }
        }
      }, {
        signal: options.signal,
        shouldRetry: (error) => !activeRound?.visible && (!(error instanceof StreamProtocolError) || error.retryable),
        onRetry: (attempt, _delay, error, limit) => emit(retryEvent(attempt, limit, error, options.network?.trace))
      })
      const round = activeRound!
      if (acceptedGroup && groupStart < input.length) {
        // Keep the page the model actually saw. A retry may have shortened it
        // and moved next_offset. Do not copy a final-answer instruction into history.
        const length = input.length - groupStart
        input.splice(groupStart, length, ...acceptedGroup.slice(0, length))
      }
      round.finishTrace(false)
      const previousUsage = finishedUsage
      finishedUsage = reportUsage(round)
      task?.chargeText(options.model, finishedUsage, previousUsage)
      activeRound = undefined
      responseId = round.responseId || responseId
      const imageStart = inlineImages.length
      if (responses) await inline!.publish(inlineImages, false)
      task?.completeStep()
      if (!round.calls.length) {
        // A quota increase may have arrived while the model was summarizing a budget stop.
        if (task && (finalAnswer ? !repeatedCalls && !task.exhausted && sentPlan !== task.task.plan
          : task.continueAfterBatch(options.signal))) {
          input.splice(options.initialInput.length, input.length, note(task.checkpoint()), ...input.slice(groupStart))
          batchStart = callsUsed
          groupStart = options.initialInput.length + 1
          reduced = true
          previousResponseId = undefined
          pendingResults = []
          emit({ type: 'text_delta', delta: '\n\n' })
          text += '\n\n'
          continue
        }
        break
      }
      if (!options.executeTool || finalAnswer) {
        const error = 'The provider requested more tools after the tool calls ended and did not return a final answer.'
        for (const call of round.calls) await options.onToolRejected?.(call, error, true)
        throw new StreamProtocolError(error)
      }
      // Keep each provider's assistant reply and tool results together in the continuation.
      if (task && callsUsed - batchStart >= task.batch) {
        // Carry the newest complete exchange across the batch boundary. It may
        // contain a file cursor, a user answer or a signed Gemini response.
        input.splice(options.initialInput.length, input.length, note(task.checkpoint()), ...input.slice(groupStart))
        batchStart = callsUsed
        round.responseStored = false
        reduced = true
      } else if (removedTools > 0) {
        // Retire only groups that the last successful request actually omitted.
        input.splice(groupStart - removedTools, removedTools)
      }
      groupStart = input.length
      if (responses) {
        // Some relays return both inline image data and function calls. Only the
        // local IDs are useful to the next tool round, never echo the encoded pixels.
        const items = round.output.filter(item => item.type !== 'image_generation_call')
        if (items.length < round.output.length) {
          reduced = true
          const ids = inlineImages.slice(imageStart).map(image => image.id)
          if (ids.length) input.push({ role: 'assistant',
            content: [{ type: 'output_text', text: '[Generated image IDs: ' + JSON.stringify(ids) + ']' }] })
        }
        input.push(...items)
      } else if (gemini) {
        input.push({ role: 'model', parts: round.output })
      } else {
        input.push({
          role: 'assistant', content: round.assistantText || null,
          ...(round.reasoningContent !== undefined ? { reasoning_content: round.reasoningContent } : {}),
          tool_calls: round.calls.map((call) => ({
            id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' }
          }))
        })
      }
      pendingResults = []
      // A provider repeating only cached IDs cannot make progress. Return those
      // results once, then ask for a conclusion without executing anything twice.
      repeatedCalls = round.calls.every(call => toolResults.has(call.id))
      const outputs = await scheduleTools(round.calls, task?.width ?? 3, options.signal, toolOutput, concurrentReads)
      for (const [i, call] of round.calls.entries()) {
        const output = outputs[i]
        if (gemini) {
          pendingResults.push({ functionResponse: {
            name: call.name, ...(call.geminiId && { id: call.geminiId }), response: JSON.parse(output)
          } })
          continue
        }
        pendingResults.push(responses
          ? { type: 'function_call_output', call_id: call.id, output }
          : { role: 'tool', tool_call_id: call.id, content: output })
      }
      if (gemini) input.push({ role: 'user', parts: pendingResults })
      else input.push(...pendingResults)
      previousResponseId = round.responseStored ? round.responseId : undefined
      if (text && !text.endsWith('\n')) {
        text += '\n\n'
        emit({ type: 'text_delta', delta: '\n\n' })
      }
    }
  } catch (error) {
    activeRound?.finishTrace(false)
    const failure: TurnFailure = error instanceof Error ? error : new Error(String(error))
    failure.textTurnHasProgress = hasProgress
    failure.partialUsage = reportUsage(activeRound?.visible || activeRound?.usage.input != null ? activeRound : undefined)
    if (options.network && !(failure instanceof DOMException)) failure.message = options.network.trace.clean(failure.message)
    throw failure
  }
  return { text, reasoning, responseId, usage: finishedUsage!, inlineImages }
}
