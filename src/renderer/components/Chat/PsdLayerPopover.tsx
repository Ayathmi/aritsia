import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { Layers, Folder, Eye, EyeOff, Sparkles, ChevronDown, ChevronRight, Loader2, Image as ImageIcon } from 'lucide-react'
import type { AttachmentItem, PsdLayerNode } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { AnchoredPopover } from '../ui/AnchoredPopover'

interface PsdLayerPopoverProps {
  anchorRef?: React.RefObject<HTMLElement | null>
  attachment: AttachmentItem
  workspaceId: string
  sessionId: string
  onExtracted: (layers: AttachmentItem[]) => void
  onExtractingChange?: (extracting: boolean) => void
  onClose: () => void
}

export const PsdLayerPopover: React.FC<PsdLayerPopoverProps> = ({
  anchorRef,
  attachment,
  workspaceId,
  sessionId,
  onExtracted,
  onExtractingChange,
  onClose
}) => {
  const settings = useAppStore((s) => s.settings)
  const updateAttachment = useAppStore((s) => s.updateAttachment)
  const showToast = useAppStore((s) => s.showToast)
  const locale = settings?.locale ?? 'zh_CN'

  const [selectedIds, setSelectedIds] = useState<string[]>(attachment.selectedLayerIds || [])
  const [applyStyles, setApplyStyles] = useState<boolean>(
    attachment.psdApplyStyles ?? settings?.applyPsdStylesByDefault ?? true
  )
  const [keepCanvasSize, setKeepCanvasSize] = useState<boolean>(true)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [extracting, setExtracting] = useState(false)
  const [layerThumbs, setLayerThumbs] = useState<Record<string, string>>({})
  const [loadingThumbId, setLoadingThumbId] = useState<string | null>(null)
  const [previewThumbId, setPreviewThumbId] = useState<string | null>(null)

  const psdInfo = attachment.psdInfo
  if (!psdInfo) return null

  const handleLoadLayerThumb = async (layerId: string) => {
    if (previewThumbId === layerId) {
      setPreviewThumbId(null)
      return
    }
    if (layerThumbs[layerId]) {
      setPreviewThumbId(layerId)
      return
    }
    if (!window.aritsia.art.renderPsdLayerThumb) return
    setLoadingThumbId(layerId)
    try {
      const res = await window.aritsia.art.renderPsdLayerThumb({
        psdPath: attachment.sourcePath,
        layerId,
        maxSize: 240
      })
      setLayerThumbs((prev) => ({ ...prev, [layerId]: res.previewPath }))
      setPreviewThumbId(layerId)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingThumbId(null)
    }
  }

  const toggleId = (id: string) => {
    if (extracting) return
    const next = selectedIds.includes(id)
      ? selectedIds.filter((x) => x !== id)
      : [...selectedIds, id]
    setSelectedIds(next)
    updateAttachment(attachment.id, { selectedLayerIds: next, psdApplyStyles: applyStyles })
  }

  const handleExtract = async () => {
    if (selectedIds.length === 0 || extracting) return
    setExtracting(true)
    onExtractingChange?.(true)
    try {
      const layers = await window.aritsia.art.exportPsdLayers({
        workspaceId,
        sessionId,
        psdPath: attachment.sourcePath,
        layerIds: selectedIds,
        applyStyles,
        keepCanvasSize
      })
      onExtracted(layers)
      onExtractingChange?.(false)
      setExtracting(false)
      onClose()
    } catch (err) {
      onExtractingChange?.(false)
      setExtracting(false)
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const renderNode = (node: PsdLayerNode, depth = 0) => {
    const checked = selectedIds.includes(node.id)
    const isCollapsed = Boolean(collapsedGroups[node.id])

    return (
      <div key={node.id}>
        <div
          style={{ paddingInlineStart: `min(${4 + depth * 12}px, 20%)` }}
          className={`flex items-center gap-1.5 rounded-xl py-1 pr-1 text-[13px] transition-colors ${
            checked ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]' : 'hover:bg-ag-hover text-ag-secondary'
          } ${extracting ? 'opacity-65 pointer-events-none' : ''}`}
        >
          {node.isGroup ? (
            <button
              type="button"
              onClick={() =>
                setCollapsedGroups((prev) => ({ ...prev, [node.id]: !prev[node.id] }))
              }
              aria-expanded={!isCollapsed}
              aria-label={node.name}
              className="md-icon-button md-compact"
            >
              {isCollapsed ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          ) : (
            <span className="w-8 shrink-0 [@media(pointer:coarse)]:w-9" />
          )}

          {/* PSD layer multi-selection explicitly retains checkbox per user request */}
          <input
            type="checkbox"
            checked={checked}
            disabled={extracting}
            onChange={() => toggleId(node.id)}
            aria-label={node.name}
          />

          {node.isGroup ? (
            <Folder className="size-4 text-ag-secondary shrink-0" />
          ) : (
            <Layers className="size-4 text-ag-accent shrink-0" />
          )}

          <span
            onClick={() => toggleId(node.id)}
            className="truncate flex-1 min-w-0 cursor-pointer select-none"
            title={node.name}
          >
            {node.name}
          </span>

          {node.isGroup && (
            <span className="hidden min-[400px]:inline text-xs shrink-0">
              {t(locale, 'psdGroupBadge')}
            </span>
          )}

          {node.hasEffects && (
            <span
              className="text-ag-accent text-xs flex items-center gap-0.5 shrink-0"
              title={node.effects.join(', ')}
            >
              <Sparkles className="w-2.5 h-2.5" />
              {t(locale, 'psdHasEffects')}
            </span>
          )}

          <button
            type="button"
            onClick={() => void handleLoadLayerThumb(node.id)}
            aria-pressed={previewThumbId === node.id}
            className="md-icon-button md-compact"
            title={locale === 'zh_CN' ? '按需预览图层缩略图' : 'Lazy preview layer thumbnail'}
          >
            {loadingThumbId === node.id ? (
              <Loader2 className="w-3 h-3 animate-spin text-ag-accent" />
            ) : (
              <ImageIcon className={`w-3 h-3 ${previewThumbId === node.id ? 'text-ag-accent' : 'opacity-60'}`} />
            )}
          </button>

          <span className="text-ag-muted shrink-0">
            {node.visible ? (
              <Eye className="w-3 h-3 opacity-60" />
            ) : (
              <EyeOff className="w-3 h-3 opacity-35" />
            )}
          </span>
        </div>

        {previewThumbId === node.id && layerThumbs[node.id] && (
          <div className="my-1 ml-6 p-1.5 rounded-xl bg-checkerboard inline-flex">
            <img
              src={window.aritsia.toFileUrl(layerThumbs[node.id])}
              alt={node.name}
              className="max-h-[96px] max-w-[160px] object-contain rounded"
            />
          </div>
        )}

        {node.isGroup && !isCollapsed && node.children.map((c) => renderNode(c, depth + 1))}
      </div>
    )
  }

  const title = t(locale, 'psdLayersTitle')
  const content = (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium shrink-0">
          <Layers className="w-3.5 h-3.5 text-ag-secondary" />
          <span>{title}</span>
          {psdInfo.isPsb && (
            <span className="text-xs text-ag-accent">PSB</span>
          )}
        </div>
        <span className="text-xs text-ag-muted truncate" title={psdInfo.iccProfile || ''}>
          {psdInfo.width}×{psdInfo.height} · {psdInfo.colorMode} {psdInfo.depth}bit
          {psdInfo.iccProfile ? ` · ${psdInfo.iccProfile}` : ''}
        </span>
      </div>

      {/* Layer Tree */}
      <div className="max-h-[min(248px,36dvh)] overflow-y-auto space-y-0.5">
        {psdInfo.layers.map((node) => renderNode(node, 0))}
      </div>

      {/* Boolean Export Switches */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2 text-[13px] text-ag-text">
          <span>{t(locale, 'psdApplyStyles')}</span>
          <ToggleSwitch
            size="sm"
            ariaLabel={t(locale, 'psdApplyStyles')}
            checked={applyStyles}
            disabled={extracting}
            onChange={(val) => {
              setApplyStyles(val)
              updateAttachment(attachment.id, { psdApplyStyles: val })
            }}
          />
        </div>

        <div className="flex items-center justify-between gap-2 text-[13px] text-ag-text">
          <span>{t(locale, 'psdKeepCanvasSize')}</span>
          <ToggleSwitch
            size="sm"
            ariaLabel={t(locale, 'psdKeepCanvasSize')}
            checked={keepCanvasSize}
            disabled={extracting}
            onChange={setKeepCanvasSize}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={extracting}
          onClick={() => !extracting && onClose()}
          className="md-button"
        >
          {t(locale, 'close')}
        </button>
        <button
          type="button"
          disabled={selectedIds.length === 0 || extracting}
          onClick={handleExtract}
          className="md-button md-filled"
        >
          {extracting && <Loader2 className="w-3 h-3 animate-spin" />}
          <span>
            {extracting
              ? t(locale, 'psdExtracting')
              : t(locale, 'psdExtractSelected', { count: selectedIds.length })}
          </span>
        </button>
      </div>
    </div>
  )

  if (anchorRef) {
    return (
      <AnchoredPopover
        anchorRef={anchorRef}
        label={title}
        onClose={() => !extracting && onClose()}
        autoFocus={false}
        width={376}
        maxHeight={480}
        side="top"
        className="overflow-y-auto p-4"
      >
        {content}
      </AnchoredPopover>
    )
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3" data-no-sidebar-swipe
      onClick={(event) => event.target === event.currentTarget && !extracting && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="md-dialog w-full max-w-[376px] max-h-full overflow-y-auto p-5">
        {content}
      </div>
    </div>,
    document.body
  )
}
