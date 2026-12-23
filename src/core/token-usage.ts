import type { TokenUsageInfo } from '@shared/types'
import type { Counter } from './tokenizer'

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

/** Count only model-visible input, including tool declarations and results. */
export function estimateRequestTokens(body: Data, model: string, count: Counter): number {
  function part(value: unknown): number {
    if (!value) return 0
    if (typeof value === 'string') return count(value)
    if (Array.isArray(value)) return value.reduce((n, v) => n + part(v), 0)
    const v = value as Data
    if (v.image_url || v.inlineData || v.fileData || v.type === 'image_generation_call') {
      return estimateImageTokens(model, undefined, undefined, String(v.detail ?? (v.image_url as Data)?.detail ?? 'auto'))
    }
    if (v.functionCall || v.functionResponse) return count(JSON.stringify(v.functionCall || v.functionResponse))
    return part(v.text || v.refusal || v.parts || v.summary)
  }
  const messages = (body.messages ?? body.contents ?? body.input ?? []) as Data[]
  let tokens = 3 + part(body.instructions) + part(body.systemInstruction)
  if (body.tools) tokens += count(JSON.stringify(body.tools))
  for (const message of messages) {
    tokens += 3 + part(message.role) + part(message.content ?? message.parts ?? message)
    tokens += part(message.reasoning_content) + part(message.output)
    if (message.type === 'function_call') tokens += part(message.name) + part(message.arguments)
    if (message.tool_calls) tokens += count(JSON.stringify(message.tool_calls))
  }
  return tokens
}

export interface RoundUsage {
  input?: number
  output?: number
  reasoning?: number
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
