import type { AttachmentItem, Locale } from '@shared/types'

const maxMarkdownBytes = 2 * 1024 * 1024

export function checkMarkdownSize(size: number, locale: Locale): void {
  if (size > maxMarkdownBytes) {
    throw new Error(locale === 'zh_CN' ? 'Markdown 附件不能超过 2 MiB' : 'Markdown attachments cannot exceed 2 MiB.')
  }
}

// Capture the source once. The preview and every model request use this same
// snapshot, including indentation, fenced code and the original line endings.
export function makeMarkdownAttachment(
  id: string, name: string, path: string, bytes: Uint8Array, locale: Locale
): AttachmentItem {
  checkMarkdownSize(bytes.byteLength, locale)
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  let markdownText: string
  try {
    markdownText = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    throw new Error(locale === 'zh_CN'
      ? '无法读取 Markdown 编码，请使用 UTF-8 或带 BOM 的 UTF-16'
      : 'Cannot decode Markdown. Save the file as UTF-8 or UTF-16 with a BOM.')
  }
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(markdownText)) {
    throw new Error(locale === 'zh_CN' ? 'Markdown 附件包含二进制数据' : 'The Markdown attachment contains binary data.')
  }
  return { id, name, path, sourcePath: path, kind: 'markdown', mimeType: 'text/markdown', markdownText }
}
