import React, { useState } from 'react'
import { Layers, Folder, Eye, EyeOff, Sparkles, ChevronDown, ChevronRight, Loader2, Image as ImageIcon } from 'lucide-react'
import type { AttachmentItem, PsdLayerNode } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'

interface PsdLayerPopoverProps {
  attachment: AttachmentItem
  workspaceId: string
  sessionId: string
  onExtracted: (layers: AttachmentItem[]) => void
  onExtractingChange?: (extracting: boolean) => void
  onClose: () => void
}

export const PsdLayerPopover: React.FC<PsdLayerPopoverProps> = ({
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
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={`flex items-center gap-1.5 pr-2 py-1 rounded-lg text-[12px] transition ${
            checked ? 'bg-white/[0.1] text-white' : 'hover:bg-white/[0.05] text-ag-secondary'
          } ${extracting ? 'opacity-65 pointer-events-none' : ''}`}
        >
          {node.isGroup ? (
            <button
              type="button"
              onClick={() =>
                setCollapsedGroups((prev) => ({ ...prev, [node.id]: !prev[node.id] }))
              }
              className="p-0.5 text-ag-muted hover:text-white"
            >
              {isCollapsed ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}

          {/* PSD layer multi-selection explicitly retains checkbox per user request */}
          <input
            type="checkbox"
            checked={checked}
            disabled={extracting}
            onChange={() => toggleId(node.id)}
            className="w-3.5 h-3.5 accent-white shrink-0 cursor-pointer"
          />

          {node.isGroup ? (
            <Folder className="w-3.5 h-3.5 text-amber-300/80 shrink-0" />
          ) : (
            <Layers className="w-3.5 h-3.5 text-ag-accent/80 shrink-0" />
          )}

          <span
            onClick={() => toggleId(node.id)}
            className="truncate flex-1 cursor-pointer select-none"
            title={node.name}
          >
            {node.name}
          </span>

          {node.isGroup && (
            <span className="px-1 py-0.5 rounded bg-amber-400/15 text-amber-300 text-[10px] shrink-0">
              {t(locale, 'psdGroupBadge')}
            </span>
          )}

          {node.hasEffects && (
            <span
              className="px-1 py-0.5 rounded bg-ag-accent/15 text-ag-accent text-[10px] flex items-center gap-0.5 shrink-0"
              title={node.effects.join(', ')}
            >
              <Sparkles className="w-2.5 h-2.5" />
              {t(locale, 'psdHasEffects')}
            </span>
          )}

          <button
            type="button"
            onClick={() => void handleLoadLayerThumb(node.id)}
            className="p-0.5 rounded text-ag-muted hover:text-white transition shrink-0"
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
          <div className="my-1 ml-6 p-1.5 rounded-lg bg-checkerboard border border-white/[0.08] inline-flex">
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

  return (
    <div
      className="w-[min(348px,88vw)] max-h-[80dvh] overflow-y-auto bg-ag-elevated border border-ag-border rounded-xl shadow-panel p-3.5 z-50 animate-ag-fade-up"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between mb-1.5 gap-2">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-white shrink-0">
            <Layers className="w-3.5 h-3.5 text-ag-secondary" />
            <span>{t(locale, 'psdLayersTitle')}</span>
            {psdInfo.isPsb && (
              <span className="px-1 py-0.5 rounded bg-violet-500/20 text-violet-300 text-[9.5px]">PSB</span>
            )}
          </div>
          <span className="text-[10.5px] text-ag-muted truncate" title={psdInfo.iccProfile || ''}>
            {psdInfo.width}×{psdInfo.height} · {psdInfo.colorMode} {psdInfo.depth}bit
            {psdInfo.iccProfile ? ` · ${psdInfo.iccProfile}` : ''}
          </span>
        </div>

        {/* Layer Tree */}
        <div className="max-h-[min(220px,36dvh)] overflow-y-auto space-y-0.5 py-1.5 border-y border-ag-border">
          {psdInfo.layers.map((node) => renderNode(node, 0))}
        </div>

        {/* Boolean Export Switches */}
        <div className="mt-3 space-y-2 px-1">
          <div className="flex items-center justify-between text-[12px] text-ag-text">
            <span>{t(locale, 'psdApplyStyles')}</span>
            <ToggleSwitch
              size="sm"
              checked={applyStyles}
              disabled={extracting}
              onChange={(val) => {
                setApplyStyles(val)
                updateAttachment(attachment.id, { psdApplyStyles: val })
              }}
            />
          </div>

          <div className="flex items-center justify-between text-[11.5px] text-ag-secondary">
            <span>{t(locale, 'psdKeepCanvasSize')}</span>
            <ToggleSwitch
              size="sm"
              checked={keepCanvasSize}
              disabled={extracting}
              onChange={setKeepCanvasSize}
            />
          </div>
        </div>

        <div className="mt-3.5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={extracting}
            onClick={() => !extracting && onClose()}
            className="px-3 py-1.5 rounded-[9px] text-[12px] text-ag-secondary hover:text-white hover:bg-white/[0.06] disabled:opacity-35 disabled:cursor-not-allowed transition"
          >
            {t(locale, 'close')}
          </button>
          <button
            type="button"
            disabled={selectedIds.length === 0 || extracting}
            onClick={handleExtract}
            className="px-3.5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 disabled:opacity-40 flex items-center gap-1.5 transition"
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
}
