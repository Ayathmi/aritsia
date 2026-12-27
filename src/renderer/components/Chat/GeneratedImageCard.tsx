import { useState } from 'react'
import {
  AlertCircle, AlertTriangle, CheckCircle2, Columns2, Crop, Layers, MapPin,
  MessageSquareText, RotateCcw, Wand2
} from 'lucide-react'
import { t } from '@shared/i18n'
import type { GeneratedImageItem, Locale, TimelineItem } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { VendorIcon } from '../ui/VendorIcon'
import { comparisonSourcePath, ImageComparison } from './ImageComparison'
import { imageReceiptLabel } from './image-receipt'
import { layerLabel, type AlbumDestination, type AlbumEntry } from './image-album'
import { AlbumImageActions } from './AlbumImageActions'

export interface AlbumTools {
  promptActions?: (item: TimelineItem, close: () => void) => React.ReactNode
  destination?: AlbumDestination
  onOpenMerge: (item: TimelineItem, image: GeneratedImageItem) => void
  onEditGenerated: (image: GeneratedImageItem) => void
  onMaskGenerated: (image: GeneratedImageItem) => void
  onAnnotateGenerated: (image: GeneratedImageItem) => void
}

function RetryActions({ item, locale, image, close, destination }: {
  destination?: AlbumDestination
  item: TimelineItem
  locale: Locale
  image?: GeneratedImageItem
  close?: () => void
}) {
  const zh = locale === 'zh_CN'
  const retry = useAppStore(s => s.retryImageResult)
  if (!item.imageParams || item.isStreaming) return null
  return <>
    <button type="button" className="ag-toolbar-action" onClick={() => {
      close?.()
      destination?.generateInMain?.()
      void retry(item, 'f')
    }}>
      <RotateCcw size={15} />{destination?.generateInMain
        ? (zh ? '在主会话重试生图' : 'Retry in main chat') : t(locale, 'retryImageBtn')}
    </button>
    <button type="button" className="ag-toolbar-action" onClick={() => {
      close?.()
      destination?.attachToMain?.()
      void retry(image ? { ...item, images: [image] } : item, 'd')
    }}>
      <MessageSquareText size={15} />{destination?.attachToMain
        ? (zh ? '在主会话重新分析' : 'Reanalyze in main chat') : t(locale, 'reanalyzeBtn')}
    </button>
  </>
}

export function ImageProblem({ item, locale }: { item: TimelineItem; locale: Locale }) {
  if (item.error) return (
    <div role="alert" className="flex items-start gap-2 text-sm text-ag-danger">
      <AlertCircle className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 whitespace-pre-wrap select-text [overflow-wrap:anywhere]">{item.error}</span>
    </div>
  )
  if (item.interrupted) return (
    <div className="flex items-center gap-2 text-sm text-ag-warn">
      <AlertTriangle className="size-4 shrink-0" />{t(locale, 'modelInterruptedWarn')}
    </div>
  )
  return null
}

// Failed requests without files have no thumbnail to select.
export function EmptyImageResult({ item, locale, destination, children }: {
  item: TimelineItem; locale: Locale; destination?: AlbumDestination; children?: React.ReactNode
}) {
  return (
    <section className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <ImageProblem item={item} locale={locale} />
      <details>
        <summary className="cursor-pointer text-ag-secondary">{item.model} · {locale === 'zh_CN' ? '提示词' : 'Prompt'}</summary>
        <p className="mt-2 whitespace-pre-wrap select-text">{item.imageParams?.prompt || item.content}</p>
      </details>
      <div className="flex flex-wrap gap-1">{children}<RetryActions item={item} locale={locale} destination={destination} /></div>
    </section>
  )
}

interface Props {
  workspaceId: string
  entry: AlbumEntry
  tools?: AlbumTools
  close: () => void
  onOpenLightbox: () => void
  imageEvents: React.HTMLAttributes<HTMLButtonElement>
}

export function GeneratedImageCard({ entry, workspaceId, tools, close, onOpenLightbox, imageEvents }: Props) {
  const locale = useAppStore(s => s.settings?.locale ?? 'zh_CN')
  const zh = locale === 'zh_CN'
  const { image, item, prompt } = entry
  const model = image.receipt?.model || item.model
  const source = comparisonSourcePath(item)
  const [compare, setCompare] = useState(false)
  const [position, setPosition] = useState(50)
  const negative = item.imageParams?.negativePrompt

  return (
    <section className="min-w-0 space-y-4 px-4 pb-4 text-sm [overflow-wrap:anywhere] sm:px-6 sm:pb-6">
      {compare && source ? (
        <ImageComparison
          before={{ path: source, label: zh ? '原图' : 'Source' }}
          after={{ path: image.path, label: zh ? '生成图' : 'Generated' }}
          ariaLabel={zh ? '对照图分割位置' : 'Comparison divider'}
          position={position}
          onChange={setPosition}
          maxHeight={460}
        />
      ) : (
        <button type="button"
          className="app-no-drag flex w-full cursor-zoom-in select-none items-center justify-center overflow-hidden rounded-xl bg-checkerboard"
          onClick={onOpenLightbox}
          {...imageEvents}
        >
          <img src={window.aritsia.toFileUrl(image.path)} alt={zh ? '生成图' : 'Generated image'}
            draggable={false} className="max-h-[48dvh] max-w-full object-contain" />
        </button>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-ag-secondary select-text">
        <span className="inline-flex items-center gap-2 font-medium text-ag-text">
          <VendorIcon modelId={model ?? ''} relay={image.receipt?.relayVendor || item.relayVendor} isImage />{model}
        </span>
        {image.width && image.height ? <span>{image.width}×{image.height}</span> : null}
        {item.iterationRound ? <span>{t(locale, 'goalRoundLabel', { round: item.iterationRound })}</span> : null}
        {image.receipt && <>
          <span className={image.receipt.stage === 'preview' ? 'text-ag-warn' : undefined}>{imageReceiptLabel(image, zh)}</span>
          <span title={image.receipt.requestId}>{image.receipt.event}</span>
        </>}
        {image.geminiLayer && image.geminiLayer.count > 1 && (
          <span className="inline-flex items-center gap-1.5">
            <Layers size={14} aria-hidden />{layerLabel(entry, locale)} · {t(locale, 'bottomToTop')}
          </span>
        )}
        {(image.layeredSvgMissing || image.geminiLayer?.count === 1) && (
          <span role="status" className="inline-flex items-center gap-1.5 text-ag-warn">
            <AlertTriangle size={14} />{t(locale, image.layeredSvgMissing ? 'missingLayeredSvg' : 'singleLayerResult')}
          </span>
        )}
      </div>

      <ImageProblem item={item} locale={locale} />
      {(prompt || negative || image.revisedPrompt) && (
        <div className="max-h-[22dvh] space-y-2 overflow-y-auto whitespace-pre-wrap select-text">
          {prompt && <p>{prompt}</p>}
          {negative && <p className="text-[var(--ag-negative)]">{negative}</p>}
          {image.revisedPrompt && image.revisedPrompt !== prompt && (
            <div>
              <div className="mb-1 text-xs text-ag-secondary">{zh ? '修订提示词' : 'Revised prompt'}</div>
              <p>{image.revisedPrompt}</p>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-1">
        <AlbumImageActions entry={entry} workspaceId={workspaceId} locale={locale}
          attachToMain={tools?.destination?.attachToMain} onAttached={close} />
        {source && (
          <button type="button" className="ag-toolbar-action" aria-pressed={compare} onClick={() => setCompare(!compare)}>
            <Columns2 size={15} />{t(locale, 'compareBtn')}
          </button>
        )}
        {tools && <>
          {tools.promptActions?.(item, close)}
          <button type="button" className="ag-toolbar-action" onClick={() => { close(); tools.onMaskGenerated(image) }}>
            <Crop size={15} />{t(locale, 'drawMaskScopeBtn')}
          </button>
          <button type="button" className="ag-toolbar-action" onClick={() => { close(); tools.onAnnotateGenerated(image) }}>
            <MapPin size={15} />{zh ? '圈注反馈' : 'Annotate'}
          </button>
          <button type="button" className="ag-toolbar-action" onClick={() => { close(); tools.onEditGenerated(image) }}>
            <Wand2 size={15} />{tools.destination?.generateInMain
              ? (zh ? '在主会话编辑' : 'Edit in main chat') : t(locale, 'attachAsRefBtn')}
          </button>
          <RetryActions item={item} locale={locale} image={image} close={close} destination={tools.destination} />
          {window.aritsia.platform !== 'android' && (
            <button type="button" className="ag-toolbar-action" onClick={() => { close(); tools.onOpenMerge(item, image) }}>
              <Layers size={15} />{t(locale, 'mergeBtn')}
            </button>
          )}
        </>}
      </div>

      {item.mergedHistory?.map((merge, index) => (
        <button key={index} type="button" onClick={() => void window.aritsia.shell.revealPath(merge.outputPath)}
          title={merge.outputPath} className="md-chip max-w-full text-left">
          <CheckCircle2 className="size-3.5 shrink-0 text-ag-success" />
          <span className="truncate">{merge.mode === 'export_png' ? 'PNG' : 'PSD'} · {merge.outputPath.split(/[\\/]/).pop()}</span>
        </button>
      ))}
    </section>
  )
}
