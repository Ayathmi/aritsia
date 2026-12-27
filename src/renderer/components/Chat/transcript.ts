import type { AssistantContentBlock, TimelineItem } from '@shared/types'
import { Lexer } from 'marked'

/** Old conversations stored reasoning, tools and the answer in separate fields. */
export function assistantBlocks(item: TimelineItem): AssistantContentBlock[] {
  if (item.role !== 'assistant') return []
  if (item.blocks?.length) return item.blocks
  const blocks: AssistantContentBlock[] = []
  if (item.reasoning || item.isReasoningActive) {
    blocks.push({ id: item.id + '_legacy_r', type: 'reasoning', text: item.reasoning || '', active: item.isReasoningActive })
  }
  for (const toolCall of item.toolCalls ?? []) {
    blocks.push({ id: item.id + '_legacy_tc_' + toolCall.id, type: 'tool', toolCall })
  }
  if (item.content) blocks.push({ id: item.id + '_legacy_t', type: 'text', text: item.content })
  return blocks
}

export interface MessagePart {
  first: boolean
  last: boolean
  block: AssistantContentBlock
}

export interface TranscriptRow {
  key: string
  item: TimelineItem
  part?: MessagePart
  start: number
  end: number
}

// Keep fenced code, tables, lists and quotations intact. Block tokenization
// skips inline markup, syntax highlighting and math rendering for unseen rows.
const fragments = new WeakMap<object, { text: string; parts: string[] }>()

export function replyParts(text: string): string[] {
  if (text.length < 1200 || !text.includes('\n')) return [text]
  const source = text.replaceAll('\r\n', '\n')
  const blocks = new Lexer().blockTokens(source)
  // Reference definitions may point across the entire reply. Marked consumes
  // them while lexing, so only split a lossless sequence of raw blocks.
  if (blocks.map(b => b.raw).join('') !== source) return [text]
  const parts: string[] = []
  let start = 0, end = 0
  let formula = ''
  let crlf = text.indexOf('\r\n')
  for (const block of blocks) {
    const length = end - start
    if (block.type !== 'space' && !formula && (length >= 800 || (length > 128 && length + block.raw.length > 1200))) {
      parts.push(text.slice(start, end))
      start = end
    }
    if (block.type !== 'code') {
      for (const [token] of block.raw.matchAll(/\$\$|\\[\[\]]/g)) {
        if (formula === token) formula = ''
        else if (!formula && token !== '\\]') formula = token === '$$' ? token : '\\]'
      }
    }
    end += block.raw.length
    // Marked parses LF. Keep original line endings for source-code copy.
    while (crlf >= 0 && crlf < end) {
      end++
      crlf = text.indexOf('\r\n', crlf + 2)
    }
  }
  parts.push(text.slice(start))
  return parts
}

function renderBlocks(item: TimelineItem) {
  const blocks = assistantBlocks(item)
  if (!blocks.some(block => block.type === 'text' && block.text.length >= 1200)) return blocks
  const result: AssistantContentBlock[] = []
  for (const block of blocks) {
    if (block.type !== 'text' || block.text.length < 1200) {
      result.push(block)
      continue
    }
    const source = item.blocks?.length ? block : item
    let cached = fragments.get(source)
    if (cached?.text !== block.text) {
      cached = { text: block.text, parts: replyParts(block.text) }
      fragments.set(source, cached)
    }
    cached.parts.forEach((text, i) => {
      result.push({ type: 'text', text, id: i ? block.id + '/part' + i : block.id })
    })
  }
  return result
}

export interface ReadingPosition {
  key?: string
  index?: number
  offset: number
  atEnd: boolean
}

// The estimate only represents unvisited rows. Actual row sizes include the gap
// before the next message and any expanded tools, math, attachments or prompts.
export function transcriptRows(messages: TimelineItem[], measured: Map<string, number>) {
  const rows: TranscriptRow[] = []
  let start = 0
  for (const item of messages) {
    const blocks = renderBlocks(item)
    if (!blocks.length) {
      const end = start + (measured.get(item.id) ?? (item.role === 'system' ? 68 : 116))
      rows.push({ key: item.id, item, start, end })
      start = end
      continue
    }
    blocks.forEach((block, index) => {
      const key = item.id + '/' + block.id
      const first = index === 0, last = index === blocks.length - 1
      const estimate = block.type === 'text' ? Math.max(60, Math.ceil(block.text.length / 80) * 26)
        : block.type === 'ask' ? 150 : 48
      const end = start + (measured.get(key) ?? (estimate + (first ? 26 : 0) + (last ? 64 : 0)))
      rows.push({ key, item, part: { first, last, block }, start, end })
      start = end
    })
  }
  return rows
}

function rowAt(rows: TranscriptRow[], y: number) {
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (rows[mid].end <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function transcriptWindow(rows: TranscriptRow[], top: number, height: number) {
  const preload = Math.max(48, Math.min(112, height * 0.12))
  const from = rowAt(rows, top - preload)
  const to = Math.min(rows.length, rowAt(rows, top + height + preload) + 1)
  const total = rows.at(-1)?.end ?? 0
  return { from, to, before: rows[from]?.start ?? total, after: total - (rows[to]?.start ?? total) }
}

export function readingPosition(rows: TranscriptRow[], top: number, atEnd: boolean): ReadingPosition {
  const index = Math.min(rowAt(rows, top), rows.length - 1)
  const anchor = rows[index]
  return { key: anchor?.key, index, offset: top - (anchor?.start ?? 0), atEnd }
}

export function readingTop(rows: TranscriptRow[], position: ReadingPosition, height: number) {
  if (!position.atEnd) {
    if (!position.key) return position.offset
    const current = rows[position.index!]
    // Ordinarily only the tail changes. Compaction may insert a checkpoint
    // earlier in the list, so use the stable ID when the row has moved.
    const row = current?.key === position.key ? current : rows.find(r => r.key === position.key)
    if (row) return row.start + position.offset
  }
  return Math.max(0, (rows.at(-1)?.end ?? 0) - height)
}
