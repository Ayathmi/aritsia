import { wrapUntrustedContent } from '@shared/security'
import type { AttachmentItem, Locale, TextApiType, TimelineItem } from '@shared/types'
import { basename } from './path-utils'

type Part = Record<string, unknown>
type Source = { name: string; text: string }
// Keep the decoded source out of the wire body while counting document tokens.
const nativeFiles = new WeakMap<object, Source>()
export const markdownSource = (part: object) => nativeFiles.get(part)

function encode(text: string) {
  const bytes = new TextEncoder().encode(text)
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)))
  }
  return btoa(chunks.join(''))
}

export function markdownContext(source: Source): string {
  return wrapUntrustedContent('markdown_document', basename(source.name), source.text)
}

export function hasMarkdownInput(history: TimelineItem[]): boolean {
  return history.some(item => item.role === 'user' && item.attachments?.some(file => file.kind === 'markdown'))
}

export function markdownParts(
  attachments: AttachmentItem[], protocol: TextApiType, current: boolean, locale: Locale
): Part[] {
  const parts: Part[] = []
  for (const att of attachments) {
    if (att.kind !== 'markdown') continue
    const name = basename(att.name)
    const text = att.markdownText
    if (text == null) {
      throw new Error(locale === 'zh_CN' ? '无法读取 Markdown 附件，请重新附加文件。' :
        'The Markdown attachment is missing its contents. Attach the file again.')
    }
    const source = { name, text }
    // Chat Completions only accepts PDF file parts. Historical turns replay
    // as text so the normal conversation compactor can summarize the content.
    if (protocol === 'chat_completions' || !current || !text.length) {
      parts.push({ type: protocol === 'responses' ? 'input_text' : 'text', text: markdownContext(source) })
      continue
    }
    let file: Part
    if (protocol === 'responses') {
      const filename = /\.(md|markdown)$/i.test(name) ? name : name + '.md'
      file = { type: 'input_file', filename, file_data: 'data:text/markdown;base64,' + encode(text) }
    } else {
      parts.push({ type: 'text', text: '[Markdown attachment: ' + JSON.stringify(name) + ']' })
      file = { inlineData: { mimeType: 'text/plain', data: encode(text) } }
    }
    nativeFiles.set(file, source)
    parts.push(file)
  }
  return parts
}

/** Convert only our own document parts on an explicit file-type rejection
 * from a compatibility endpoint. Do not alter image parts or stored messages. */
export function sendMarkdownAsText(input: Part[]) {
  let changed = false
  for (const [index, message] of input.entries()) {
    const key = message.parts ? 'parts' : 'content'
    const parts = message[key]
    if (!Array.isArray(parts) || !parts.some(part => nativeFiles.has(part))) continue
    input[index] = { ...message, [key]: parts.map(part => {
      const source = nativeFiles.get(part)
      if (!source) return part
      const text = markdownContext(source)
      return key === 'parts' ? { text } : { type: 'input_text', text }
    }) }
    changed = true
  }
  return changed
}
