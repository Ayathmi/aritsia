import { isContextOverflow, promptLimit, wireBytes } from './request-budget'
import type { Counter } from './tokenizer'

export interface CompactionBudget {
  bytes: number
  tokens: number
}

function cut(text: string, index: number) {
  return /[\uD800-\uDBFF]/.test(text.charAt(index - 1)) ? index - 1 : index
}

/** Limit generated text and optional verbatim references. Source turns are split, never clipped. */
export function boundedText(text: string, count: Counter, budget: CompactionBudget): string {
  let end = Math.min(text.length, budget.bytes)
  while (end > 0) {
    const part = text.slice(0, cut(text, end))
    const bytes = wireBytes(part)
    if (bytes > budget.bytes) {
      end = Math.floor(end * budget.bytes / bytes)
      continue
    }
    const tokens = count(part)
    if (tokens <= budget.tokens) return part
    end = Math.floor(end * budget.tokens / tokens)
  }
  return ''
}

// Keep complete turns first, then prefer message and line boundaries inside one oversized turn.
function splitTurn(text: string): [string, string] {
  const middle = Math.floor(text.length / 2)
  const line = text.lastIndexOf('\n', middle)
  const index = cut(text, line > middle / 2 ? line + 1 : middle)
  return [text.slice(0, index), text.slice(index)]
}

function takeBatch(pending: string[], prefix: string, count: Counter, budget: CompactionBudget) {
  const batch: string[] = []
  let bytes = wireBytes(prefix)
  let tokens = count(prefix)
  while (pending.length) {
    const turn = pending.at(-1)!
    const size = turn.length + bytes <= budget.bytes ? wireBytes(turn) : Infinity
    const cost = bytes + size <= budget.bytes ? count(turn) + 2 : Infinity
    if (tokens + cost <= budget.tokens) {
      batch.push(pending.pop()!)
      bytes += size
      tokens += cost
    } else if (batch.length) {
      break
    } else {
      const [left, right] = splitTurn(turn)
      if (!left || !right) throw new Error('Context budget too small for a summary fragment.')
      pending.pop()
      pending.push(right, left)
    }
  }
  return { batch, bytes, tokens }
}

/**
 * Bound both the provider window and the relay's JSON body. On rejection, replay
 * only the unaccepted batch and keep the smaller cap for subsequent fragments.
 */
export async function summarizeTurns(
  turns: string[], model: string, system: string, contextLimit: number, count: Counter,
  submit: (prompt: string, maxTokens: number) => Promise<string>
) {
  const output = Math.min(2048, Math.floor(contextLimit / 8))
  // Reserve protocol framing outside of the string fields (all three short-text APIs).
  const budget = {
    bytes: 64 * 1024 - 1024 - wireBytes(system) - wireBytes(model),
    tokens: Math.min(24_000, promptLimit(contextLimit) - output - count(system) - 64)
  }
  const summaryBudget = () => ({
    tokens: Math.min(output, Math.floor(budget.tokens / 3)),
    bytes: Math.floor(budget.bytes / 3)
  })
  const pending = turns.map((turn, i) => i ? '\n\n' + turn : turn).reverse()
  let summary = ''
  while (pending.length) {
    const carryBudget = summaryBudget()
    const carry = boundedText(summary, count, carryBudget)
    const prefix = carry ? `[Previous Summary]\n${carry}\n\n[Next fragment]\n` : ''
    const { batch, bytes, tokens } = takeBatch(pending, prefix, count, budget)
    try {
      const response = await submit(prefix + batch.join(''), carryBudget.tokens)
      summary = boundedText(response, count, carryBudget)
      if (!summary) throw new Error('Context compaction returned no summary.')
    } catch (error) {
      if (!isContextOverflow(error) || bytes < 512) throw error
      budget.bytes = Math.floor(bytes / 2)
      budget.tokens = Math.min(budget.tokens, Math.max(256, Math.floor(tokens / 2)))
      pending.push(...batch.reverse())
    }
  }
  return { summary, referenceBudget: summaryBudget() }
}
