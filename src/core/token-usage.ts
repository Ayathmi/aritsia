import type { ContextBreakdown, TokenUsageInfo } from '@shared/types'
import type { Counter } from './tokenizer'
import { markdownSource } from './markdown-input'

type Data = Record<string, unknown>

/** Image tokenization varies with model, resizing and detail level. Never count encoded file bytes as prose. */
export function estimateImageTokens(model: string, width = 1024, height = 1024, detail?: string) {
  width = Math.max(1, width)
  height = Math.max(1, height)
  const m = model.toLowerCase()
  const patches = (side: number, maxSide: number, budget: number) => {
    const ratio = Math.min(1, maxSide / Math.max(width, height), Math.sqrt(budget * side * side / (width * height)))
    return Math.min(budget, Math.ceil(width * ratio / side) * Math.ceil(height * ratio / side))
  }
  if (m.includes('gemini')) return 258 * Math.ceil(width / 768) * Math.ceil(height / 768)
  if (m.includes('claude')) {
    return /4[.-][789]|(?:fable|mythos|opus|sonnet)-5/.test(m)
      ? patches(28, 2576, 4784) : patches(28, 1568, 1568)
  }
  if (/gpt-(?:6|5\.[2456])/.test(m)) {
    const original = detail === 'original' || (detail === 'auto' && m.includes('gpt-5.5'))
    return Math.ceil(1.2 * (original ? patches(32, 6000, 10000) : patches(32, 2048, 2500)))
  }
  if (/gpt-(?:4\.1|5)-(?:mini|nano)|o4-mini/.test(m)) {
    const multiplier = m.includes('o4-mini') ? 1.72 : m.includes('4.1-mini') ? 1.62 :
      m.includes('4.1-nano') ? 2.46 : m.includes('5-nano') ? 1.5 : 1.2
    return Math.ceil(multiplier * patches(32, Infinity, 1536))
  }
  const [base, tile] = m.includes('gpt-4o-mini') ? [2833, 5667]
    : m.includes('gpt-5') ? [70, 140] : /o1|o3/.test(m) ? [75, 150] : [85, 170]
  if (detail === 'low') return base
  const ratio = 768 / Math.min(width, height)
  return base + tile * Math.ceil(width * ratio / 512) * Math.ceil(height * ratio / 512)
}

// Dimensions are local measurement metadata. Do not serialize them into provider payloads.
const sizes = new WeakMap<object, { width?: number; height?: number }>()
export function rememberImageSize<T extends object>(part: T, source: { width?: number; height?: number }): T {
  const { width, height } = sizes.get(source) ?? source
  sizes.set(part, { width, height })
  return part
}

export const contextTotal = (value: ContextBreakdown) => value.conversation + value.tools + value.other

/** Billing totals, server usage for the last call and the active window are different measurements. */
export function activeContextTokens(usage?: TokenUsageInfo) {
  return usage?.replayedContext ? contextTotal(usage.replayedContext) : usage?.contextTokens
}

/** Compare against the full request, including the part addressed by previous_response_id.
 * Allow ordinary tokenizer differences. Never carry a high-water mark across actual compaction. */
export function replayedContext(input: ContextBreakdown, reported: number | undefined,
  visible: number, calls: number, reasoning: number, output: number) {
  const full = contextTotal(input)
  if (reported == null || full - reported < Math.max(64, full / 3)) return
  return measureStep(input, full, visible, calls, reasoning, output)
}

/** Classify the actual protocol payload; wire-only base64, IDs and options are not prompt text. */
export function measureRequest(body: Data, model: string, count: Counter): ContextBreakdown {
  const usage = { conversation: 0, tools: 0, other: 3 }
  const add = (value: unknown, bucket: keyof ContextBreakdown, assistant = false) => {
    if (!value) return
    if (typeof value === 'string') {
      const divider = assistant ? value.indexOf('[Tool activity]\n') : -1
      if (divider >= 0) {
        usage.conversation += count(value.slice(0, divider))
        usage.tools += count(value.slice(divider))
      } else usage[bucket] += count(value)
      return
    }
    if (Array.isArray(value)) {
      for (const part of value) add(part, bucket, assistant)
      return
    }
    const part = value as Data
    const document = markdownSource(part)
    if (document) {
      usage.conversation += count(document.text)
    } else if (part.image_url || part.inlineData || part.fileData || part.type === 'image_generation_call') {
      const dimensions = sizes.get(part)
      usage.other += estimateImageTokens(model, dimensions?.width, dimensions?.height,
        String(part.detail ?? (part.image_url as Data)?.detail ?? 'auto'))
    } else if (part.thought) {
      add(part.text, 'other')
    } else if (part.functionCall || part.functionResponse) {
      usage.tools += count(JSON.stringify(part.functionCall ?? part.functionResponse))
    } else {
      add(part.text ?? part.refusal ?? part.parts ?? part.summary, bucket, assistant)
    }
  }
  add(body.instructions, 'other')
  add(body.systemInstruction, 'other')
  if (Array.isArray(body.tools) && body.tools.length) usage.tools += count(JSON.stringify(body.tools))
  const messages = body.messages ?? body.contents ?? body.input
  if (typeof messages === 'string') add(messages, 'conversation')
  if (Array.isArray(messages)) for (const message of messages as Data[]) {
    const role = message.role
    const bucket = role === 'tool' || message.type === 'function_call' || message.type === 'function_call_output'
      ? 'tools' : role === 'user' || role === 'assistant' || role === 'model' ? 'conversation' : 'other'
    usage.other += 3
    add(role, 'other')
    add(message.content ?? message.parts ?? message, bucket, role === 'assistant' || role === 'model')
    add(message.reasoning_content, 'other')
    if (message.type === 'function_call') {
      add(message.name, 'tools')
      add(message.arguments, 'tools')
    }
    add(message.output, 'tools')
    if (message.tool_calls) usage.tools += count(JSON.stringify(message.tool_calls))
  }
  return usage
}

export function estimateRequestTokens(body: Data, model: string, count: Counter): number {
  return contextTotal(measureRequest(body, model, count))
}

// Calibrate the two sides separately: e.g. an exact server output count cannot inflate the tool schemas.
function scale(value: ContextBreakdown, total: number): ContextBreakdown {
  const estimated = contextTotal(value)
  if (!estimated) return { conversation: 0, tools: 0, other: total }
  const conversation = Math.round(value.conversation * total / estimated)
  const tools = Math.round((value.conversation + value.tools) * total / estimated) - conversation
  return { conversation, tools, other: total - conversation - tools }
}

export function measureStep(input: ContextBreakdown, inputTokens: number, visible: number, calls: number,
  reasoning: number, outputTokens: number): ContextBreakdown {
  const prompt = scale(input, inputTokens)
  const thought = Math.min(reasoning, outputTokens)
  const reply = scale({ conversation: visible, tools: calls, other: 0 }, outputTokens - thought)
  return { conversation: prompt.conversation + reply.conversation, tools: prompt.tools + reply.tools,
    other: prompt.other + reply.other + thought }
}

export interface RoundUsage {
  input?: number
  output?: number
  reasoning?: number
}

function tokenCount(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return
  const count = Number(value)
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined
}

// A relay may send incremental, duplicate, empty or out-of-order usage frames.
// These counters are cumulative within one HTTP response only.
export class InvocationCounters {
  private prompt = 0
  private toolPrompt = 0
  private cached = 0
  private completion = 0
  private total = 0
  private reasoning?: number

  read(data: Data, gemini = false): RoundUsage {
    const details = (data.output_tokens_details ?? data.completion_tokens_details) as Data | undefined
    const prompt = tokenCount(gemini ? data.promptTokenCount : data.input_tokens ?? data.prompt_tokens)
    const completion = tokenCount(gemini ? data.candidatesTokenCount : data.output_tokens ?? data.completion_tokens)
    const reasoning = tokenCount(gemini ? data.thoughtsTokenCount : details?.reasoning_tokens ?? data.reasoning_tokens)
    const total = tokenCount(gemini ? data.totalTokenCount : data.total_tokens)
    this.prompt = Math.max(this.prompt, prompt ?? 0)
    if (gemini) {
      this.toolPrompt = Math.max(this.toolPrompt, tokenCount(data.toolUsePromptTokenCount) ?? 0)
    } else {
      const inputDetails = (data.input_tokens_details ?? data.prompt_tokens_details) as Data | undefined
      const hit = tokenCount(data.prompt_cache_hit_tokens)
      const miss = tokenCount(data.prompt_cache_miss_tokens)
      if (hit != null && miss != null) this.prompt = Math.max(this.prompt, hit + miss)
      this.cached = Math.max(this.cached, hit ?? 0, tokenCount(inputDetails?.cached_tokens) ?? 0)
    }
    this.completion = Math.max(this.completion, completion ?? 0)
    this.total = Math.max(this.total, total ?? 0)
    if (reasoning != null) this.reasoning = Math.max(this.reasoning ?? 0, reasoning)

    // Gemini counts thoughts separately. Only derive missing fields from a consistent total.
    let input = this.prompt + this.toolPrompt
    let output = this.completion + (gemini && this.completion ? this.reasoning ?? 0 : 0)
    // Only add cached tokens if the provider's total confirms that prompt excludes them.
    if (output && this.total === input + output + this.cached) input += this.cached
    if (!input && output && this.total > output) input = this.total - output
    if (input && (gemini || !output) && this.total > input) output = Math.max(output, this.total - input)
    return { input: input || undefined, output: output || undefined, reasoning: this.reasoning }
  }
}

/** Repeated stream frames carry cumulative counters. Add the resolved figures only once per round. */
export function computeStepUsageMetrics(
  previous: TokenUsageInfo | undefined,
  server: RoundUsage,
  estimate: { input: () => number; visible: () => number; reasoning: () => number },
  activeMs: number
): TokenUsageInfo {
  const input = server.input ?? estimate.input()
  const reasoning = server.reasoning ?? Math.min(server.output ?? Infinity, estimate.reasoning())
  const output = server.output ?? (reasoning + estimate.visible())
  const inputTokens = (previous?.inputTokens ?? 0) + input
  const outputTokens = (previous?.outputTokens ?? 0) + output
  const estimated = server.input == null || server.output == null
  return {
    inputTokens, outputTokens,
    reasoningTokens: (previous?.reasoningTokens ?? 0) + reasoning,
    totalTokens: inputTokens + outputTokens,
    contextTokens: input + output,
    estimated: estimated || Boolean(previous?.estimated),
    contextEstimated: estimated,
    activeOutputDurationMs: activeMs,
    tokensPerSecond: activeMs > 0 ? Number((outputTokens / Math.max(0.05, activeMs / 1000)).toFixed(1)) : 0
  }
}
