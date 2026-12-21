import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { init as initPptxPreview } from 'pptx-preview'
import { renderAsync as renderDocxAsync } from 'docx-preview'
import { toCanvas } from 'html-to-image'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  Paperclip,
  Presentation,
  RefreshCw,
  ScrollText,
  X,
  ZoomIn,
  ZoomOut,
  FileCode2,
  Send,
  StickyNote
} from 'lucide-react'
import type {
  AttachmentItem,
  OfficeDocInfo,
  OfficeExcelCell,
  OfficeExcelMerge,
  OfficeExcelSheet,
  OfficeRenderResult
} from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import {
  buildSelectiveDocumentSlice,
  exportDocumentStructured
} from '../../utils/document-extract'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

interface DocumentStudioModalProps {
  open: boolean
  attachment: AttachmentItem | null
  workspaceId: string
  sessionId: string
  onClose: () => void
  onAttachScreenshot?: (imagePath: string) => void
}

type StudioTab = 'document' | 'text'
type ViewMode = 'paginated' | 'long'
type RenderEngineMode = 'pptx_dom' | 'docx_dom' | 'excel_univer' | 'pdf_js' | 'python_fallback'
type PptxPreviewInstance = ReturnType<typeof initPptxPreview>

function colIndexToLetter(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function getCategoryMeta(category: OfficeDocInfo['category']) {
  if (category === 'excel') {
    return {
      Icon: FileSpreadsheet,
      badgeBg: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      unitKey: 'officeUnitSheets' as const
    }
  }
  if (category === 'powerpoint') {
    return {
      Icon: Presentation,
      badgeBg: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
      unitKey: 'officeUnitSlides' as const
    }
  }
  if (category === 'pdf') {
    return {
      Icon: FileText,
      badgeBg: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      unitKey: 'officeUnitPages' as const
    }
  }
  return {
    Icon: FileText,
    badgeBg: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    unitKey: 'officeUnitPages' as const
  }
}

/**
 * Stitch an array of rendered HTML canvases vertically with clean padding and page separation,
 * safely clamping final height <= 15000px so both Electron & Android WebView export crisply.
 */
function stitchCanvasesVertically(canvases: HTMLCanvasElement[], gap = 24, pad = 24): HTMLCanvasElement {
  const valid = canvases.filter((c) => c.width > 0 && c.height > 0)
  if (valid.length === 0) {
    const empty = document.createElement('canvas')
    empty.width = 1
    empty.height = 1
    return empty
  }
  if (valid.length === 1) {
    return valid[0]
  }

  const maxW = Math.max(...valid.map((c) => c.width))
  const rawTotalH =
    pad * 2 + valid.reduce((sum, c) => sum + c.height, 0) + gap * (valid.length - 1)
  const MAX_CANVAS_HEIGHT = 15000
  const scale = rawTotalH > MAX_CANVAS_HEIGHT ? MAX_CANVAS_HEIGHT / rawTotalH : 1

  const outW = Math.max(1, Math.round((maxW + pad * 2) * scale))
  const outH = Math.max(1, Math.round(rawTotalH * scale))
  const out = document.createElement('canvas')
  out.width = outW
  out.height = outH
  const ctx = out.getContext('2d')
  if (!ctx) return valid[0]

  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 0, outW, outH)

  let y = Math.round(pad * scale)
  for (const c of valid) {
    const drawW = Math.round(c.width * scale)
    const drawH = Math.round(c.height * scale)
    const x = Math.round((outW - drawW) / 2)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(x, y, drawW, drawH)
    ctx.drawImage(c, x, y, drawW, drawH)
    y += drawH + Math.round(gap * scale)
  }
  return out
}

/**
 * Univer-inspired strictly READ-ONLY Excel spreadsheet renderer.
 * Renders real column widths, row heights, merged cell spans, fills, fonts, alignments, and borders.
 */
const OfficeSheetCard: React.FC<{
  sheet: OfficeExcelSheet
  index: number
  isActive: boolean
}> = ({ sheet, index, isActive }) => {
  const { grid, colWidths, rowHeights, mergeTopLeft, mergeCovered, numCols } = useMemo(() => {
    const styled: OfficeExcelCell[][] =
      sheet.styledRows && sheet.styledRows.length > 0
        ? sheet.styledRows
        : (sheet.rows || [['']]).map((row) => row.map((v) => ({ v })))

    const cols = Math.max(
      1,
      sheet.colWidths?.length || 0,
      ...styled.map((r) => r.length)
    )
    const widths: number[] = Array.from({ length: cols }, (_, i) => sheet.colWidths?.[i] || 112)
    const heights: number[] = Array.from(
      { length: Math.max(1, styled.length) },
      (_, i) => sheet.rowHeights?.[i] || 28
    )

    const topLeft = new Map<string, OfficeExcelMerge>()
    const covered = new Set<string>()
    for (const m of sheet.merges || []) {
      topLeft.set(`${m.r1}:${m.c1}`, m)
      for (let r = m.r1; r <= m.r2; r++) {
        for (let c = m.c1; c <= m.c2; c++) {
          if (r !== m.r1 || c !== m.c1) {
            covered.add(`${r}:${c}`)
          }
        }
      }
    }

    return {
      grid: styled.length > 0 ? styled : [[{ v: '' }]],
      colWidths: widths,
      rowHeights: heights,
      mergeTopLeft: topLeft,
      mergeCovered: covered,
      numCols: cols
    }
  }, [sheet])

  return (
    <div
      className="aritsia-sheet-card"
      data-sheet-capture-index={index}
      data-active-sheet={isActive ? 'true' : 'false'}
    >
      {/* Univer-style sheet banner */}
      <div
        className="flex items-center justify-between px-3 py-2 border-b"
        style={{ background: '#f8fafc', borderColor: '#cbd5e1', color: '#0f172a' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ background: '#10b981' }}
          />
          <span className="text-xs font-semibold truncate">{sheet.name}</span>
        </div>
        <span className="text-[11px] font-mono shrink-0" style={{ color: '#64748b' }}>
          {sheet.maxRow || grid.length} × {sheet.maxCol || numCols}
        </span>
      </div>

      <table className="aritsia-univer-table">
        <colgroup>
          <col style={{ width: '42px' }} />
          {colWidths.map((w, ci) => (
            <col key={ci} style={{ width: `${w}px` }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th style={{ width: '42px' }}>#</th>
            {colWidths.map((_, ci) => (
              <th key={ci}>{colIndexToLetter(ci)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((row, ri) => (
            <tr key={ri} style={{ height: `${rowHeights[ri] || 28}px` }}>
              <th>{ri + 1}</th>
              {Array.from({ length: numCols }, (_, ci) => {
                const key = `${ri}:${ci}`
                if (mergeCovered.has(key)) return null
                const merge = mergeTopLeft.get(key)
                const colSpan = merge ? merge.c2 - merge.c1 + 1 : 1
                const rowSpan = merge ? merge.r2 - merge.r1 + 1 : 1
                const cell: OfficeExcelCell = row[ci] || { v: '' }

                const cellStyle: React.CSSProperties = {
                  backgroundColor: cell.bg || undefined,
                  color: cell.fg || '#0f172a',
                  fontWeight: cell.bold ? 700 : 400,
                  fontStyle: cell.italic ? 'italic' : 'normal',
                  fontSize: cell.fontSize ? `${Math.max(10, Math.min(24, cell.fontSize + 1))}px` : '12.5px',
                  textAlign: cell.align || 'left',
                  verticalAlign: cell.valign || 'middle',
                  whiteSpace: cell.wrap ? 'pre-wrap' : 'nowrap',
                  wordBreak: cell.wrap ? 'break-word' : 'normal',
                  borderTop: cell.border?.t ? `1.5px solid ${cell.border.t}` : undefined,
                  borderRight: cell.border?.r ? `1.5px solid ${cell.border.r}` : undefined,
                  borderBottom: cell.border?.b ? `1.5px solid ${cell.border.b}` : undefined,
                  borderLeft: cell.border?.l ? `1.5px solid ${cell.border.l}` : undefined
                }

                return (
                  <td
                    key={ci}
                    colSpan={colSpan > 1 ? colSpan : undefined}
                    rowSpan={rowSpan > 1 ? rowSpan : undefined}
                    style={cellStyle}
                  >
                    {cell.v}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export const DocumentStudioModal: React.FC<DocumentStudioModalProps> = ({
  open,
  attachment,
  workspaceId,
  sessionId,
  onClose,
  onAttachScreenshot
}) => {
  const settings = useAppStore((s) => s.settings)
  const showToast = useAppStore((s) => s.showToast)
  const setComposerPrompt = useAppStore((s) => s.setComposerPrompt)
  const locale = settings?.locale || 'zh_CN'

  const [tab, setTab] = useState<StudioTab>('document')
  const [viewMode, setViewMode] = useState<ViewMode>('paginated')
  const [pageIdx, setPageIdx] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [zoom, setZoom] = useState(1)

  const [liveInfo, setLiveInfo] = useState<OfficeDocInfo | null>(null)
  const [engineMode, setEngineMode] = useState<RenderEngineMode>('python_fallback')
  const [rendering, setRendering] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [pythonRender, setPythonRender] = useState<OfficeRenderResult | null>(null)
  const [pdfPageDataUrls, setPdfPageDataUrls] = useState<string[]>([])
  const [pdfPagesText, setPdfPagesText] = useState<string[]>([])

  // F08: Selective Range Injection controls
  const [sliceFrom, setSliceFrom] = useState(1)
  const [sliceTo, setSliceTo] = useState(5)
  const [excelRange, setExcelRange] = useState('A1:H25')
  const [includePptNotes, setIncludePptNotes] = useState(true)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const scrollAreaRef = useRef<HTMLDivElement | null>(null)
  const pptxHostRef = useRef<HTMLDivElement | null>(null)
  const docxHostRef = useRef<HTMLDivElement | null>(null)
  const pptxInstanceRef = useRef<PptxPreviewInstance | null>(null)

  const docInfo = liveInfo || attachment?.officeInfo || null
  const docPath = docInfo?.path || attachment?.sourcePath || attachment?.path || ''
  const docFormat = (docInfo?.format || '').toLowerCase()
  const docCategory = docInfo?.category || 'word'

  // Determine ideal rendering engine for this document
  const targetEngine = useMemo<RenderEngineMode>(() => {
    if (!docInfo) return 'python_fallback'
    if (docFormat === 'pdf' || docCategory === 'pdf') return 'pdf_js'
    if (docFormat === 'pptx') return 'pptx_dom'
    if (docFormat === 'docx') return 'docx_dom'
    if (docCategory === 'excel') return 'excel_univer'
    return 'python_fallback'
  }, [docInfo, docFormat, docCategory])

  // Load Python fallback screenshots when needed (legacy .doc/.ppt or DOM fallback)
  const loadPythonFallback = useCallback(async () => {
    if (!docPath) return
    setEngineMode('python_fallback')
    setRendering(true)
    setRenderError(null)
    try {
      const res = await window.aritsia.art.renderOfficeScreenshots({
        workspaceId,
        sessionId,
        filePath: docPath,
        maxPages: 30,
        includeLongScreenshot: true
      })
      setPythonRender(res)
      setTotalPages(Math.max(1, res.pages.length))
      setPageIdx(0)
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : String(err))
    } finally {
      setRendering(false)
    }
  }, [docPath, sessionId, workspaceId])

  // Reset state whenever modal opens for a document
  useEffect(() => {
    if (!open || !attachment?.officeInfo) {
      if (pptxInstanceRef.current) {
        try {
          pptxInstanceRef.current.destroy()
        } catch {
          // ignore
        }
        pptxInstanceRef.current = null
      }
      return
    }

    setLiveInfo(attachment.officeInfo)
    setTab('document')
    setViewMode('paginated')
    setPageIdx(0)
    setZoom(1)
    setPythonRender(null)
    setPdfPageDataUrls([])
    setPdfPagesText([])
    setSliceFrom(1)
    setSliceTo(Math.min(10, Math.max(1, attachment.officeInfo.pageCount || 5)))
    setRenderError(null)
  }, [open, attachment?.id])

  // Compute responsive auto-fit zoom for narrow mobile viewports
  const computeAutoFitZoom = useCallback((contentWidth: number) => {
    const avail = (scrollAreaRef.current?.clientWidth || window.innerWidth) - 36
    if (avail > 180 && contentWidth > avail) {
      return Math.max(0.35, Math.min(1, Number((avail / contentWidth).toFixed(2))))
    }
    return 1
  }, [])

  // Mount / render the selected high-fidelity engine
  useEffect(() => {
    if (!open || !docInfo || !docPath || tab !== 'document') return
    let cancelled = false

    const cleanupPptx = () => {
      if (pptxInstanceRef.current) {
        try {
          pptxInstanceRef.current.destroy()
        } catch {
          // ignore
        }
        pptxInstanceRef.current = null
      }
      if (pptxHostRef.current) {
        pptxHostRef.current.innerHTML = ''
      }
    }

    const run = async () => {
      cleanupPptx()
      if (docxHostRef.current) {
        docxHostRef.current.innerHTML = ''
      }

      if (targetEngine === 'pdf_js') {
        setEngineMode('pdf_js')
        setRendering(true)
        setRenderError(null)
        try {
          const url = window.aritsia.toFileUrl(docPath)
          const resp = await fetch(url)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const buf = await resp.arrayBuffer()
          if (cancelled) return

          const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) })
          const pdfDoc = await loadingTask.promise
          if (cancelled) return

          const count = Math.min(pdfDoc.numPages, 40)
          const urls: string[] = []
          const texts: string[] = []
          let firstW = 794

          for (let p = 1; p <= count; p++) {
            if (cancelled) return
            const page = await pdfDoc.getPage(p)
            const viewport = page.getViewport({ scale: 1.5 })
            if (p === 1) firstW = Math.round(viewport.width / 1.5)
            const canvas = document.createElement('canvas')
            canvas.width = Math.round(viewport.width)
            canvas.height = Math.round(viewport.height)
            const ctx = canvas.getContext('2d')!
            await page.render({ canvasContext: ctx, canvas, viewport }).promise
            urls.push(canvas.toDataURL('image/png'))

            try {
              const tc = await page.getTextContent()
              const pageStr = tc.items
                .map((it) => ('str' in it ? String(it.str) : ''))
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim()
              texts.push(pageStr)
            } catch {
              texts.push('')
            }
          }

          if (cancelled) return
          setPdfPageDataUrls(urls)
          setPdfPagesText(texts)
          setTotalPages(Math.max(1, urls.length))
          setPageIdx(0)
          setSliceFrom(1)
          setSliceTo(Math.min(5, Math.max(1, urls.length)))
          setLiveInfo((prev) =>
            prev
              ? {
                  ...prev,
                  pageCount: pdfDoc.numPages,
                  summaryText: texts
                    .map((tx, i) => `--- Page ${i + 1} ---\n${tx || '(Scanned / image-only page)'}`)
                    .join('\n\n')
                }
              : prev
          )
          setZoom(computeAutoFitZoom(firstW))
          setRendering(false)
        } catch (err) {
          setRenderError(err instanceof Error ? err.message : String(err))
          setRendering(false)
        }
        return
      }

      if (targetEngine === 'pptx_dom') {
        setEngineMode('pptx_dom')
        setRendering(true)
        setRenderError(null)
        try {
          const url = window.aritsia.toFileUrl(docPath)
          const resp = await fetch(url)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const buf = await resp.arrayBuffer()
          if (cancelled || !pptxHostRef.current) return

          const slideW = 960
          const previewer = initPptxPreview(pptxHostRef.current, {
            width: slideW,
            mode: 'list'
          })
          pptxInstanceRef.current = previewer
          await previewer.preview(buf)
          if (cancelled || !pptxHostRef.current) return

          const slides = pptxHostRef.current.querySelectorAll<HTMLElement>(
            '.pptx-preview-slide-wrapper'
          )
          slides.forEach((el, idx) => {
            el.dataset.activeSlide = idx === 0 ? 'true' : 'false'
          })
          const count = Math.max(1, slides.length || previewer.slideCount || docInfo.pageCount || 1)
          setTotalPages(count)
          setPageIdx(0)
          setZoom(computeAutoFitZoom(slideW))
          setRendering(false)
        } catch (err) {
          console.warn('[Aritsia Office] pptx-preview fallback to Python renderer:', err)
          if (!cancelled) {
            await loadPythonFallback()
          }
        }
        return
      }

      if (targetEngine === 'docx_dom') {
        setEngineMode('docx_dom')
        setRendering(true)
        setRenderError(null)
        try {
          const url = window.aritsia.toFileUrl(docPath)
          const resp = await fetch(url)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const buf = await resp.arrayBuffer()
          if (cancelled || !docxHostRef.current) return

          await renderDocxAsync(buf, docxHostRef.current, undefined, {
            className: 'aritsia-docx',
            inWrapper: true,
            ignoreWidth: false,
            ignoreHeight: false,
            breakPages: true,
            experimental: true,
            useBase64URL: true,
            renderHeaders: true,
            renderFooters: true
          })
          if (cancelled || !docxHostRef.current) return

          const sections = docxHostRef.current.querySelectorAll<HTMLElement>('section.aritsia-docx')
          sections.forEach((el, idx) => {
            el.dataset.activePage = idx === 0 ? 'true' : 'false'
          })
          const count = Math.max(1, sections.length || docInfo.pageCount || 1)
          const firstW = sections[0]?.offsetWidth || 794
          setTotalPages(count)
          setPageIdx(0)
          setZoom(computeAutoFitZoom(firstW))
          setRendering(false)
        } catch (err) {
          console.warn('[Aritsia Office] docx-preview fallback to Python renderer:', err)
          if (!cancelled) {
            await loadPythonFallback()
          }
        }
        return
      }

      if (targetEngine === 'excel_univer') {
        setEngineMode('excel_univer')
        setRenderError(null)
        const sheets = docInfo.excel?.sheets || []
        const needsRichRefresh =
          sheets.length === 0 || (sheets[0] && !sheets[0].styledRows)
        if (needsRichRefresh) {
          setRendering(true)
          try {
            const refreshed = await window.aritsia.art.inspectFile(docPath)
            if (!cancelled && refreshed.officeInfo) {
              setLiveInfo(refreshed.officeInfo)
              setTotalPages(Math.max(1, refreshed.officeInfo.excel?.sheets?.length || 1))
            }
          } catch {
            // Keep existing sheets if refresh fails
            if (!cancelled) {
              setTotalPages(Math.max(1, sheets.length))
            }
          } finally {
            if (!cancelled) setRendering(false)
          }
        } else {
          setTotalPages(Math.max(1, sheets.length))
          setRendering(false)
        }
        return
      }

      // Legacy .doc / .ppt -> Python high-DPI layout renderer
      await loadPythonFallback()
    }

    void run()
    return () => {
      cancelled = true
      cleanupPptx()
    }
  }, [open, docPath, targetEngine, tab, computeAutoFitZoom, loadPythonFallback])

  // Sync active slide/page attributes on pptx-preview & docx-preview DOM nodes
  useEffect(() => {
    if (engineMode === 'pptx_dom' && pptxHostRef.current) {
      const slides = pptxHostRef.current.querySelectorAll<HTMLElement>(
        '.pptx-preview-slide-wrapper'
      )
      slides.forEach((el, idx) => {
        el.dataset.activeSlide = idx === pageIdx ? 'true' : 'false'
      })
    } else if (engineMode === 'docx_dom' && docxHostRef.current) {
      const pages = docxHostRef.current.querySelectorAll<HTMLElement>('section.aritsia-docx')
      pages.forEach((el, idx) => {
        el.dataset.activePage = idx === pageIdx ? 'true' : 'false'
      })
    }
  }, [engineMode, pageIdx, totalPages, rendering])

  // Capture high-DPI PNG dataUrl from live DOM (or fallback to Python renderer)
  const captureLiveDomPng = useCallback(
    async (kind: 'page' | 'long'): Promise<string | null> => {
      if (!stageRef.current) return null
      const stage = stageRef.current

      let targets: HTMLElement[] = []
      if (engineMode === 'pptx_dom' && pptxHostRef.current) {
        targets = Array.from(
          pptxHostRef.current.querySelectorAll<HTMLElement>('.pptx-preview-slide-wrapper')
        )
      } else if (engineMode === 'docx_dom' && docxHostRef.current) {
        targets = Array.from(
          docxHostRef.current.querySelectorAll<HTMLElement>('section.aritsia-docx')
        )
      } else if (engineMode === 'excel_univer') {
        targets = Array.from(stage.querySelectorAll<HTMLElement>('.aritsia-sheet-card'))
      }

      if (targets.length === 0) return null

      const selected =
        kind === 'page'
          ? [targets[Math.min(pageIdx, targets.length - 1)]]
          : targets.slice(0, 30)

      const prevAttr = stage.getAttribute('data-capturing-all')
      if (kind === 'long') {
        stage.setAttribute('data-capturing-all', 'true')
        // Allow browser 1 animation frame to lay out newly revealed slides/pages
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      }

      try {
        const pixelRatio = kind === 'page' ? 2 : selected.length > 8 ? 1.35 : 1.75
        const canvases: HTMLCanvasElement[] = []
        for (const el of selected) {
          const canvas = await toCanvas(el, {
            pixelRatio,
            backgroundColor: '#ffffff',
            cacheBust: true
          })
          canvases.push(canvas)
        }
        const finalCanvas =
          canvases.length === 1 ? canvases[0] : stitchCanvasesVertically(canvases)
        return finalCanvas.toDataURL('image/png')
      } finally {
        if (prevAttr === null) {
          stage.removeAttribute('data-capturing-all')
        } else {
          stage.setAttribute('data-capturing-all', prevAttr)
        }
      }
    },
    [engineMode, pageIdx]
  )

  const handleExportOrAttach = useCallback(
    async (action: 'export' | 'attach', kind: 'page' | 'long') => {
      if (!docInfo || !docPath || capturing) return
      const stem = (docInfo.name || 'document').replace(/\.[^.]+$/, '')
      const suggestedName =
        kind === 'long' ? `${stem}_long.png` : `${stem}_p${pageIdx + 1}.png`

      setCapturing(true)
      try {
        // Path A0: PDF.js rendered page data URLs
        if (engineMode === 'pdf_js' && pdfPageDataUrls.length > 0) {
          let finalDataUrl = pdfPageDataUrls[Math.min(pageIdx, pdfPageDataUrls.length - 1)]
          if (kind === 'long' && pdfPageDataUrls.length > 1) {
            const loadedCanvases: HTMLCanvasElement[] = []
            for (const u of pdfPageDataUrls.slice(0, 25)) {
              const imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
                const im = new Image()
                im.onload = () => resolve(im)
                im.onerror = reject
                im.src = u
              })
              const c = document.createElement('canvas')
              c.width = imgEl.naturalWidth
              c.height = imgEl.naturalHeight
              c.getContext('2d')!.drawImage(imgEl, 0, 0)
              loadedCanvases.push(c)
            }
            finalDataUrl = stitchCanvasesVertically(loadedCanvases).toDataURL('image/png')
          }
          if (action === 'export') {
            const res = await window.aritsia.art.exportDataUrlPng({
              workspaceId,
              dataUrl: finalDataUrl,
              suggestedName
            })
            if (!res.canceled && res.outputPath) {
              showToast(t(locale, 'imageSavedToast', { path: res.outputPath }))
            }
          } else if (onAttachScreenshot) {
            const staged = await window.aritsia.art.stageDataUrlPng({
              sessionId,
              dataUrl: finalDataUrl,
              suggestedName
            })
            onAttachScreenshot(staged.path)
          }
          return
        }

        // Path A: Python fallback already rendered image files on disk
        if (engineMode === 'python_fallback' && pythonRender) {
          const imgPath =
            kind === 'long'
              ? pythonRender.longScreenshotPath || pythonRender.pages[0]?.path
              : pythonRender.pages[pageIdx]?.path || pythonRender.pages[0]?.path
          if (!imgPath) throw new Error('No rendered screenshot available')
          if (action === 'export') {
            const res = await window.aritsia.art.exportPng({
              workspaceId,
              imagePath: imgPath,
              suggestedName
            })
            if (!res.canceled && res.outputPath) {
              showToast(t(locale, 'imageSavedToast', { path: res.outputPath }))
            }
          } else if (onAttachScreenshot) {
            onAttachScreenshot(imgPath)
          }
          return
        }

        // Path B: Capture directly from live high-fidelity DOM viewer
        let dataUrl: string | null = null
        try {
          dataUrl = await captureLiveDomPng(kind)
        } catch (domErr) {
          console.warn('[Aritsia Office] DOM capture fallback to Python:', domErr)
          dataUrl = null
        }

        if (dataUrl) {
          if (action === 'export') {
            const res = await window.aritsia.art.exportDataUrlPng({
              workspaceId,
              dataUrl,
              suggestedName
            })
            if (!res.canceled && res.outputPath) {
              showToast(t(locale, 'imageSavedToast', { path: res.outputPath }))
            }
          } else if (onAttachScreenshot) {
            const staged = await window.aritsia.art.stageDataUrlPng({
              sessionId,
              dataUrl,
              suggestedName
            })
            onAttachScreenshot(staged.path)
          }
          return
        }

        // Path C: Safety fallback to Python scene-graph renderer
        const fallback = await window.aritsia.art.renderOfficeScreenshots({
          workspaceId,
          sessionId,
          filePath: docPath,
          maxPages: 30,
          includeLongScreenshot: true
        })
        const fbPath =
          kind === 'long'
            ? fallback.longScreenshotPath || fallback.pages[0]?.path
            : fallback.pages[pageIdx]?.path || fallback.pages[0]?.path
        if (!fbPath) throw new Error('Failed to capture document screenshot')

        if (action === 'export') {
          const res = await window.aritsia.art.exportPng({
            workspaceId,
            imagePath: fbPath,
            suggestedName
          })
          if (!res.canceled && res.outputPath) {
            showToast(t(locale, 'imageSavedToast', { path: res.outputPath }))
          }
        } else if (onAttachScreenshot) {
          onAttachScreenshot(fbPath)
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      } finally {
        setCapturing(false)
      }
    },
    [
      capturing,
      captureLiveDomPng,
      docInfo,
      docPath,
      engineMode,
      locale,
      onAttachScreenshot,
      pageIdx,
      pdfPageDataUrls,
      pythonRender,
      sessionId,
      showToast,
      workspaceId
    ]
  )

  const handleCopyText = async () => {
    const txt = docInfo?.summaryText || ''
    if (!txt) return
    try {
      await navigator.clipboard.writeText(txt)
      showToast(t(locale, 'officeCopiedToast'))
    } catch {
      // ignore
    }
  }

  const handleCopyStructured = async (fmt: 'markdown' | 'csv' | 'json') => {
    if (!docInfo) return
    const text = exportDocumentStructured(docInfo, fmt, pdfPagesText.length > 0 ? pdfPagesText : undefined)
    try {
      await navigator.clipboard.writeText(text)
      showToast(
        locale === 'zh_CN'
          ? `已复制 ${fmt.toUpperCase()} 结构化内容 (${text.length} 字符)`
          : `Copied ${fmt.toUpperCase()} (${text.length} chars)`
      )
    } catch {
      // ignore
    }
  }

  const slicePreview = useMemo(() => {
    if (!docInfo) return null
    return buildSelectiveDocumentSlice(docInfo, {
      fromIndex: sliceFrom,
      toIndex: sliceTo,
      sheetIndex: pageIdx,
      cellRange: excelRange,
      includeSpeakerNotes: includePptNotes,
      pdfPagesText: pdfPagesText.length > 0 ? pdfPagesText : undefined
    })
  }, [docInfo, sliceFrom, sliceTo, pageIdx, excelRange, includePptNotes, pdfPagesText])

  const handleInjectSelectionToComposer = () => {
    if (!slicePreview) return
    const cur = useAppStore.getState().composerPrompt || ''
    const next = cur.trim()
      ? `${cur.trim()}\n\n${slicePreview.markdown}`
      : slicePreview.markdown
    setComposerPrompt(next)
    showToast(
      locale === 'zh_CN'
        ? `已注入选区片段 ${slicePreview.anchor} (约 ${slicePreview.estimatedTokens} tokens)`
        : `Injected ${slicePreview.anchor} (~${slicePreview.estimatedTokens} tokens)`
    )
    onClose()
  }

  if (!open || !attachment || !docInfo) return null

  const { Icon: CatIcon, badgeBg, unitKey } = getCategoryMeta(docCategory)
  const excelSheets = docInfo.excel?.sheets || []
  const effectivePages = Math.max(1, totalPages)
  const safePageIdx = Math.min(pageIdx, effectivePages - 1)
  const unitLabel = t(locale, unitKey, { count: effectivePages })
  const activeSlideNotes =
    docCategory === 'powerpoint' ? docInfo.powerpoint?.slides?.[safePageIdx]?.notes?.trim() || '' : ''

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-2 sm:p-4">
      <div className="relative flex flex-col w-full max-w-6xl h-[92dvh] max-h-[880px] rounded-2xl ag-dialog-surface border border-white/10 shadow-2xl overflow-hidden">
        {/* Strict 3-Zone Header (Left: Badge, Center: Filename, Right: Close) */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:gap-3 px-3 sm:px-5 py-3 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border ${badgeBg}`}
            >
              <CatIcon className="w-3.5 h-3.5 shrink-0" />
              <span className="uppercase">{docInfo.format}</span>
            </span>
            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] bg-white/[0.06] text-white/65 border border-white/[0.08]">
              <Eye className="w-3 h-3" />
              <span>{t(locale, 'officeReadOnlyBadge')}</span>
            </span>
          </div>

          <div className="min-w-0 flex flex-col">
            <span className="text-sm font-medium text-white truncate">{docInfo.name}</span>
            <span className="text-[11px] text-white/45 truncate">
              {t(locale, 'officeStudioTitle')} · {unitLabel}
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-white/60 hover:text-white hover:bg-white/[0.08] transition shrink-0"
            title={t(locale, 'close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 2-Tab Bar (Strictly Read-Only: Document View + Extracted Text) */}
        <div className="flex items-center justify-between gap-2 px-3 sm:px-5 py-2 border-b border-white/[0.06] shrink-0 overflow-x-auto">
          <div className="flex items-center gap-1.5 shrink-0">
            {[
              { id: 'document' as StudioTab, label: t(locale, 'officeTabDocument'), Icon: Eye },
              { id: 'text' as StudioTab, label: t(locale, 'officeTabText'), Icon: ScrollText }
            ].map(({ id, label, Icon }) => {
              const active = tab === id
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition ${
                    active
                      ? 'bg-white/[0.12] text-white'
                      : 'text-white/55 hover:text-white/90 hover:bg-white/[0.05]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              )
            })}
          </div>

          {/* Right: Zoom & View Mode controls */}
          {tab === 'document' && (
            <div className="flex items-center gap-1.5 shrink-0">
              <div className="flex items-center rounded-lg bg-white/[0.05] p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('paginated')}
                  className={`px-2.5 py-1 rounded-md text-xs whitespace-nowrap transition ${
                    viewMode === 'paginated'
                      ? 'bg-white/[0.14] text-white font-medium'
                      : 'text-white/55 hover:text-white'
                  }`}
                >
                  {t(locale, 'officeViewPaginated')}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('long')}
                  className={`px-2.5 py-1 rounded-md text-xs whitespace-nowrap transition ${
                    viewMode === 'long'
                      ? 'bg-white/[0.14] text-white font-medium'
                      : 'text-white/55 hover:text-white'
                  }`}
                >
                  {t(locale, 'officeViewLong')}
                </button>
              </div>

              <div className="hidden sm:flex items-center gap-1 rounded-lg bg-white/[0.05] px-1.5 py-0.5">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.15).toFixed(2))))}
                  className="p-1 text-white/60 hover:text-white transition"
                  title="-15%"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="px-1.5 text-[11px] font-mono text-white/75 hover:text-white transition"
                  title="100%"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
                  className="p-1 text-white/60 hover:text-white transition"
                  title="+15%"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Body Content */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {tab === 'document' && (
            <div className="flex-1 min-h-0 flex flex-col">
              {/* Action Toolbar: Pagination + High-Fidelity Export & Attach to AI */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-2 border-b border-white/[0.05] bg-white/[0.02] shrink-0">
                <div className="flex items-center gap-2">
                  {viewMode === 'paginated' && effectivePages > 1 ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={safePageIdx <= 0}
                        onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-30 text-white/80 transition"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <span className="px-2 text-xs font-mono text-white/75">
                        {safePageIdx + 1} / {effectivePages}
                      </span>
                      <button
                        type="button"
                        disabled={safePageIdx >= effectivePages - 1}
                        onClick={() => setPageIdx((i) => Math.min(effectivePages - 1, i + 1))}
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-30 text-white/80 transition"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs text-white/50 flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5" />
                      <span>{unitLabel}</span>
                    </span>
                  )}

                  {engineMode === 'python_fallback' && !rendering && (
                    <span className="hidden md:inline text-[11px] text-white/45">
                      · {t(locale, 'officeFallbackRenderNotice')}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={rendering || capturing}
                    onClick={() => void handleExportOrAttach('export', 'page')}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs text-white/85 whitespace-nowrap transition"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>{t(locale, 'officeExportPageBtn')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={rendering || capturing}
                    onClick={() => void handleExportOrAttach('export', 'long')}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs text-white/85 whitespace-nowrap transition"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>{t(locale, 'officeExportLongBtn')}</span>
                  </button>
                  {onAttachScreenshot && (
                    <>
                      <button
                        type="button"
                        disabled={rendering || capturing}
                        onClick={() => void handleExportOrAttach('attach', 'page')}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 border border-blue-400/30 disabled:opacity-40 text-xs text-blue-200 whitespace-nowrap transition"
                      >
                        <Paperclip className="w-3.5 h-3.5 shrink-0" />
                        <span>{t(locale, 'officeAttachPageBtn')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={rendering || capturing}
                        onClick={() => void handleExportOrAttach('attach', 'long')}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 border border-blue-400/30 disabled:opacity-40 text-xs text-blue-200 whitespace-nowrap transition"
                      >
                        <Paperclip className="w-3.5 h-3.5 shrink-0" />
                        <span>{t(locale, 'officeAttachLongBtn')}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Main Document Viewport */}
              <div
                ref={scrollAreaRef}
                className="relative flex-1 min-h-0 overflow-auto p-3 sm:p-5 ag-preview-surface"
              >
                {/* Loading / Capturing Overlay */}
                {(rendering || capturing) && (
                  <div className="sticky top-0 left-0 right-0 z-20 flex items-center justify-center py-6">
                    <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl ag-progress-surface border border-white/10 shadow-xl text-xs text-white/85">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
                      <span>
                        {capturing
                          ? t(locale, 'officeCapturingHint')
                          : t(locale, 'officeRenderingHint')}
                      </span>
                    </div>
                  </div>
                )}

                {renderError && !rendering && (
                  <div className="h-full flex flex-col items-center justify-center gap-3 text-red-400 py-12">
                    <p className="text-xs text-center max-w-md">{renderError}</p>
                    <button
                      type="button"
                      onClick={() => void loadPythonFallback()}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] text-xs text-white"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Retry</span>
                    </button>
                  </div>
                )}

                {/* Live High-Fidelity Stage */}
                <div
                  ref={stageRef}
                  className={`aritsia-office-stage flex flex-col items-center ${
                    viewMode === 'paginated' ? 'is-single-page' : ''
                  }`}
                  style={{
                    transform: zoom !== 1 ? `scale(${zoom})` : undefined,
                    transformOrigin: 'top center',
                    minHeight: '100%'
                  }}
                >
                  {/* 1. Modern PPTX Host (pptx-preview OOXML Master/Layout/Theme/SVG engine) */}
                  <div
                    ref={pptxHostRef}
                    className={engineMode === 'pptx_dom' ? 'w-full flex justify-center' : 'hidden'}
                  />

                  {/* 2. Modern DOCX Host (docx-preview paginated Word DOM engine) */}
                  <div
                    ref={docxHostRef}
                    className={engineMode === 'docx_dom' ? 'w-full flex justify-center' : 'hidden'}
                  />

                  {/* 3. Univer-Style Read-Only Spreadsheet Viewer (.xlsx & .xls) */}
                  {engineMode === 'excel_univer' && (
                    <div className="flex flex-col items-center gap-5 w-full max-w-full">
                      {excelSheets.map((sh, idx) => (
                        <OfficeSheetCard
                          key={`${sh.name}_${idx}`}
                          sheet={sh}
                          index={idx}
                          isActive={idx === safePageIdx}
                        />
                      ))}
                    </div>
                  )}

                  {/* 3b. Native PDF.js Page Renderer */}
                  {engineMode === 'pdf_js' && pdfPageDataUrls.length > 0 && !rendering && (
                    <div className="flex flex-col items-center gap-5 w-full">
                      {pdfPageDataUrls.map((dataUrl, idx) => {
                        if (viewMode === 'paginated' && idx !== safePageIdx) return null
                        const pageTxt = pdfPagesText[idx] || ''
                        return (
                          <div key={idx} className="flex flex-col items-center gap-2 max-w-full">
                            <img
                              src={dataUrl}
                              alt={`PDF Page ${idx + 1}`}
                              className="max-w-full rounded-lg shadow-2xl border border-white/10 bg-white"
                            />
                            <div className="text-[11px] text-white/45 flex items-center gap-2">
                              <span>
                                Page {idx + 1} / {pdfPageDataUrls.length}
                              </span>
                              {pageTxt.length < 15 && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                                  {locale === 'zh_CN'
                                    ? '疑似扫描件：建议直接附加页面截图给视觉模型'
                                    : 'Scanned page: attach screenshot to a vision model'}
                                </span>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* 4. Legacy .doc / .ppt or Fallback Python Scene-Graph PNG Viewer */}
                  {engineMode === 'python_fallback' && pythonRender && !rendering && (
                    <div className="flex flex-col items-center gap-5 w-full">
                      {viewMode === 'long' && pythonRender.longScreenshotPath ? (
                        <img
                          src={window.aritsia.toFileUrl(pythonRender.longScreenshotPath)}
                          alt={docInfo.name}
                          className="max-w-full rounded-lg shadow-2xl border border-white/10 bg-white"
                        />
                      ) : (
                        pythonRender.pages.map((pg, idx) => {
                          if (viewMode === 'paginated' && idx !== safePageIdx) return null
                          return (
                            <div key={pg.index} className="flex flex-col items-center gap-2 max-w-full">
                              <img
                                src={window.aritsia.toFileUrl(pg.path)}
                                alt={pg.label}
                                className="max-w-full rounded-lg shadow-2xl border border-white/10 bg-white"
                              />
                              <span className="text-[11px] text-white/45">
                                {pg.label} ({pg.width}×{pg.height})
                              </span>
                            </div>
                          )
                        })
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* F08: PowerPoint Speaker Notes Bar when viewing a slide with notes */}
              {activeSlideNotes && (
                <div className="px-4 py-2 border-t border-white/[0.08] bg-amber-500/[0.06] dark:bg-ag-hover text-xs text-amber-200/90 flex items-start gap-2 shrink-0 max-h-[92px] overflow-y-auto">
                  <StickyNote className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-medium mr-1.5">
                      {locale === 'zh_CN' ? `第 ${safePageIdx + 1} 页演讲者备注：` : `Slide ${safePageIdx + 1} Notes:`}
                    </span>
                    <span className="whitespace-pre-wrap">{activeSlideNotes}</span>
                  </div>
                </div>
              )}

              {/* Bottom Univer-Style Sheet / Slide Navigation Bar */}
              {engineMode === 'excel_univer' && excelSheets.length > 1 && viewMode === 'paginated' && (
                <div className="flex items-center gap-1.5 px-3 sm:px-5 py-2 border-t border-white/[0.08] ag-dialog-surface overflow-x-auto shrink-0">
                  {excelSheets.map((sh, idx) => (
                    <button
                      key={`${sh.name}_${idx}`}
                      type="button"
                      onClick={() => setPageIdx(idx)}
                      className={`px-3 py-1 rounded-md text-xs whitespace-nowrap transition ${
                        idx === safePageIdx
                          ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 dark:bg-ag-active dark:text-ag-accent dark:border-ag-borderStrong font-medium'
                          : 'bg-white/[0.04] text-white/60 hover:text-white hover:bg-white/[0.08]'
                      }`}
                    >
                      {sh.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Extracted Text, Structured Export & Selective Range Injection (F08) */}
          {tab === 'text' && (
            <div className="flex-1 min-h-0 flex flex-col">
              {/* Selective Range Injection Bar with Citation Anchor & Token Estimate */}
              <div className="px-4 py-2.5 border-b border-white/[0.08] bg-white/[0.025] flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-white/80">
                  <span className="font-medium text-ag-accent">
                    {locale === 'zh_CN' ? '精准范围注入' : 'Selective Range Inject'}
                  </span>
                  {docCategory === 'excel' ? (
                    <input
                      type="text"
                      value={excelRange}
                      onChange={(e) => setExcelRange(e.target.value)}
                      placeholder="A1:H25"
                      className="w-28 px-2 py-1 rounded bg-ag-bg border border-white/15 text-xs text-white font-mono"
                    />
                  ) : (
                    <div className="flex items-center gap-1">
                      <span className="text-white/50">
                        {docCategory === 'powerpoint'
                          ? locale === 'zh_CN'
                            ? '幻灯片'
                            : 'Slides'
                          : docCategory === 'pdf'
                            ? locale === 'zh_CN'
                              ? '页码'
                              : 'Pages'
                            : locale === 'zh_CN'
                              ? '段落'
                              : 'Paragraphs'}
                      </span>
                      <input
                        type="number"
                        min={1}
                        value={sliceFrom}
                        onChange={(e) => setSliceFrom(Math.max(1, Number(e.target.value) || 1))}
                        className="w-14 px-1.5 py-1 rounded bg-ag-bg border border-white/15 text-xs text-white text-center"
                      />
                      <span>–</span>
                      <input
                        type="number"
                        min={1}
                        value={sliceTo}
                        onChange={(e) => setSliceTo(Math.max(1, Number(e.target.value) || 1))}
                        className="w-14 px-1.5 py-1 rounded bg-ag-bg border border-white/15 text-xs text-white text-center"
                      />
                    </div>
                  )}
                  {docCategory === 'powerpoint' && (
                    <label className="flex items-center gap-1 text-[11.5px] text-white/70 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includePptNotes}
                        onChange={(e) => setIncludePptNotes(e.target.checked)}
                        className="accent-white"
                      />
                      <span>{locale === 'zh_CN' ? '含演讲者备注' : 'Notes'}</span>
                    </label>
                  )}
                  {slicePreview && (
                    <span className="px-2 py-0.5 rounded bg-white/[0.06] text-[11px] font-mono text-white/70">
                      {slicePreview.anchor} · ~{slicePreview.estimatedTokens} tok
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleInjectSelectionToComposer}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-xs hover:bg-white/90 transition"
                >
                  <Send className="w-3 h-3" />
                  <span>{locale === 'zh_CN' ? '注入选中范围到输入框' : 'Inject Range'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-white/[0.06] shrink-0">
                <span className="text-xs text-white/55">
                  {docInfo.summaryText.length} chars · {unitLabel}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyStructured('markdown')}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-white/85 transition"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>Markdown</span>
                  </button>
                  {docCategory === 'excel' && (
                    <button
                      type="button"
                      onClick={() => void handleCopyStructured('csv')}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-white/85 transition"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>CSV</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyStructured('json')}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-white/85 transition"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyText}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs text-white transition"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{t(locale, 'officeCopyTextBtn')}</span>
                  </button>
                </div>
              </div>
              <pre className="flex-1 min-h-0 overflow-auto p-4 text-xs text-ag-text font-mono whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed select-text">
                {docInfo.summaryText || '(empty document)'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
