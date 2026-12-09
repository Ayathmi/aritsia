import React, { useCallback, useEffect, useState } from 'react'
import {
  X,
  FileText,
  FileSpreadsheet,
  Presentation,
  Camera,
  Edit3,
  AlignLeft,
  Download,
  RefreshCw,
  Plus,
  Trash2,
  Save,
  Copy,
  Paperclip,
  Loader2,
  ZoomIn,
  ArrowUp,
  ArrowDown
} from 'lucide-react'
import type {
  AttachmentItem,
  OfficeDocInfo,
  OfficeEditPayload,
  OfficeRenderResult
} from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface DocumentStudioModalProps {
  open: boolean
  attachment: AttachmentItem | null
  workspaceId: string
  sessionId: string
  onClose: () => void
  onDocumentSaved?: (attachmentId: string, newInfo: OfficeDocInfo, outputPath: string) => void
  onAttachScreenshot?: (imagePath: string) => Promise<void> | void
}

type StudioTab = 'screenshots' | 'edit' | 'text'

function colLetter(idx: number): string {
  let res = ''
  let n = idx + 1
  while (n > 0) {
    const rem = (n - 1) % 26
    n = Math.floor((n - 1) / 26)
    res = String.fromCharCode(65 + rem) + res
  }
  return res
}

function getCategoryBadgeStyle(category?: string): { bg: string; text: string; Icon: React.FC<{ className?: string }> } {
  if (category === 'excel') {
    return { bg: 'bg-emerald-500/15 border-emerald-400/30', text: 'text-emerald-400', Icon: FileSpreadsheet }
  }
  if (category === 'powerpoint') {
    return { bg: 'bg-orange-500/15 border-orange-400/30', text: 'text-orange-400', Icon: Presentation }
  }
  return { bg: 'bg-sky-500/15 border-sky-400/30', text: 'text-sky-400', Icon: FileText }
}

export const DocumentStudioModal: React.FC<DocumentStudioModalProps> = ({
  open,
  attachment,
  workspaceId,
  sessionId,
  onClose,
  onDocumentSaved,
  onAttachScreenshot
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const showToast = useAppStore((s) => s.showToast)

  const [tab, setTab] = useState<StudioTab>('screenshots')
  const [docInfo, setDocInfo] = useState<OfficeDocInfo | null>(null)
  const [renderResult, setRenderResult] = useState<OfficeRenderResult | null>(null)
  const [rendering, setRendering] = useState(false)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'paginated' | 'long'>('paginated')
  const [activePageIdx, setActivePageIdx] = useState(0)
  const [zoomImage, setZoomImage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Editable local state hydrated from docInfo
  const [wordParagraphs, setWordParagraphs] = useState<Array<{ style: string; text: string }>>([])
  const [wordTables, setWordTables] = useState<Array<{ rows: string[][] }>>([])
  const [excelSheets, setExcelSheets] = useState<Array<{ name: string; rows: string[][] }>>([])
  const [activeSheetIdx, setActiveSheetIdx] = useState(0)
  const [pptSlides, setPptSlides] = useState<Array<{ title: string; texts: string[]; notes: string }>>([])
  const [activeSlideIdx, setActiveSlideIdx] = useState(0)

  const hydrateEditableState = useCallback((info: OfficeDocInfo | null) => {
    if (!info) return
    if (info.category === 'word') {
      const paras = (info.word?.paragraphs || []).map((p) => ({
        style: p.style || 'Normal',
        text: p.text || ''
      }))
      setWordParagraphs(paras.length > 0 ? paras : [{ style: 'Normal', text: '' }])
      setWordTables(
        (info.word?.tables || []).map((tb) => ({
          rows: tb.rows.map((r) => [...r])
        }))
      )
    } else if (info.category === 'excel') {
      const sheets = (info.excel?.sheets || []).map((sh) => ({
        name: sh.name || 'Sheet1',
        rows: sh.rows.length > 0 ? sh.rows.map((r) => [...r]) : [['', '', '']]
      }))
      setExcelSheets(sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [['', '', '']] }])
      setActiveSheetIdx(0)
    } else if (info.category === 'powerpoint') {
      const slides = (info.powerpoint?.slides || []).map((sl) => ({
        title: sl.title || '',
        texts: [...(sl.texts || [])],
        notes: sl.notes || ''
      }))
      setPptSlides(slides.length > 0 ? slides : [{ title: 'Slide 1', texts: [], notes: '' }])
      setActiveSlideIdx(0)
    }
  }, [])

  const runRenderScreenshots = useCallback(
    async (filePath: string) => {
      setRendering(true)
      setRenderError(null)
      try {
        const res = await window.aritsia.art.renderOfficeScreenshots({
          workspaceId,
          sessionId,
          filePath,
          maxPages: 30,
          includeLongScreenshot: true
        })
        setRenderResult(res)
        setActivePageIdx(0)
      } catch (err) {
        setRenderError(err instanceof Error ? err.message : String(err))
      } finally {
        setRendering(false)
      }
    },
    [workspaceId, sessionId]
  )

  useEffect(() => {
    if (!open || !attachment) return
    setTab('screenshots')
    setViewMode('paginated')
    setZoomImage(null)
    setRenderResult(null)
    setRenderError(null)

    const init = async () => {
      let info = attachment.officeInfo || null
      if (!info && attachment.sourcePath) {
        try {
          const inspected = await window.aritsia.art.inspectFile(attachment.sourcePath)
          info = inspected.officeInfo || null
        } catch (err) {
          setRenderError(err instanceof Error ? err.message : String(err))
        }
      }
      setDocInfo(info)
      hydrateEditableState(info)
      const targetPath = info?.path || attachment.sourcePath
      if (targetPath) {
        await runRenderScreenshots(targetPath)
      }
    }
    void init()
  }, [open, attachment, hydrateEditableState, runRenderScreenshots])

  if (!open || !attachment) return null

  const category = docInfo?.category || 'word'
  const badge = getCategoryBadgeStyle(category)
  const BadgeIcon = badge.Icon
  const currentPage = renderResult?.pages[activePageIdx] || renderResult?.pages[0] || null
  const stem = (docInfo?.name || attachment.name || 'document').replace(/\.[^.]+$/, '')
  const targetModernExt =
    category === 'word' ? 'docx' : category === 'excel' ? 'xlsx' : 'pptx'

  const unitBadgeText =
    category === 'excel'
      ? t(locale, 'officeUnitSheets', { count: docInfo?.pageCount || excelSheets.length || 1 })
      : category === 'powerpoint'
        ? t(locale, 'officeUnitSlides', { count: docInfo?.pageCount || pptSlides.length || 1 })
        : t(locale, 'officeUnitPages', { count: renderResult?.pages.length || docInfo?.pageCount || 1 })

  const handleExportPng = async (imagePath: string | null | undefined, suffix: string) => {
    if (!imagePath) return
    try {
      const res = await window.aritsia.art.exportPng({
        workspaceId,
        imagePath,
        suggestedName: `${stem}_${suffix}.png`
      })
      if (!res.canceled && res.outputPath) {
        showToast(t(locale, 'imageSavedToast', { path: res.outputPath }))
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleSaveEdits = async (mode: 'save' | 'save_as') => {
    const filePath = docInfo?.path || attachment.sourcePath
    if (!filePath || saving) return
    setSaving(true)
    try {
      const edits: OfficeEditPayload =
        category === 'word'
          ? { paragraphs: wordParagraphs, tables: wordTables }
          : category === 'excel'
            ? { sheets: excelSheets }
            : { slides: pptSlides }

      const res = await window.aritsia.art.editOfficeDoc({
        workspaceId,
        filePath,
        edits,
        mode
      })
      if (res.canceled) return
      if (res.info) {
        setDocInfo(res.info)
        hydrateEditableState(res.info)
      }
      if (res.outputPath) {
        showToast(t(locale, 'officeSavedToast', { path: res.outputPath }))
        if (res.info && onDocumentSaved) {
          onDocumentSaved(attachment.id, res.info, res.outputPath)
        }
        const renderTarget = res.info?.path || res.outputPath
        if (renderTarget && mode === 'save') {
          await runRenderScreenshots(renderTarget)
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleCopyText = async () => {
    const txt = docInfo?.summaryText || ''
    if (!txt) return
    await navigator.clipboard.writeText(txt)
    showToast(t(locale, 'officeCopiedToast'))
  }

  // --- Word helpers ---
  const moveParagraph = (idx: number, delta: -1 | 1) => {
    const target = idx + delta
    if (target < 0 || target >= wordParagraphs.length) return
    setWordParagraphs((prev) => {
      const next = [...prev]
      ;[next[idx], next[target]] = [next[target], next[idx]]
      return next
    })
  }

  // --- Excel helpers ---
  const activeSheet = excelSheets[activeSheetIdx] || excelSheets[0]
  const activeSheetCols = Math.max(
    1,
    activeSheet ? Math.max(...activeSheet.rows.map((r) => r.length), 1) : 1
  )

  const updateExcelCell = (rIdx: number, cIdx: number, value: string) => {
    setExcelSheets((prev) =>
      prev.map((sh, sIdx) => {
        if (sIdx !== activeSheetIdx) return sh
        const rows = sh.rows.map((r, ri) => {
          if (ri !== rIdx) return r
          const copy = [...r]
          while (copy.length <= cIdx) copy.push('')
          copy[cIdx] = value
          return copy
        })
        return { ...sh, rows }
      })
    )
  }

  const addExcelRow = () => {
    setExcelSheets((prev) =>
      prev.map((sh, sIdx) =>
        sIdx === activeSheetIdx
          ? { ...sh, rows: [...sh.rows, Array.from({ length: activeSheetCols }, () => '')] }
          : sh
      )
    )
  }

  const addExcelCol = () => {
    setExcelSheets((prev) =>
      prev.map((sh, sIdx) =>
        sIdx === activeSheetIdx
          ? { ...sh, rows: sh.rows.map((r) => [...r, '']) }
          : sh
      )
    )
  }

  const addExcelSheet = () => {
    const nextIdx = excelSheets.length
    setExcelSheets((prev) => [
      ...prev,
      { name: `Sheet${nextIdx + 1}`, rows: [['Col1', 'Col2', 'Col3'], ['', '', '']] }
    ])
    setActiveSheetIdx(nextIdx)
  }

  // --- PowerPoint helpers ---
  const activeSlide = pptSlides[activeSlideIdx] || pptSlides[0]

  return (
    <div
      data-no-sidebar-swipe="true"
      className="fixed inset-0 z-50 bg-black/78 backdrop-blur-sm flex items-center justify-center sm:p-4"
      style={{
        paddingTop: 'var(--aritsia-inset-top, 0px)',
        paddingBottom: 'var(--aritsia-inset-bottom, 0px)',
        paddingLeft: 'var(--aritsia-inset-left, 0px)',
        paddingRight: 'var(--aritsia-inset-right, 0px)'
      }}
    >
      <div className="w-full h-full sm:h-[90vh] sm:max-w-[1160px] sm:rounded-2xl bg-[#111216] border-0 sm:border border-white/[0.11] shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        {/* Strict 3-Zone Non-Crowding Header */}
        <div className="px-3 sm:px-5 py-2.5 sm:py-3 border-b border-white/[0.08] grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:gap-3 shrink-0">
          {/* Left Zone */}
          <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold uppercase ${badge.bg} ${badge.text}`}
            >
              <BadgeIcon className="w-3.5 h-3.5 shrink-0" />
              <span>{(docInfo?.format || 'DOC').toUpperCase()}</span>
            </span>
            <h3 className="text-[13.5px] sm:text-[14.5px] font-medium text-white whitespace-nowrap">
              {t(locale, 'officeStudioTitle')}
            </h3>
          </div>

          {/* Center Zone: truncates independently */}
          <div className="min-w-0 flex items-center justify-center gap-2 overflow-hidden">
            <span
              className="text-[12px] text-ag-secondary truncate"
              title={docInfo?.name || attachment.name}
            >
              {docInfo?.name || attachment.name}
            </span>
            <span className="hidden sm:inline text-[11px] text-ag-muted whitespace-nowrap shrink-0">
              · {unitBadgeText}
            </span>
          </div>

          {/* Right Zone */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06] transition shrink-0"
              aria-label={t(locale, 'close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mode Tabs Strip */}
        <div className="px-3 sm:px-5 py-2 border-b border-white/[0.06] bg-ag-surface flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'screenshots', label: t(locale, 'officeTabScreenshots'), Icon: Camera },
                { id: 'edit', label: t(locale, 'officeTabEdit'), Icon: Edit3 },
                { id: 'text', label: t(locale, 'officeTabText'), Icon: AlignLeft }
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`h-8 px-3 rounded-lg text-[12px] flex items-center gap-1.5 transition whitespace-nowrap ${
                  tab === id
                    ? 'bg-white/[0.12] text-white font-medium'
                    : 'text-ag-secondary hover:text-white hover:bg-white/[0.05]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {tab === 'screenshots' && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="h-7 flex items-center p-0.5 rounded-lg bg-ag-bg border border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => setViewMode('paginated')}
                  className={`h-6 px-2.5 rounded-md text-[11.5px] transition whitespace-nowrap ${
                    viewMode === 'paginated'
                      ? 'bg-white/[0.12] text-white font-medium'
                      : 'text-ag-muted hover:text-white'
                  }`}
                >
                  {t(locale, 'officeViewPaginated')}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('long')}
                  className={`h-6 px-2.5 rounded-md text-[11.5px] transition whitespace-nowrap ${
                    viewMode === 'long'
                      ? 'bg-white/[0.12] text-white font-medium'
                      : 'text-ag-muted hover:text-white'
                  }`}
                >
                  {t(locale, 'officeViewLong')}
                </button>
              </div>

              <button
                type="button"
                disabled={rendering}
                onClick={() =>
                  void runRenderScreenshots(docInfo?.path || attachment.sourcePath)
                }
                className="h-7 px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1 transition"
              >
                <RefreshCw className={`w-3 h-3 ${rendering ? 'animate-spin' : ''}`} />
              </button>
            </div>
          )}
        </div>

        {/* Tab 1: Paginated Screenshot Viewer & Long Screenshot Export */}
        {tab === 'screenshots' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* Export / Attach Action Strip */}
            {renderResult && (
              <div className="px-3 sm:px-5 py-2 border-b border-white/[0.06] flex items-center gap-1.5 flex-wrap bg-ag-bg/60 shrink-0">
                <button
                  type="button"
                  disabled={!renderResult.longScreenshotPath}
                  onClick={() => handleExportPng(renderResult.longScreenshotPath, 'long')}
                  className="h-8 px-3 rounded-full bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 disabled:opacity-40 flex items-center gap-1.5 transition whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t(locale, 'officeExportLongBtn')}</span>
                </button>

                {currentPage && (
                  <button
                    type="button"
                    onClick={() =>
                      handleExportPng(currentPage.path, `p${currentPage.index + 1}`)
                    }
                    className="h-8 px-3 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.1] text-[12px] text-white flex items-center gap-1.5 transition whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{t(locale, 'officeExportPageBtn')}</span>
                  </button>
                )}

                {onAttachScreenshot && renderResult.longScreenshotPath && (
                  <button
                    type="button"
                    onClick={() => void onAttachScreenshot(renderResult.longScreenshotPath!)}
                    className="h-8 px-3 rounded-full bg-ag-accent/15 hover:bg-ag-accent/25 border border-ag-accent/35 text-[12px] text-ag-accent flex items-center gap-1.5 transition whitespace-nowrap"
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                    <span>{t(locale, 'officeAttachLongBtn')}</span>
                  </button>
                )}

                {onAttachScreenshot && currentPage && (
                  <button
                    type="button"
                    onClick={() => void onAttachScreenshot(currentPage.path)}
                    className="h-8 px-3 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[12px] text-ag-secondary hover:text-white flex items-center gap-1.5 transition whitespace-nowrap"
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                    <span>{t(locale, 'officeAttachPageBtn')}</span>
                  </button>
                )}

                {renderResult.longWidth > 0 && renderResult.longHeight > 0 && (
                  <span className="ml-auto text-[11px] text-ag-muted whitespace-nowrap">
                    {renderResult.pages.length} {locale === 'zh_CN' ? '页' : 'pages'} ·{' '}
                    {renderResult.longWidth}×{renderResult.longHeight}px
                  </span>
                )}
              </div>
            )}

            {/* Main Screenshot Canvas */}
            <div className="flex-1 min-h-0 overflow-auto p-3 sm:p-5 bg-[#09090d]">
              {rendering ? (
                <div className="h-full min-h-[240px] flex flex-col items-center justify-center gap-3 text-ag-secondary">
                  <Loader2 className="w-7 h-7 animate-spin text-ag-accent" />
                  <span className="text-[13px]">{t(locale, 'officeRenderingHint')}</span>
                </div>
              ) : renderError ? (
                <div className="max-w-lg mx-auto my-12 p-4 rounded-xl bg-red-500/10 border border-red-400/30 text-[12.5px] text-red-300">
                  {renderError}
                </div>
              ) : renderResult ? (
                viewMode === 'long' && renderResult.longScreenshotPath ? (
                  <div className="max-w-[920px] mx-auto">
                    <img
                      src={window.aritsia.toFileUrl(renderResult.longScreenshotPath)}
                      alt="Long screenshot"
                      onClick={() => setZoomImage(renderResult.longScreenshotPath)}
                      className="w-full h-auto rounded-xl border border-white/10 shadow-2xl cursor-zoom-in"
                    />
                  </div>
                ) : (
                  <div className="max-w-[920px] mx-auto space-y-3">
                    {renderResult.pages.length > 1 && (
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                        {renderResult.pages.map((pg, idx) => (
                          <button
                            key={pg.path}
                            type="button"
                            onClick={() => setActivePageIdx(idx)}
                            className={`px-3 py-1.5 rounded-lg text-[12px] border transition whitespace-nowrap shrink-0 ${
                              idx === activePageIdx
                                ? 'bg-white/[0.14] border-white/25 text-white font-medium'
                                : 'bg-white/[0.03] border-white/[0.07] text-ag-secondary hover:text-white'
                            }`}
                          >
                            {pg.label}
                          </button>
                        ))}
                      </div>
                    )}

                    {currentPage && (
                      <div className="relative group">
                        <img
                          src={window.aritsia.toFileUrl(currentPage.path)}
                          alt={currentPage.label}
                          onClick={() => setZoomImage(currentPage.path)}
                          className="w-full h-auto rounded-xl border border-white/10 shadow-2xl cursor-zoom-in"
                        />
                        <button
                          type="button"
                          onClick={() => setZoomImage(currentPage.path)}
                          className="absolute top-3 right-3 p-2 rounded-lg bg-black/60 text-white opacity-80 group-hover:opacity-100 transition"
                        >
                          <ZoomIn className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                )
              ) : null}
            </div>
          </div>
        )}

        {/* Tab 2: Structured Light Editor for Word / Excel / PowerPoint */}
        {tab === 'edit' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {docInfo?.legacy && (
              <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-400/25 text-[12px] text-amber-200 shrink-0">
                {t(locale, 'officeLegacyUpgradeHint', {
                  ext: docInfo.format,
                  target: targetModernExt
                })}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-auto p-3 sm:p-5 space-y-4">
              {/* WORD EDITOR */}
              {category === 'word' && (
                <div className="max-w-[860px] mx-auto space-y-4">
                  <div className="space-y-2.5">
                    {wordParagraphs.map((p, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-xl bg-ag-elevated border border-white/[0.08] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <select
                            value={p.style}
                            onChange={(e) =>
                              setWordParagraphs((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, style: e.target.value } : item
                                )
                              )
                            }
                            className="h-7 px-2 rounded-lg bg-ag-bg border border-white/10 text-[11.5px] text-white focus:outline-none"
                          >
                            <option value="Normal">Normal</option>
                            <option value="Heading 1">Heading 1</option>
                            <option value="Heading 2">Heading 2</option>
                            <option value="Heading 3">Heading 3</option>
                          </select>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveParagraph(idx, -1)}
                              className="p-1 rounded text-ag-muted hover:text-white disabled:opacity-30"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === wordParagraphs.length - 1}
                              onClick={() => moveParagraph(idx, 1)}
                              className="p-1 rounded text-ag-muted hover:text-white disabled:opacity-30"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setWordParagraphs((prev) =>
                                  prev.length > 1 ? prev.filter((_, i) => i !== idx) : [{ style: 'Normal', text: '' }]
                                )
                              }
                              className="p-1 rounded text-ag-muted hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <textarea
                          rows={p.style.startsWith('Heading') ? 1 : 2}
                          value={p.text}
                          onChange={(e) =>
                            setWordParagraphs((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, text: e.target.value } : item
                              )
                            )
                          }
                          className={`w-full px-3 py-2 rounded-lg bg-ag-bg border border-white/[0.08] text-white focus:outline-none focus:border-ag-accent/60 resize-y ${
                            p.style === 'Heading 1'
                              ? 'text-[16px] font-semibold'
                              : p.style === 'Heading 2'
                                ? 'text-[14.5px] font-semibold'
                                : 'text-[13px]'
                          }`}
                        />
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() =>
                        setWordParagraphs((prev) => [...prev, { style: 'Normal', text: '' }])
                      }
                      className="h-8 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'officeAddParagraphBtn')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setWordTables((prev) => [
                          ...prev,
                          { rows: [['Column 1', 'Column 2'], ['', '']] }
                        ])
                      }
                      className="h-8 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'officeAddTableBtn')}</span>
                    </button>
                  </div>

                  {wordTables.map((tbl, tIdx) => (
                    <div
                      key={tIdx}
                      className="p-3 rounded-xl bg-ag-elevated border border-white/[0.08] space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] font-medium text-ag-secondary">
                          Table {tIdx + 1}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setWordTables((prev) =>
                                prev.map((tb, i) =>
                                  i === tIdx
                                    ? {
                                        rows: [
                                          ...tb.rows,
                                          Array.from({ length: tb.rows[0]?.length || 2 }, () => '')
                                        ]
                                      }
                                    : tb
                                )
                              )
                            }
                            className="px-2 py-1 rounded bg-white/[0.06] text-[11px] text-white hover:bg-white/[0.12]"
                          >
                            + {t(locale, 'officeAddRowBtn')}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setWordTables((prev) => prev.filter((_, i) => i !== tIdx))
                            }
                            className="p-1 rounded text-ag-muted hover:text-red-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-[12px]">
                          <tbody>
                            {tbl.rows.map((row, rIdx) => (
                              <tr key={rIdx}>
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx} className="border border-white/10 p-1">
                                    <input
                                      type="text"
                                      value={cell}
                                      onChange={(e) =>
                                        setWordTables((prev) =>
                                          prev.map((tb, ti) =>
                                            ti !== tIdx
                                              ? tb
                                              : {
                                                  rows: tb.rows.map((rw, ri) =>
                                                    ri !== rIdx
                                                      ? rw
                                                      : rw.map((cv, ci) =>
                                                          ci === cIdx ? e.target.value : cv
                                                        )
                                                  )
                                                }
                                          )
                                        )
                                      }
                                      className="w-full min-w-[90px] px-2 py-1 bg-transparent text-white focus:outline-none focus:bg-white/[0.05] rounded"
                                    />
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* EXCEL EDITOR */}
              {category === 'excel' && activeSheet && (
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {excelSheets.map((sh, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setActiveSheetIdx(idx)}
                        className={`h-8 px-3 rounded-lg text-[12px] border transition ${
                          idx === activeSheetIdx
                            ? 'bg-emerald-500/20 border-emerald-400/40 text-white font-medium'
                            : 'bg-white/[0.03] border-white/[0.08] text-ag-secondary hover:text-white'
                        }`}
                      >
                        {sh.name}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={addExcelSheet}
                      className="h-8 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'officeAddSheetBtn')}</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <input
                      type="text"
                      value={activeSheet.name}
                      onChange={(e) =>
                        setExcelSheets((prev) =>
                          prev.map((sh, i) =>
                            i === activeSheetIdx ? { ...sh, name: e.target.value } : sh
                          )
                        )
                      }
                      className="h-8 px-3 rounded-lg bg-ag-bg border border-white/10 text-[12.5px] text-white focus:outline-none focus:border-ag-accent/60 w-44"
                    />
                    <button
                      type="button"
                      onClick={addExcelRow}
                      className="h-8 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'officeAddRowBtn')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={addExcelCol}
                      className="h-8 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'officeAddColBtn')}</span>
                    </button>
                  </div>

                  <div className="overflow-auto rounded-xl border border-white/[0.1] bg-ag-bg">
                    <table className="border-collapse text-[12px] min-w-full">
                      <thead>
                        <tr className="bg-ag-elevated">
                          <th className="w-10 px-2 py-1.5 border border-white/[0.08] text-ag-muted font-medium">
                            #
                          </th>
                          {Array.from({ length: activeSheetCols }, (_, cIdx) => (
                            <th
                              key={cIdx}
                              className="px-2 py-1.5 border border-white/[0.08] text-ag-secondary font-medium min-w-[110px]"
                            >
                              {colLetter(cIdx)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {activeSheet.rows.map((row, rIdx) => (
                          <tr key={rIdx} className={rIdx === 0 ? 'bg-white/[0.03]' : ''}>
                            <td className="px-2 py-1 border border-white/[0.08] text-center text-ag-muted">
                              {rIdx + 1}
                            </td>
                            {Array.from({ length: activeSheetCols }, (_, cIdx) => (
                              <td key={cIdx} className="border border-white/[0.08] p-0.5">
                                <input
                                  type="text"
                                  value={row[cIdx] ?? ''}
                                  onChange={(e) => updateExcelCell(rIdx, cIdx, e.target.value)}
                                  className={`w-full px-2 py-1 bg-transparent text-white focus:outline-none focus:bg-white/[0.07] rounded ${
                                    rIdx === 0 ? 'font-medium' : ''
                                  }`}
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* POWERPOINT EDITOR */}
              {category === 'powerpoint' && activeSlide && (
                <div className="max-w-[860px] mx-auto space-y-4">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {pptSlides.map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setActiveSlideIdx(idx)}
                        className={`h-8 px-3 rounded-lg text-[12px] border transition ${
                          idx === activeSlideIdx
                            ? 'bg-orange-500/20 border-orange-400/40 text-white font-medium'
                            : 'bg-white/[0.03] border-white/[0.08] text-ag-secondary hover:text-white'
                        }`}
                      >
                        Slide {idx + 1}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        const nextIdx = pptSlides.length
                        setPptSlides((prev) => [
                          ...prev,
                          { title: `Slide ${nextIdx + 1}`, texts: [''], notes: '' }
                        ])
                        setActiveSlideIdx(nextIdx)
                      }}
                      className="h-8 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'officeAddSlideBtn')}</span>
                    </button>
                    {pptSlides.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setPptSlides((prev) => prev.filter((_, i) => i !== activeSlideIdx))
                          setActiveSlideIdx((i) => Math.max(0, i - 1))
                        }}
                        className="h-8 px-2.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-400/30 text-[12px] text-red-300 flex items-center gap-1 ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t(locale, 'officeDeleteSlideBtn')}</span>
                      </button>
                    )}
                  </div>

                  <div className="p-4 rounded-xl bg-ag-elevated border border-white/[0.08] space-y-3">
                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1">
                        {t(locale, 'officeSlideTitleLabel')}
                      </label>
                      <input
                        type="text"
                        value={activeSlide.title}
                        onChange={(e) =>
                          setPptSlides((prev) =>
                            prev.map((sl, i) =>
                              i === activeSlideIdx ? { ...sl, title: e.target.value } : sl
                            )
                          )
                        }
                        className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-white/[0.09] text-[14px] font-medium text-white focus:outline-none focus:border-ag-accent/60"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1">
                        {t(locale, 'officeSlideBodyLabel')}
                      </label>
                      <textarea
                        rows={7}
                        value={activeSlide.texts.join('\n')}
                        onChange={(e) =>
                          setPptSlides((prev) =>
                            prev.map((sl, i) =>
                              i === activeSlideIdx
                                ? { ...sl, texts: e.target.value.split('\n') }
                                : sl
                            )
                          )
                        }
                        className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-white/[0.09] text-[13px] text-white leading-relaxed focus:outline-none focus:border-ag-accent/60 resize-y"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1">
                        {t(locale, 'officeSlideNotesLabel')}
                      </label>
                      <textarea
                        rows={3}
                        value={activeSlide.notes}
                        onChange={(e) =>
                          setPptSlides((prev) =>
                            prev.map((sl, i) =>
                              i === activeSlideIdx ? { ...sl, notes: e.target.value } : sl
                            )
                          )
                        }
                        className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-white/[0.09] text-[12.5px] text-ag-secondary focus:outline-none focus:border-ag-accent/60 resize-y"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Editor Save Footer */}
            <div className="px-4 py-3 border-t border-white/[0.08] bg-ag-surface flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveEdits('save_as')}
                className="h-9 px-4 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/10 text-[12.5px] text-white flex items-center gap-1.5 transition disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t(locale, 'officeSaveAsBtn')}</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveEdits('save')}
                className="h-9 px-4 rounded-full bg-white text-[#09090b] font-medium text-[12.5px] hover:bg-white/90 flex items-center gap-1.5 transition disabled:opacity-40"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{t(locale, 'officeSaveBtn')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Tab 3: Extracted Text Summary */}
        {tab === 'text' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="px-4 py-2 border-b border-white/[0.06] flex items-center justify-end shrink-0">
              <button
                type="button"
                onClick={() => void handleCopyText()}
                className="h-8 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1.5 transition"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{t(locale, 'officeCopyTextBtn')}</span>
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
              <pre className="max-w-[860px] mx-auto whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-ag-text select-text">
                {docInfo?.summaryText || '(Empty document)'}
              </pre>
            </div>
          </div>
        )}
      </div>

      {/* Zoom Lightbox inside Document Studio */}
      {zoomImage && (
        <div
          onClick={() => setZoomImage(null)}
          className="fixed inset-0 z-[60] bg-black/88 backdrop-blur-md flex items-center justify-center p-3 sm:p-8 cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setZoomImage(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={window.aritsia.toFileUrl(zoomImage)}
            alt="Zoomed document screenshot"
            className="max-w-full max-h-full object-contain rounded-xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  )
}
