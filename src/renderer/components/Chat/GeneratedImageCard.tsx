import React, { useId, useState } from 'react'
import {
  Sparkles,
  RotateCcw,
  MessageSquareText,
  Layers,
  Download,
  AlertCircle,
  AlertTriangle,
  Columns2,
  Wand2,
  Crop,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  MapPin,
  Share2
} from 'lucide-react'
import type { GeneratedImageItem, TimelineItem } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ChatImageActions } from './ChatImageActions'

interface GeneratedImageCardProps {
  workspaceId: string
  item: TimelineItem
  onOpenMerge: (item: TimelineItem, image: GeneratedImageItem) => void
  onOpenLightbox: (path: string) => void
  onEditGenerated: (image: GeneratedImageItem) => void
  onMaskGenerated: (image: GeneratedImageItem) => void
  onAnnotateGenerated?: (image: GeneratedImageItem) => void
}

export const GeneratedImageCard: React.FC<GeneratedImageCardProps> = ({
  workspaceId,
  item,
  onOpenMerge,
  onOpenLightbox,
  onEditGenerated,
  onMaskGenerated,
  onAnnotateGenerated
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const retryImageResult = useAppStore((s) => s.retryImageResult)
  const showToast = useAppStore((s) => s.showToast)
  const isAndroid = window.aritsia.platform === 'android'

  const detailsId = useId()
  const [expanded, setExpanded] = useState(true)
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [compareMode, setCompareMode] = useState(false)
  const [sliderPos, setSliderPos] = useState(50)
  const [savingImage, setSavingImage] = useState(false)

  const images = item.images || []
  const activeImage = images[selectedIdx] || images[0]
  const sourceRefAtt = item.imageParams?.attachments?.[0]
  const sourceRefPath = sourceRefAtt?.selection?.extractedPath || sourceRefAtt?.path
  const isZh = locale === 'zh_CN'
  const interrupted = item.interrupted && !activeImage
  const busy = (item.isStreaming && !interrupted && !item.error) || savingImage
  const disclosureLabel = expanded
    ? isZh ? '折叠生成结果' : 'Collapse image results'
    : isZh ? '展开生成结果' : 'Expand image results'
  const imageCount = isZh ? `${images.length} 张` : `${images.length} ${images.length === 1 ? 'image' : 'images'}`

  const handleAndroidDirectSave = async () => {
    if (!activeImage || savingImage) return
    setSavingImage(true)
    try {
      const suggested =
        activeImage.path.split(/[\\/]/).pop() || `aritsia_${Date.now()}.png`
      const res = await window.aritsia.art.exportPng({
        workspaceId,
        imagePath: activeImage.path,
        suggestedName: suggested,
        model: item.model,
        prompt: item.content
      })
      if (!res.canceled) {
        showToast(t(locale, 'imageSavedToast', { path: res.outputPath || suggested }))
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingImage(false)
    }
  }

  const handleShareImage = async () => {
    if (!activeImage) return
    try {
      await window.aritsia.art.shareImage?.({ path: activeImage.path })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="animate-ag-fade-up rounded-2xl bg-ag-surface border border-ag-border p-2 sm:p-3">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        title={disclosureLabel}
        onClick={() => setExpanded((previous) => !previous)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-ag-text hover:bg-ag-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-ag-accent"
      >
        <span className="sr-only">{disclosureLabel}</span>
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-ag-accent" aria-hidden="true" />
        <span className="block min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
            <span className="min-w-0 truncate font-medium">{item.model || (isZh ? '图像生成' : 'Image generation')}</span>
            {item.iterationRound ? (
              <span className="text-[10.5px] font-medium text-ag-warn">
                {t(locale, 'goalRoundLabel', { round: item.iterationRound })}
              </span>
            ) : null}
            {activeImage && (
              <span className="whitespace-nowrap text-ag-secondary">
                {imageCount}{activeImage.width && activeImage.height ? ` · ${activeImage.width}×${activeImage.height}` : ''}
              </span>
            )}
            {interrupted ? (
              <span className="text-ag-warn">{isZh ? '已中断' : 'Interrupted'}</span>
            ) : item.error ? (
              <span className="text-ag-danger">{isZh ? '生成失败' : 'Generation failed'}</span>
            ) : busy ? (
              <span className="text-ag-secondary">
                {savingImage ? (isZh ? '正在保存…' : 'Saving…') : (isZh ? '正在生成…' : 'Generating…')}
              </span>
            ) : null}
          </span>
          {!expanded && item.content && <span className="block truncate text-[11.5px] text-ag-secondary">{item.content}</span>}
        </span>
        {expanded ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-ag-secondary" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-ag-secondary" aria-hidden="true" />
        )}
      </button>

      <div id={detailsId} hidden={!expanded} className="space-y-3 p-1 sm:p-2">
        {activeImage && (
          <div className="flex items-center gap-1 flex-wrap">
            {sourceRefPath && (
              <button
                type="button"
                aria-pressed={compareMode}
                onClick={() => setCompareMode((v) => !v)}
                className={`px-2.5 py-1 rounded-lg text-[11.5px] flex items-center gap-1 transition ${
                  compareMode
                    ? 'bg-ag-accent/20 text-ag-accent'
                    : 'text-ag-secondary hover:text-white hover:bg-white/[0.06]'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>{t(locale, 'compareBtn')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onMaskGenerated(activeImage)}
              className="px-2.5 py-1 rounded-lg text-[11.5px] text-ag-secondary hover:text-white hover:bg-white/[0.06] flex items-center gap-1 transition"
            >
              <Crop className="w-3.5 h-3.5" />
              <span>{t(locale, 'drawMaskScopeBtn')}</span>
            </button>
            {onAnnotateGenerated && (
              <button
                type="button"
                onClick={() => onAnnotateGenerated(activeImage)}
                className="px-2.5 py-1 rounded-lg text-[11.5px] text-ag-secondary hover:text-white hover:bg-white/[0.06] flex items-center gap-1 transition"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>{isZh ? '圈注反馈' : 'Annotate'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onEditGenerated(activeImage)}
              className="px-2.5 py-1 rounded-lg text-[11.5px] text-ag-secondary hover:text-white hover:bg-white/[0.06] flex items-center gap-1 transition"
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>{t(locale, 'attachAsRefBtn')}</span>
            </button>
          </div>
        )}

        {/* Flat Full Scrollable Prompt (Item #10: never truncated with line-clamp) */}
        {item.content && (
          <div className="max-h-[168px] overflow-y-auto pr-1 text-[12.5px] leading-relaxed text-ag-secondary whitespace-pre-wrap break-words select-text">
            {item.content}
          </div>
        )}

        {/* Body: Interrupted Warning, Error, OR 1 Nested Rounded Rectangle around the Generated Image */}
        {interrupted ? (
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-amber-500/12 border border-amber-400/35 text-[12.5px] text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
            <span>{t(locale, 'modelInterruptedWarn')}</span>
          </div>
        ) : item.error ? (
          <div className="py-2 flex items-start gap-2.5 text-[12.5px] text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-all">{item.error}</span>
          </div>
        ) : activeImage ? (
          <div className="space-y-3">
            {compareMode && sourceRefPath ? (
              <div className="relative rounded-xl overflow-hidden bg-checkerboard border border-white/[0.08] max-h-[460px] flex items-center justify-center select-none">
                <img
                  src={window.aritsia.toFileUrl(activeImage.path)}
                  alt="Generated"
                  className="max-h-[460px] w-auto object-contain block"
                />
                <div
                  className="absolute inset-0 overflow-hidden flex items-center justify-center pointer-events-none"
                  style={{ clipPath: `inset(0 ${100 - sliderPos}% 0 0)` }}
                >
                  <img
                    src={window.aritsia.toFileUrl(sourceRefPath)}
                    alt="Original"
                    className="max-h-[460px] w-auto object-contain block"
                  />
                </div>
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-white/90 shadow-[0_0_12px_#fff] pointer-events-none"
                  style={{ left: `${sliderPos}%` }}
                />
                <input
                  type="range"
                  min={0}
                  max={100}
                  aria-label={isZh ? '对照图分割位置' : 'Comparison divider'}
                  value={sliderPos}
                  onChange={(e) => setSliderPos(Number(e.target.value))}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
                />
                <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/70 text-[10.5px] text-white">
                  Source
                </div>
                <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/70 text-[10.5px] text-ag-accent">
                  Generated
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onOpenLightbox(activeImage.path)}
                className="w-full rounded-xl overflow-hidden bg-checkerboard border border-white/[0.08] hover:border-white/[0.18] flex items-center justify-center transition"
              >
                <img
                  src={window.aritsia.toFileUrl(activeImage.path)}
                  alt="Generated art"
                  className="max-h-[340px] sm:max-h-[460px] w-auto object-contain"
                />
              </button>
            )}

            {/* Multi-image selector strip if n > 1 */}
            {images.length > 1 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {images.map((img, idx) => (
                  <button
                    key={img.id}
                    type="button"
                    aria-pressed={idx === selectedIdx}
                    onClick={() => setSelectedIdx(idx)}
                    className={`w-16 h-16 rounded-lg bg-checkerboard overflow-hidden border-2 shrink-0 transition ${
                      idx === selectedIdx
                        ? 'border-ag-accent'
                        : 'border-transparent opacity-65 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={window.aritsia.toFileUrl(img.path)}
                      alt={`Variant ${idx + 1}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}

            {/* Merged history badges (including auto-merged PSD copies from Item #12) */}
            {item.mergedHistory && item.mergedHistory.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {item.mergedHistory.map((m, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => window.aritsia.shell.revealPath(m.outputPath)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-300 hover:bg-emerald-500/20 transition"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    <span className="truncate max-w-[300px]">
                      {m.mode === 'export_png' ? 'PNG' : 'PSD'} · {m.outputPath.split(/[\\/]/).pop()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {/* Flat Action Bar */}
        <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => retryImageResult(item, 'f')}
              className="px-3.5 py-1.5 rounded-full bg-ag-accent/20 hover:bg-ag-accent/30 border border-ag-accent/50 text-ag-accent font-medium text-[12.5px] flex items-center gap-1.5 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t(locale, 'retryImageBtn')}</span>
            </button>

            <button
              type="button"
              onClick={() => retryImageResult(item, 'd')}
              className="px-3 py-1.5 rounded-full bg-transparent hover:bg-white/[0.06] border border-ag-border text-ag-secondary hover:text-white text-[12.5px] flex items-center gap-1.5 transition"
            >
              <MessageSquareText className="w-3.5 h-3.5" />
              <span>{t(locale, 'reanalyzeBtn')}</span>
            </button>
          </div>

          {activeImage && (
            <ChatImageActions source={window.aritsia.toFileUrl(activeImage.path)} locale={locale} canExport={!isAndroid} />
          )}

          {isAndroid && activeImage && window.aritsia.art.shareImage && (
            <button
              type="button"
              onClick={() => void handleShareImage()}
              className="min-h-11 px-3 py-1.5 rounded-full border border-ag-border text-ag-text text-[12.5px] flex items-center gap-1.5"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '分享图像' : 'Share Image'}</span>
            </button>
          )}

          {activeImage &&
            (isAndroid ? (
              <button
                type="button"
                disabled={savingImage}
                onClick={() => void handleAndroidDirectSave()}
                className="px-4 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12.5px] hover:bg-white/90 disabled:opacity-50 flex items-center gap-1.5 transition"
              >
                {savingImage ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>{t(locale, 'saveImageBtn')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenMerge(item, activeImage)}
                className="px-4 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12.5px] hover:bg-white/90 flex items-center gap-1.5 transition"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{t(locale, 'mergeBtn')}</span>
              </button>
            ))}
        </div>
      </div>
    </div>
  )
}
