import { imageReceiptLabel } from './image-receipt'
import React, { useId, useState } from 'react'
import {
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
import { VendorIcon } from '../ui/VendorIcon'
import { comparisonSourcePath, ImageComparison } from './ImageComparison'

interface GeneratedImageCardProps {
  workspaceId: string
  item: TimelineItem
  onOpenMerge: (item: TimelineItem, image: GeneratedImageItem) => void
  onOpenLightbox: (path: string) => void
  onEditGenerated: (image: GeneratedImageItem) => void
  onMaskGenerated: (image: GeneratedImageItem) => void
  onAnnotateGenerated?: (image: GeneratedImageItem) => void
}

const saveAction = 'md-button md-filled'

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
  const [selectedIdx, setSelectedIdx] = useState(() => Math.max(0, item.images?.findIndex((img) => img.receipt?.stage === 'final') ?? 0))
  const [compareMode, setCompareMode] = useState(false)
  const [sliderPos, setSliderPos] = useState(50)
  const [savingFormat, setSavingFormat] = useState<'png' | 'svg' | null>(null)
  const savingImage = savingFormat !== null

  const images = item.images || []
  const activeImage = images[selectedIdx] || images[0]
  const displayModel = activeImage?.receipt?.model || item.model
  const relay = activeImage?.receipt ? activeImage.receipt.relayVendor : item.relayVendor
  const sourceRefPath = comparisonSourcePath(item)
  const isZh = locale === 'zh_CN'
  const interrupted = item.interrupted
  const receipt = activeImage?.receipt
  const receiptLabel = (image: GeneratedImageItem) => imageReceiptLabel(image, isZh)
  const busy = (item.isStreaming && !interrupted && !item.error) || savingImage
  const disclosureLabel = expanded
    ? isZh ? '折叠生成结果' : 'Collapse image results'
    : isZh ? '展开生成结果' : 'Expand image results'
  const imageCount = isZh ? `${images.length} 张` : `${images.length} ${images.length === 1 ? 'image' : 'images'}`

  const layerGroups = [...new Set(images.flatMap((img) => img.geminiLayer ? [img.geminiLayer.groupId] : []))]
  const layerLabel = (layer: NonNullable<GeneratedImageItem['geminiLayer']>) => {
    const position = t(locale, 'layerPosition', { index: layer.index + 1, count: layer.count })
    if (layerGroups.length < 2) return position
    return t(locale, 'layerSet', { number: layerGroups.indexOf(layer.groupId) + 1 }) + ' · ' + position
  }

  const handleSave = async (format: 'png' | 'svg') => {
    const source = format === 'svg' ? activeImage?.layeredSvgPath : activeImage?.path
    if (!source || savingImage) return
    setSavingFormat(format)
    try {
      const suggested = source.split(/[\\/]/).pop() || `aritsia_${Date.now()}.${format}`
      const res = format === 'svg'
        ? await window.aritsia.art.exportLayeredSvg({ workspaceId, svgPath: source })
        : await window.aritsia.art.exportPng({
            workspaceId,
            imagePath: source,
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
      setSavingFormat(null)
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
    <section className="min-w-0 [overflow-wrap:anywhere]">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        title={disclosureLabel}
        onClick={() => setExpanded((previous) => !previous)}
        className="app-no-drag ag-menu-item"
      >
        <span className="sr-only">{disclosureLabel}</span>
        <VendorIcon modelId={displayModel || ''} relay={relay} isImage />
        <span className="block min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
            <span className="min-w-0 font-medium">{displayModel || (isZh ? '图像生成' : 'Image generation')}</span>
            {item.iterationRound ? (
              <span className="font-medium text-ag-warn">
                {t(locale, 'goalRoundLabel', { round: item.iterationRound })}
              </span>
            ) : null}
            {activeImage && (
              <span className="text-ag-secondary">
                {imageCount}{activeImage.width && activeImage.height ? ` · ${activeImage.width}×${activeImage.height}` : ''}
              </span>
            )}
            {interrupted ? (
              <span className="text-ag-warn">{isZh ? '已中断' : 'Interrupted'}</span>
            ) : item.error ? (
              <span className="text-ag-danger">{activeImage ? (isZh ? '部分结果已保留' : 'Results retained') : (isZh ? '生成失败' : 'Generation failed')}</span>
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

      <div id={detailsId} hidden={!expanded} className="space-y-2">
        {item.content && (
          <div className="max-h-[168px] overflow-y-auto pr-1 text-[13px] leading-relaxed text-ag-secondary whitespace-pre-wrap select-text">
            {item.content}
          </div>
        )}

        {interrupted ? (
          <div className="flex items-center gap-2 py-2 text-[13px] text-ag-warn">
            <AlertTriangle className="size-4 shrink-0" />
            <span>{t(locale, 'modelInterruptedWarn')}</span>
          </div>
        ) : item.error ? (
          <div role="alert" className="py-2 flex items-start gap-2.5 text-[13px] text-ag-danger">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="min-w-0 whitespace-pre-wrap select-text">{item.error}</span>
          </div>
        ) : null}
        {activeImage ? (
          <div className="space-y-3">
            {receipt && (
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-ag-secondary select-text">
                <span className={receipt.stage === 'preview' ? 'text-ag-warn' : undefined}>{receiptLabel(activeImage)}</span>
                <span className="break-all text-ag-muted" title={receipt.requestId}>{receipt.event}</span>
              </div>
            )}
            {compareMode && sourceRefPath ? (
              <ImageComparison
                before={{ path: sourceRefPath, label: isZh ? '原图' : 'Source' }}
                after={{ path: activeImage.path, label: isZh ? '生成图' : 'Generated' }}
                ariaLabel={isZh ? '对照图分割位置' : 'Comparison divider'}
                position={sliderPos}
                onChange={setSliderPos}
                maxHeight={460}
              />
            ) : (
              <button
                type="button"
                onClick={() => onOpenLightbox(activeImage.path)}
                className="app-no-drag w-full rounded-2xl overflow-hidden bg-checkerboard flex items-center justify-center"
              >
                <img
                  src={window.aritsia.toFileUrl(activeImage.path)}
                  alt={isZh ? '生成图' : 'Generated image'}
                  className="max-h-[340px] sm:max-h-[460px] w-auto object-contain"
                />
              </button>
            )}

            {activeImage.geminiLayer && activeImage.geminiLayer.count > 1 && (
              <div className="flex items-center gap-1.5 text-xs text-ag-secondary">
                <Layers className="size-3.5 shrink-0" aria-hidden="true" />
                {layerLabel(activeImage.geminiLayer)} · {t(locale, 'bottomToTop')}
              </div>
            )}
            {(activeImage.layeredSvgMissing || activeImage.geminiLayer?.count === 1) && (
              <div role="status" className="flex items-center gap-1.5 text-xs text-ag-warn">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                {t(locale, activeImage.layeredSvgMissing ? 'missingLayeredSvg' : 'singleLayerResult')}
              </div>
            )}

            {images.length > 1 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {images.map((img, idx) => (
                  <button
                    key={img.id}
                    type="button"
                    title={[img.geminiLayer && layerLabel(img.geminiLayer), receiptLabel(img)].filter(Boolean).join(' · ')}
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
                      alt={img.geminiLayer ? layerLabel(img.geminiLayer) : isZh ? `第 ${idx + 1} 张` : `Variant ${idx + 1}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}

            {item.mergedHistory && item.mergedHistory.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {item.mergedHistory.map((m, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => window.aritsia.shell.revealPath(m.outputPath)}
                    title={m.outputPath}
                    className="app-no-drag md-chip min-w-0 text-left"
                  >
                    <CheckCircle2 className="size-3.5 shrink-0 text-ag-success" />
                    <span className="min-w-0">
                      {m.mode === 'export_png' ? 'PNG' : 'PSD'} · {m.outputPath.split(/[\\/]/).pop()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-1">
          {activeImage && (
            <>
              {sourceRefPath && (
                <button type="button" className="ag-toolbar-action" aria-pressed={compareMode}
                  onClick={() => setCompareMode((value) => !value)}>
                  <Columns2 className="size-3.5" />
                  {t(locale, 'compareBtn')}
                </button>
              )}
              <button type="button" className="ag-toolbar-action" onClick={() => onMaskGenerated(activeImage)}>
                <Crop className="size-3.5" />
                {t(locale, 'drawMaskScopeBtn')}
              </button>
              {onAnnotateGenerated && (
                <button type="button" className="ag-toolbar-action" onClick={() => onAnnotateGenerated(activeImage)}>
                  <MapPin className="size-3.5" />
                  {isZh ? '圈注反馈' : 'Annotate'}
                </button>
              )}
              <button type="button" className="ag-toolbar-action" onClick={() => onEditGenerated(activeImage)}>
                <Wand2 className="size-3.5" />
                {t(locale, 'attachAsRefBtn')}
              </button>
            </>
          )}
          <button type="button" className="ag-toolbar-action" onClick={() => retryImageResult(item, 'f')}>
            <RotateCcw className="size-3.5" />
            {t(locale, 'retryImageBtn')}
          </button>
          <button type="button" className="ag-toolbar-action" onClick={() => retryImageResult(item, 'd')}>
            <MessageSquareText className="size-3.5" />
            {t(locale, 'reanalyzeBtn')}
          </button>

          {activeImage && (
            <ChatImageActions source={window.aritsia.toFileUrl(activeImage.path)} locale={locale} canExport={!isAndroid} />
          )}

          {isAndroid && activeImage && window.aritsia.art.shareImage && (
            <button
              type="button"
              onClick={() => void handleShareImage()}
              className="ag-toolbar-action"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '分享图像' : 'Share Image'}</span>
            </button>
          )}

          {activeImage?.layeredSvgPath && (
            <button type="button" disabled={savingImage} onClick={() => void handleSave('svg')} className="ag-toolbar-action">
              {savingFormat === 'svg' ? <Loader2 className="size-3.5 animate-spin" /> : <Layers className="size-3.5" />}
              {t(locale, 'saveLayeredSvgBtn')}
            </button>
          )}

          {activeImage &&
            (isAndroid ? (
              <button
                type="button"
                disabled={savingImage}
                onClick={() => void handleSave('png')}
                className={saveAction}
              >
                {savingFormat === 'png' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>{t(locale, 'saveImageBtn')}{activeImage.layeredSvgPath ? ' PNG' : ''}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenMerge(item, activeImage)}
                className={saveAction}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{t(locale, 'mergeBtn')}</span>
              </button>
            ))}
        </div>
      </div>
    </section>
  )
}
