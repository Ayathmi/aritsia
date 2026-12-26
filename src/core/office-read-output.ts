import { wrapUntrustedContent } from '@shared/security'
import type { OfficeDocInfo } from '@shared/types'
import { fittingPrefix, toolByteLimit, wireBytes } from './tool-pages'

type Data = Record<string, unknown>
const region = 'Requested document region'
const structure = (value: Data, label = region) =>
  wrapUntrustedContent('office_document', label, JSON.stringify(value))
const pageKeys = ['items', 'rows', 'slides', 'shapes', 'sheets', 'names', 'features', 'paragraphs', 'runs', 'cells', 'categories']
const smallerRange = 'Read a narrower range with the same offset, or select one cell, paragraph or shape.'

// Word tables page cell paragraphs, while PPT shape and chart selectors put
// the page and cursor inside the shape. Keep chart categories and values aligned.
export function officeReadPage(result: Data, offset: number, limit = toolByteLimit) {
  const shape = result.shape as Data | undefined
  const chart = shape?.chart as Data | undefined
  const cell = result.cell as Data | undefined
  const owner = chart ?? shape ?? result
  const records = cell ?? owner
  const payload = (document: Data, next: unknown) => ({
    ok: true, offset, structure: structure(document), truncated: false, next_offset: next
  })
  const full = payload(result, owner.next_offset)
  if (wireBytes(JSON.stringify(full)) <= limit) return full
  const key = pageKeys.find(name => Array.isArray(records[name]))
  const items = key ? records[key] : undefined
  if (key && Array.isArray(items) && items.length > 1) {
    const page = fittingPrefix(items.length - 1, count => {
      const next = offset + count
      const subset: Data = { ...records, [key]: items.slice(0, count) }
      if (chart && Array.isArray(chart.series)) {
        subset.series = chart.series.map(series => ({ ...series, values: series.values.slice(0, count) }))
      }
      const updated = {
        ...(cell ? { ...result, cell: subset } : subset),
        ...('hasMore' in owner && { hasMore: true }), next_offset: next
      }
      return payload(shape ? { ...result, shape: chart ? { ...shape, chart: updated } : updated } : updated, next)
    }, limit)
    if (page) return page
  }
  return { ok: true, offset, truncated: true, structure: structure({ offset, too_large: true }), note: smallerRange }
}

export function officeInspection(document: OfficeDocInfo) {
  const { path: _path, previewPath: _preview, summaryText, ...metadata } = document
  const { name, format, category, pageCount, legacy, word, excel, powerpoint } = metadata
  const header = { ok: true, name, format, category, pageCount, legacy }
  const summary = (text: string) => wrapUntrustedContent('office_document', name, text)
  const full = { ...header, summaryText: summary(summaryText), structure: structure(metadata, name) }
  if (wireBytes(JSON.stringify(full)) <= toolByteLimit) return full
  const outline = {
    name, format, category, pageCount, legacy, paragraphCount: word?.paragraphs?.length,
    tableCount: word?.tables?.length, sheetCount: excel?.sheets?.length, slideCount: powerpoint?.slides?.length
  }
  const note = category === 'pdf' || legacy ? 'Use render_office_screenshots to inspect pages.'
    : 'Use read_office_structure with selector.offset to inspect the complete document.'
  const base = { ...header, truncated: true, note, structure: structure(outline, name) }
  return fittingPrefix(summaryText.length, end => ({
    ...base, summaryText: summary(summaryText.slice(0, end))
  }), toolByteLimit) ?? base
}

// Smaller retries must not split an already-wrapped JSON document or expose
// untrusted content outside its original boundary.
export function reduceOfficeRead(data: Data, limit: number) {
  if (typeof data.structure !== 'string' || !data.structure.startsWith('<untrusted_external_data source="office_document"')) return
  if (typeof data.offset === 'number') {
    const raw = data.structure.slice(data.structure.indexOf('\n') + 1, data.structure.lastIndexOf('\n'))
    // Other tools can return arbitrary fields. Only parse the structured read envelope.
    if (!data.structure.endsWith('\n</untrusted_external_data>') || !raw.startsWith('{')) return
    try { return officeReadPage(JSON.parse(raw), data.offset, limit) }
    catch { return }
  }
  return { ok: data.ok, format: data.format, pageCount: data.pageCount, truncated: true,
    note: data.category === 'pdf' || data.legacy ? 'Use render_office_screenshots.' : 'Use read_office_structure.' }
}
