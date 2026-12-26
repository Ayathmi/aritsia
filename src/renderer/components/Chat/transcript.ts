import type { AssistantContentBlock, TimelineItem } from '@shared/types'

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

interface Row {
  key: string
  item: TimelineItem
  part?: MessagePart
  start: number
  end: number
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
  const rows: Row[] = []
  let start = 0
  for (const item of messages) {
    const blocks = assistantBlocks(item)
    if (!blocks.length) {
      const end = start + (measured.get(item.id) ?? (item.role === 'system' ? 68 : 116))
      rows.push({ key: item.id, item, start, end })
      start = end
      continue
    }
    blocks.forEach((block, index) => {
      const key = item.id + '/' + block.id
      const first = index === 0, last = index === blocks.length - 1
      const estimate = block.type === 'text' ? 110 : block.type === 'ask' ? 150 : 48
      const end = start + (measured.get(key) ?? (estimate + (first ? 26 : 0) + (last ? 64 : 0)))
      rows.push({ key, item, part: { first, last, block }, start, end })
      start = end
    })
  }
  return rows
}

function rowAt(rows: Row[], y: number) {
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (rows[mid].end <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function transcriptWindow(rows: Row[], top: number, height: number) {
  const preload = Math.max(320, height * 0.6)
  const from = rowAt(rows, top - preload)
  const to = Math.min(rows.length, rowAt(rows, top + height + preload) + 1)
  const total = rows.at(-1)?.end ?? 0
  return { from, to, before: rows[from]?.start ?? total, after: total - (rows[to]?.start ?? total) }
}

export function readingPosition(rows: Row[], top: number, atEnd: boolean): ReadingPosition {
  const index = Math.min(rowAt(rows, top), rows.length - 1)
  const anchor = rows[index]
  return { key: anchor?.key, index, offset: top - (anchor?.start ?? 0), atEnd }
}

export function readingTop(rows: Row[], position: ReadingPosition, height: number) {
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
