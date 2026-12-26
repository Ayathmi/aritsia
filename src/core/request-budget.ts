import type { Counter } from './tokenizer'
import { contextTotal, measureRequest } from './token-usage'
import { fitToolPage, toolByteLimit, wireBytes, type ToolPage } from './tool-pages'
import { reduceOfficeRead } from './office-read-output'
export { wireBytes } from './tool-pages'

type Data = Record<string, unknown>
export const HISTORY_BYTE_LIMIT = 192 * 1024

export function omitEmbeddedMedia(text: string) {
  return text.replace(/data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=_-]+/gi, '[Embedded $1]')
}

export function isContextOverflow(error: unknown) {
  const { status, message } = (error ?? {}) as { status?: number; message?: string }
  if (status === 413 || /^(?:HTTP\s+)?413\b/i.test(message ?? '')) return true
  if (status && status !== 400 && status !== 422) return false
  return /context[_ -](?:length[_ -]exceeded|window|overflow)|maximum context length|too many (?:input )?tokens|(?:request(?: entity)?|payload|body|prompt|input) (?:is )?too (?:long|large)|exceeds? (?:the )?(?:maximum |max )?(?:context|token)/i.test(message ?? '')
}

export function promptLimit(limit: number) {
  return limit - Math.min(16_384, Math.ceil(limit * 0.15))
}

function clip(text: string, length: number) {
  if (text.length <= length) return text
  const tail = Math.floor(length / 4)
  return text.slice(0, length - tail) + '\n[…omitted…]\n' + text.slice(-tail)
}

// Tool outputs are untrusted data. Keep IDs and status structured, even when the output
// contains a document dump or an encoded image. Never modify arguments or replay the tool.
function compactResult(value: unknown, limit: number, historical = false) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value)
  if (raw.length <= limit && wireBytes(raw) <= limit) return value
  let source: unknown = value
  if (typeof value === 'string') {
    try { source = JSON.parse(value) } catch { /* Plain text tool output. */ }
  }
  const data = source as Data | null
  // A page already seen by the model has a fixed cursor. When evicting its
  // records, keep the receipt instead of claiming it delivered a shorter page.
  if (historical && typeof data?.offset === 'number' &&
      (Array.isArray(data.files) || Array.isArray(data.images) || typeof data.structure === 'string')) {
    const receipt = {
      ok: data.ok === true, offset: data.offset, truncated: true,
      next_offset: typeof data.next_offset === 'number' ? data.next_offset : undefined,
      totalMatched: typeof data.totalMatched === 'number' ? data.totalMatched : undefined,
      note: 'Records from this previously delivered page have been omitted from history.'
    }
    return typeof value === 'string' ? JSON.stringify(receipt) : receipt
  }
  if (data?.structure) {
    const result = reduceOfficeRead(data, limit)
    if (result) return typeof value === 'string' ? JSON.stringify(result) : result
  }
  if (typeof data?.offset === 'number' && typeof data.totalMatched === 'number') {
    for (const key of ['files', 'images'] as const) {
      if (!Array.isArray(data[key])) continue
      const result = fitToolPage(data as ToolPage<typeof key>, key, limit)
      return typeof value === 'string' ? JSON.stringify(result) : result
    }
  }
  const fields = Object.entries(source && typeof source === 'object' && !Array.isArray(source) ? source : {})
    .filter(([key, v]) => /^(ok|status|error|name|relativePath|path|\w*id|offset|next_offset|totalMatched)$/i.test(key) &&
      (typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && v.length < 200)))
    .slice(0, 10)
  const excerpt = clip(omitEmbeddedMedia(raw).replace(/("(?:data|b64_json|base64)"\s*:\s*")[A-Za-z0-9+/]{1024,}={0,2}/gi, '$1[binary omitted]'), Math.floor(limit / 4))
  const result = { ...Object.fromEntries(fields), truncated: true, excerpt }
  return typeof value === 'string' ? JSON.stringify(result) : result
}

export function boundToolOutput(output: string): string {
  return compactResult(output, toolByteLimit) as string
}

export function toolOutputLog(payload: Data) {
  const json = JSON.stringify(payload)
  return json.length <= 6000 ? JSON.stringify(payload, null, 2) : boundToolOutput(json)
}

function reduceTool(message: Data, limit: number, historical = false): Data {
  if (message.role === 'tool') return { ...message, content: compactResult(message.content, limit, historical) }
  if (message.type === 'function_call_output') return { ...message, output: compactResult(message.output, limit, historical) }
  if (!Array.isArray(message.parts)) return message
  return { ...message, parts: message.parts.map(part => {
    const response = part.functionResponse
    return response ? { functionResponse: { ...response, response: compactResult(response.response, limit, historical) } } : part
  }) }
}

function offloadMedia(message: Data): Data {
  const key = message.parts ? 'parts' : 'content'
  const parts = message[key]
  if (!Array.isArray(parts)) return message
  const kept = parts.filter(p => !(p.image_url || p.inlineData || p.fileData))
  if (kept.length === parts.length) return message
  if (!kept.length) kept.push(key === 'parts' ? { text: '[Earlier image]' }
    : { type: parts[0].type === 'input_image' ? 'input_text' : 'text', text: '[Earlier image]' })
  return { ...message, [key]: kept }
}

// Preserve the beginning and outcome of a single oversized exchange if there is
// no room for even one whole turn. Never promote excerpts to system instructions.
function excerptTurn(turn: Data[], limit: number) {
  const messages = turn.filter(m => m.role === 'user' || m.role === 'assistant' || m.role === 'model')
  const selected = messages.length > 2 ? [messages[0], messages.at(-1)!] : messages
  return selected.map(message => {
    const key = message.parts ? 'parts' : 'content'
    const parts = message[key]
    const content = Array.isArray(parts) ? parts.map(part => part.text).join('\n') : String(parts)
    const text = clip(content, limit)
    return { ...message, [key]: Array.isArray(parts) ? [{ ...parts[0], text }] : text }
  })
}

/** Only the outbound view changes. A continuation's last assistant/tool group is indivisible. */
export function fitRequest(body: Data, model: string, count: Counter, contextLimit: number,
  initialCount: number, groupStart: number,
  options: { rejectedBytes?: number; byteLimit?: number; currentUserIndex?: number } = {}) {
  const recovery = options.rejectedBytes !== undefined
  const key = body.contents ? 'contents' : body.input ? 'input' : 'messages'
  const messages = body[key] as Data[]
  const current = options.currentUserIndex ?? (messages[initialCount - 1]?.role === 'user' ? initialCount - 1 : initialCount)
  const first = initialCount && (messages[0]?.role === 'system' || messages[0]?.role === 'developer') ? 1 : 0
  const start = Math.max(first, current)
  const prefix = messages.slice(0, first)
  const history = messages.slice(first, start)
  const latest = messages.slice(start, Math.min(start + 1, initialCount))
  const progress = messages.slice(start + 1, initialCount)
  const priorTools = messages.slice(initialCount, groupStart)
  // The note at the start of a resumed task or batch carries the task ledger and
  // clarification. A Gemini functionResponse also uses role=user, but is a tool.
  const note = priorTools[0]
  const taskState = note?.role === 'user' && (!Array.isArray(note.parts) || note.parts[0]?.text) ? [note] : []
  const group = messages.slice(groupStart)
  const tokenLimit = promptLimit(contextLimit)
  const baseBytes = wireBytes({ ...body, [key]: [...prefix, ...latest, ...taskState] })
  const normalLimit = Math.min(options.byteLimit ?? Infinity, Math.max(512 * 1024, baseBytes + HISTORY_BYTE_LIMIT))
  const originalBytes = wireBytes(body)
  const maxBytes = recovery ? Math.min(Math.floor(options.rejectedBytes! * 0.45), baseBytes + 32 * 1024) : normalLimit
  let tail = group
  const build = (past: Data[], tools: Data[], removedTools = priorTools.length - taskState.length) => {
    const input = [...prefix, ...past, ...latest, ...tools, ...tail]
    const request = { ...body, [key]: input }
    const breakdown = measureRequest(request, model, count)
    const bytes = wireBytes(request)
    return { request, breakdown, bytes, removedTools, tail, reduced: bytes < originalBytes,
      over: bytes > maxBytes || contextTotal(breakdown) > tokenLimit }
  }
  const full = build(history, [...progress, ...priorTools], 0)
  if (!full.over && !recovery) return full
  const resultCount = group.reduce((n, m) => n + Number(m.role === 'tool' || m.type === 'function_call_output') +
    (Array.isArray(m.parts) ? m.parts.filter(p => p.functionResponse).length : 0), 0)
  let perTool = Math.max(512, Math.min(recovery ? 4096 : 65536,
    Math.floor(Math.min(tokenLimit * 2, maxBytes - baseBytes) / Math.max(1, resultCount))))
  if (resultCount) tail = group.map(m => reduceTool(m, perTool))
  const past = history.map(offloadMedia)
  // Shed bulky earlier tool output before removing any entire exchanges. Keep
  // every call paired with a response, including parallel siblings and signatures.
  if (!recovery && priorTools.length > taskState.length) {
    const smaller = build(past, [...progress, ...priorTools.map(m => reduceTool(m, 1024, true))], 0)
    if (!smaller.over) return smaller
  }
  const lean = build(past, [...progress, ...taskState])
  if (!lean.over && (!recovery || lean.reduced)) return lean
  const checkpoint = past[0]?.role === 'developer' || past[0]?.role === 'system' ? past.shift() : undefined
  const kept: Data[] = []
  let minimal = build(checkpoint ? [checkpoint] : [], taskState)
  // Escaped JSON, CJK text and tool definitions vary greatly in token density.
  // Fit against the actual prompt before evicting the rest of the conversation.
  while (minimal.over && resultCount && perTool > 512) {
    perTool = Math.max(512, Math.floor(perTool / 2))
    tail = group.map(m => reduceTool(m, perTool))
    minimal = build(checkpoint ? [checkpoint] : [], taskState)
  }
  let room = maxBytes - minimal.bytes
  let tokens = (recovery ? Math.min(tokenLimit, Math.floor(contextTotal(full.breakdown) * 0.55)) : tokenLimit) -
    contextTotal(minimal.breakdown)
  for (let end = past.length; end > 0;) {
    let begin = end - 1
    while (begin > 0 && past[begin].role !== 'user') begin--
    const turn = past.slice(begin, end)
    const size = wireBytes(turn)
    const cost = contextTotal(measureRequest({ [key]: turn }, model, count))
    if (size > room || cost > tokens) {
      if (!kept.length) {
        for (let limit = 4096; limit >= 128; limit /= 2) {
          const excerpt = excerptTurn(turn, limit)
          if (wireBytes(excerpt) <= room && contextTotal(measureRequest({ [key]: excerpt }, model, count)) <= tokens) {
            kept.push(...excerpt)
            break
          }
        }
      }
      break
    }
    room -= size
    tokens -= cost
    kept.unshift(...turn)
    end = begin
  }
  if (checkpoint) kept.unshift(checkpoint)
  return build(kept, taskState)
}
