import type { OfficeDocInfo } from './types'

export interface DocumentSliceOptions {
  /** 1-based start/end for paragraphs, slides, or PDF pages */
  fromIndex: number
  toIndex: number
  /** Excel specific: 0-based sheet index + A1:F20 range string */
  sheetIndex?: number
  cellRange?: string
  /** PowerPoint specific: include speaker notes */
  includeSpeakerNotes?: boolean
  /** Optional PDF extracted pages text */
  pdfPagesText?: string[]
}

export interface DocumentSliceResult {
  anchor: string
  markdown: string
  estimatedTokens: number
  scannedPdfHint?: boolean
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) cjk++
  }
  const nonCjk = text.length - cjk
  return Math.max(1, Math.ceil(cjk * 1.4 + nonCjk / 3.8))
}

function colLettersToIndex(letters: string): number {
  let idx = 0
  const up = letters.toUpperCase()
  for (let i = 0; i < up.length; i++) {
    idx = idx * 26 + (up.charCodeAt(i) - 64)
  }
  return Math.max(0, idx - 1)
}

export function parseA1Range(
  rangeStr: string,
  maxRows: number,
  maxCols: number
): { r1: number; c1: number; r2: number; c2: number } {
  const m = /^\s*([A-Za-z]+)(\d+)\s*:\s*([A-Za-z]+)(\d+)\s*$/.exec(rangeStr || '')
  if (!m) {
    return {
      r1: 0,
      c1: 0,
      r2: Math.max(0, Math.min(maxRows - 1, 29)),
      c2: Math.max(0, Math.min(maxCols - 1, 15))
    }
  }
  const c1 = colLettersToIndex(m[1])
  const r1 = Math.max(0, parseInt(m[2], 10) - 1)
  const c2 = colLettersToIndex(m[3])
  const r2 = Math.max(0, parseInt(m[4], 10) - 1)
  return {
    r1: Math.min(r1, r2),
    c1: Math.min(c1, c2),
    r2: Math.min(Math.max(0, maxRows - 1), Math.max(r1, r2)),
    c2: Math.min(Math.max(0, maxCols - 1), Math.max(c1, c2))
  }
}

function csvEscape(val: string): string {
  const s = String(val ?? '')
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

/**
 * F08: Export structured Markdown / CSV / JSON from parsed Office or PDF documents.
 */
export function exportDocumentStructured(
  docInfo: OfficeDocInfo,
  format: 'markdown' | 'csv' | 'json',
  pdfPagesText?: string[]
): string {
  if (format === 'json') {
    if (docInfo.category === 'pdf' && pdfPagesText) {
      return JSON.stringify(
        {
          name: docInfo.name,
          category: 'pdf',
          pages: pdfPagesText.map((text, idx) => ({ page: idx + 1, text }))
        },
        null,
        2
      )
    }
    return JSON.stringify(
      {
        name: docInfo.name,
        category: docInfo.category,
        format: docInfo.format,
        pageCount: docInfo.pageCount,
        word: docInfo.word || undefined,
        excel: docInfo.excel
          ? {
              sheets: docInfo.excel.sheets.map((s) => ({
                name: s.name,
                rows: s.rows
              }))
            }
          : undefined,
        powerpoint: docInfo.powerpoint || undefined
      },
      null,
      2
    )
  }

  if (format === 'csv' && docInfo.category === 'excel' && docInfo.excel?.sheets?.length) {
    return docInfo.excel.sheets
      .map((sh) => {
        const header = `# Sheet: ${sh.name}`
        const lines = (sh.rows || []).map((row) => row.map(csvEscape).join(','))
        return `${header}\n${lines.join('\n')}`
      })
      .join('\n\n')
  }

  if (docInfo.category === 'pdf' && pdfPagesText) {
    return pdfPagesText
      .map((txt, idx) => `## Page ${idx + 1}\n\n${txt.trim() || '*(Scanned / image-only page)*'}`)
      .join('\n\n---\n\n')
  }

  if (docInfo.category === 'word' && docInfo.word) {
    const parts: string[] = [`# ${docInfo.name}`]
    for (const p of docInfo.word.paragraphs || []) {
      const style = (p.style || '').toLowerCase()
      if (style.includes('heading 1')) parts.push(`# ${p.text}`)
      else if (style.includes('heading 2')) parts.push(`## ${p.text}`)
      else if (style.includes('heading 3')) parts.push(`### ${p.text}`)
      else if (p.text.trim()) parts.push(p.text)
    }
    for (const tbl of docInfo.word.tables || []) {
      if (!tbl.rows || tbl.rows.length === 0) continue
      const cols = Math.max(...tbl.rows.map((r) => r.length))
      const header = tbl.rows[0]
      const sep = Array.from({ length: cols }, () => '---')
      const body = tbl.rows.slice(1)
      parts.push(
        [
          `| ${header.join(' | ')} |`,
          `| ${sep.join(' | ')} |`,
          ...body.map((r) => `| ${r.join(' | ')} |`)
        ].join('\n')
      )
    }
    return parts.join('\n\n')
  }

  if (docInfo.category === 'excel' && docInfo.excel) {
    return docInfo.excel.sheets
      .map((sh) => {
        const rows = sh.rows || []
        if (rows.length === 0) return `## ${sh.name}\n*(empty)*`
        const cols = Math.max(1, ...rows.map((r) => r.length))
        const head = rows[0]
        const sep = Array.from({ length: cols }, () => '---')
        const body = rows.slice(1, 200)
        return [
          `## ${sh.name}`,
          `| ${head.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`,
          `| ${sep.join(' | ')} |`,
          ...body.map((r) => `| ${r.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`)
        ].join('\n')
      })
      .join('\n\n')
  }

  if (docInfo.category === 'powerpoint' && docInfo.powerpoint) {
    return docInfo.powerpoint.slides
      .map((s) => {
        const lines = [`## Slide ${s.index + 1}: ${s.title || '(Untitled)'}`]
        if (s.texts?.length) lines.push(s.texts.map((t) => `- ${t}`).join('\n'))
        if (s.notes?.trim()) lines.push(`> **Speaker Notes:** ${s.notes.trim()}`)
        return lines.join('\n\n')
      })
      .join('\n\n---\n\n')
  }

  return docInfo.summaryText || ''
}

/**
 * F08: Selective Range Extraction with verifiable citation anchors + live Token estimation.
 */
export function buildSelectiveDocumentSlice(
  docInfo: OfficeDocInfo,
  opts: DocumentSliceOptions
): DocumentSliceResult {
  const safeName = docInfo.name || 'document'
  const lo = Math.max(1, Math.min(opts.fromIndex, opts.toIndex))
  const hi = Math.max(lo, opts.toIndex)

  if (docInfo.category === 'pdf') {
    const pages = opts.pdfPagesText || []
    const clampedHi = Math.min(pages.length, hi)
    const slice = pages.slice(lo - 1, clampedHi)
    const anchor = `[pdf:${safeName}#p${lo}${clampedHi > lo ? `-p${clampedHi}` : ''}]`
    const body = slice
      .map((txt, idx) => `### Page ${lo + idx}\n${txt.trim() || '(Scanned/no text layer)'}`)
      .join('\n\n')
    const totalChars = slice.reduce((acc, s) => acc + s.trim().length, 0)
    const markdown = `${anchor}\n${body}`
    return {
      anchor,
      markdown,
      estimatedTokens: estimateTextTokens(markdown),
      scannedPdfHint: slice.length > 0 && totalChars < 20
    }
  }

  if (docInfo.category === 'excel' && docInfo.excel?.sheets?.length) {
    const shIdx = Math.max(0, Math.min(docInfo.excel.sheets.length - 1, opts.sheetIndex ?? 0))
    const sh = docInfo.excel.sheets[shIdx]
    const rows = sh.rows || []
    const maxCols = Math.max(1, ...rows.map((r) => r.length))
    const { r1, c1, r2, c2 } = parseA1Range(opts.cellRange || 'A1:H30', rows.length, maxCols)
    const rangeLabel = opts.cellRange?.trim() || `A1:${String.fromCharCode(65 + Math.min(25, c2))}${r2 + 1}`
    const anchor = `[sheet:${safeName}!${sh.name}!${rangeLabel}]`

    const slicedRows = rows.slice(r1, r2 + 1).map((row) => row.slice(c1, c2 + 1))
    const colCount = Math.max(1, c2 - c1 + 1)
    const header = slicedRows[0] || []
    const sep = Array.from({ length: colCount }, () => '---')
    const tableMd = [
      `| ${header.map((c) => (c || '').replace(/\|/g, '\\|')).join(' | ')} |`,
      `| ${sep.join(' | ')} |`,
      ...slicedRows.slice(1).map((r) => `| ${r.map((c) => (c || '').replace(/\|/g, '\\|')).join(' | ')} |`)
    ].join('\n')
    const markdown = `${anchor}\n${tableMd}`
    return {
      anchor,
      markdown,
      estimatedTokens: estimateTextTokens(markdown)
    }
  }

  if (docInfo.category === 'powerpoint' && docInfo.powerpoint?.slides?.length) {
    const slides = docInfo.powerpoint.slides
    const clampedHi = Math.min(slides.length, hi)
    const slice = slides.slice(lo - 1, clampedHi)
    const anchor = `[ppt:${safeName}#s${lo}${clampedHi > lo ? `-s${clampedHi}` : ''}]`
    const body = slice
      .map((s) => {
        const parts = [`### Slide ${s.index + 1}: ${s.title || '(Untitled)'}`]
        if (s.texts?.length) parts.push(s.texts.map((t) => `- ${t}`).join('\n'))
        if (opts.includeSpeakerNotes !== false && s.notes?.trim()) {
          parts.push(`> Speaker Notes: ${s.notes.trim()}`)
        }
        return parts.join('\n')
      })
      .join('\n\n')
    const markdown = `${anchor}\n${body}`
    return {
      anchor,
      markdown,
      estimatedTokens: estimateTextTokens(markdown)
    }
  }

  const paragraphs = (docInfo.word?.paragraphs || []).filter((p) => p.text.trim())
  if (paragraphs.length > 0) {
    const clampedHi = Math.min(paragraphs.length, hi)
    const slice = paragraphs.slice(lo - 1, clampedHi)
    const anchor = `[doc:${safeName}#p${lo}${clampedHi > lo ? `-p${clampedHi}` : ''}]`
    const markdown = `${anchor}\n${slice.map((p) => p.text).join('\n\n')}`
    return {
      anchor,
      markdown,
      estimatedTokens: estimateTextTokens(markdown)
    }
  }

  const anchor = `[doc:${safeName}]`
  const markdown = `${anchor}\n${(docInfo.summaryText || '').slice(0, 6000)}`
  return {
    anchor,
    markdown,
    estimatedTokens: estimateTextTokens(markdown)
  }
}
