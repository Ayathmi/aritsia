import { t } from '@shared/i18n'
import type { AttachmentItem, GeneratedImageItem, Locale, SubAgentMode, TimelineItem } from '@shared/types'
import { basename, guessImageMimeType } from '../../../core/path-utils'

export interface AlbumEntry {
  image: GeneratedImageItem
  item: TimelineItem
  prompt: string
  group?: number
}

export function albumSwipeStep(dx: number, dy: number) {
  if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return 0
  return dx < 0 ? 1 : -1
}

export function albumKeyStep(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0
  return event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
}

export interface AlbumDestination {
  attachToMain?: () => void
  generateInMain?: () => void
}

// Instant agents have no composer. Manual generation always writes to the
// parent session, including when invoked from a continuable agent.
export function albumDestination(mode: SubAgentMode | undefined, openMain: () => void): AlbumDestination {
  return {
    attachToMain: mode === 'instant' ? openMain : undefined,
    generateInMain: mode ? openMain : undefined
  }
}

export function imageAttachment(image: GeneratedImageItem): AttachmentItem {
  return {
    id: 'att_gen_' + crypto.randomUUID(), kind: 'image',
    name: basename(image.path), path: image.path, sourcePath: image.path,
    mimeType: guessImageMimeType(image.path), width: image.width, height: image.height
  }
}

export function layerLabel(entry: AlbumEntry, locale: Locale) {
  const layer = entry.image.geminiLayer
  if (!layer) return ''
  const position = t(locale, 'layerPosition', { index: layer.index + 1, count: layer.count })
  return entry.group ? t(locale, 'layerSet', { number: entry.group }) + ' · ' + position : position
}

// In-flight previews can move from an assistant to the queue and finally to an image_result.
// File paths stay stable through those transitions, unlike item IDs and per-request image indices.
export function collectAlbum(items: TimelineItem[], queued: TimelineItem[] = [], rootResults?: TimelineItem[]) {
  const entries = new Map<string, AlbumEntry>()
  const messages: TimelineItem[] = []
  const known = new Map<string, AlbumEntry>()
  const results = rootResults ? [...rootResults, ...queued, ...items] : [...items, ...queued]
  for (const item of results) {
    if (item.role !== 'image_result') continue
    const groups = new Set<string>()
    for (const image of item.images ?? []) if (image.geminiLayer) groups.add(image.geminiLayer.groupId)
    const numbers = new Map([...groups].map((id, i) => [id, i + 1]))
    for (const image of item.images ?? []) {
      known.set(image.path, {
        item, image, prompt: item.imageParams?.prompt || item.content,
        group: image.geminiLayer && numbers.size > 1 ? numbers.get(image.geminiLayer.groupId) : undefined
      })
    }
  }

  let userPrompt = ''
  for (const item of rootResults ? items : results) {
    if (item.role === 'user') userPrompt = item.content
    if (item.role === 'image_result') {
      if (!item.images?.length && !item.isStreaming) messages.push(item)
      for (const image of item.images ?? []) entries.set(image.path, known.get(image.path)!)
      continue
    }
    messages.push(item)
    if (item.role !== 'assistant') continue
    for (const image of [...(item.images ?? []), ...(item.liveImages ?? [])]) {
      if (!entries.has(image.path)) {
        entries.set(image.path, known.get(image.path) ?? {
          item, image, prompt: item.imageParams?.prompt || userPrompt
        })
      }
    }
    // Child agents refer to root results by file path. Older sessions sometimes
    // have just the tool preview; non-generation tool previews stay in the log.
    const calls = item.blocks?.length
      ? item.blocks.flatMap(block => block.type === 'tool' ? [block.toolCall] : [])
      : item.toolCalls
    for (const call of calls ?? []) {
      if (call.name !== 'generate_image') continue
      for (const path of call.previewImages ?? []) {
        if (!entries.has(path)) entries.set(path, known.get(path) ?? {
          item, image: { id: path, path }, prompt: userPrompt
        })
      }
    }
  }

  return { entries: [...entries.values()], messages }
}
