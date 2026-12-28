import { isMarkdownFile, isSupportedArtFile } from '@shared/models'
import type { AttachmentItem, Locale } from '@shared/types'
import { checkMarkdownSize, makeMarkdownAttachment } from '../../../core/markdown-file'

// Files pasted or dropped into WebView can have no native path. Capture their
// Markdown content just like a native import without creating a local file.
export async function inspectAttachments(sources: (string | File)[], locale: Locale): Promise<AttachmentItem[]> {
  const attachments: AttachmentItem[] = []
  for (const source of sources) {
    const name = typeof source === 'string' ? source : source.name
    if (!isSupportedArtFile(name)) continue
    const path = typeof source === 'string' ? source : window.aritsia.getPathForFile(source)
    if (path) {
      attachments.push(await window.aritsia.art.inspectFile(path))
    } else if (typeof source !== 'string' && isMarkdownFile(name)) {
      checkMarkdownSize(source.size, locale)
      const bytes = new Uint8Array(await source.arrayBuffer())
      attachments.push(makeMarkdownAttachment('att_' + crypto.randomUUID(), name, '', bytes, locale))
    }
  }
  return attachments
}
