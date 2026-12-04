import React, { useEffect, useState } from 'react'
import {
  Layers,
  FilePlus2,
  FileWarning,
  ImageDown,
  X,
  FolderOpen,
  Loader2,
  CheckCircle2,
  ExternalLink
} from 'lucide-react'
import type { GeneratedImageItem, TimelineItem } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface MergeModalProps {
  open: boolean
  workspaceId: string
  sessionId: string
  primaryFolder: string
  item: TimelineItem | null
  image: GeneratedImageItem | null
  defaultPsdPath?: string
  onClose: () => void
}

type MergeActionMode = 'save_as' | 'overwrite' | 'export_png'
type PlacementMode = 'fit_canvas' | 'selection_bbox' | 'center' | 'original'

export const MergeModal: React.FC<MergeModalProps> = ({
  open,
  workspaceId,
  sessionId,
  primaryFolder,
  item,
  image,
  defaultPsdPath,
  onClose
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const recordMergeOnItem = useAppStore((s) => s.recordMergeOnItem)
  const showToast = useAppStore((s) => s.showToast)

  const [mode, setMode] = useState<MergeActionMode>('save_as')
  const [sourcePsdPath, setSourcePsdPath] = useState<string>('')
  const [layerName, setLayerName] = useState<string>('Aritsia AI Layer')
  const [placement, setPlacement] = useState<PlacementMode>('fit_canvas')
  const [opacity, setOpacity] = useState<number>(100)
  const [confirmOverwrite, setConfirmOverwrite] = useState<boolean>(false)
  const [working, setWorking] = useState<boolean>(false)
  const [donePath, setDonePath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const selectionBbox = item?.imageParams?.attachments?.find((a) => a.selection?.bbox)?.selection
    ?.bbox

  useEffect(() => {
    if (!open) return
    const psd = item?.sourcePsdPath || defaultPsdPath || ''
    setSourcePsdPath(psd)
    setMode(psd ? 'save_as' : 'export_png')
    setLayerName(`Aritsia_${new Date().toTimeString().slice(0, 5).replace(':', '')}`)
    setPlacement(selectionBbox ? 'selection_bbox' : 'fit_canvas')
    setOpacity(100)
    setConfirmOverwrite(false)
    setDonePath(null)
    setError(null)
  }, [open, item, defaultPsdPath])

  if (!open || !item || !image) return null

  const handleChoosePsd = async () => {
    const picked = await window.aritsia.dialog.pickPsdFile(primaryFolder)
    if (picked) {
      setSourcePsdPath(picked)
      setError(null)
    }
  }

  const handleExecute = async () => {
    setError(null)
    setWorking(true)
    try {
      if (mode === 'export_png') {
        const res = await window.aritsia.art.exportPng({
          workspaceId,
          imagePath: image.path,
          suggestedName: `aritsia_${Date.now()}.png`
        })
        if (!res.canceled && res.outputPath) {
          setDonePath(res.outputPath)
          await recordMergeOnItem(sessionId, item.id, {
            mode: 'export_png',
            outputPath: res.outputPath
          })
          showToast(t(locale, 'mergeSuccess', { path: res.outputPath }))
        }
        return
      }

      if (!sourcePsdPath) {
        setError(t(locale, 'mergeNoPsdSelected'))
        return
      }

      if (mode === 'overwrite' && !confirmOverwrite) {
        setConfirmOverwrite(true)
        return
      }

      const res = await window.aritsia.art.mergeToPsd({
        workspaceId,
        sourcePsdPath,
        imagePath: image.path,
        mode,
        layerName: layerName.trim() || 'Aritsia AI Layer',
        placement,
        offsetX: selectionBbox?.left ?? 0,
        offsetY: selectionBbox?.top ?? 0,
        targetWidth: selectionBbox?.width,
        targetHeight: selectionBbox?.height,
        opacity: Math.round((opacity / 100) * 255)
      })

      if (!res.canceled && res.outputPath) {
        setDonePath(res.outputPath)
        await recordMergeOnItem(sessionId, item.id, {
          mode,
          outputPath: res.outputPath
        })
        showToast(t(locale, 'mergeSuccess', { path: res.outputPath }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/72 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[616px] p-2 rounded-[24px] bg-[#141418] border border-white/[0.11] shadow-panel animate-ag-fade-up">
        <div className="rounded-[16px] bg-[#0e0e12] border border-white/[0.06] p-5">
          <div className="flex items-center justify-between mb-5">
            <div className="flex items-center gap-2 text-white">
              <Layers className="w-4 h-4 text-ag-secondary" />
              <h3 className="text-[16.5px] font-medium">{t(locale, 'mergeTitle')}</h3>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 rounded-[10px] text-ag-muted hover:text-white hover:bg-white/[0.06]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

        {/* Mode Selection Cards */}
        <div className="space-y-2 mb-5">
          {(
            [
              {
                id: 'save_as' as const,
                title: t(locale, 'mergeSaveAsPsd'),
                desc: t(locale, 'mergeSaveAsPsdDesc'),
                icon: <FilePlus2 className="w-4 h-4 text-ag-accent" />
              },
              {
                id: 'overwrite' as const,
                title: t(locale, 'mergeOverwritePsd'),
                desc: t(locale, 'mergeOverwritePsdDesc'),
                icon: <FileWarning className="w-4 h-4 text-amber-300" />
              },
              {
                id: 'export_png' as const,
                title: t(locale, 'mergeExportPng'),
                desc: t(locale, 'mergeExportPngDesc'),
                icon: <ImageDown className="w-4 h-4 text-emerald-300" />
              }
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setMode(opt.id)
                setConfirmOverwrite(false)
                setDonePath(null)
              }}
              className={`w-full text-left p-3.5 rounded-xl border flex items-start gap-3 transition ${
                mode === opt.id
                  ? 'bg-ag-accent/10 border-ag-accent/45'
                  : 'bg-ag-bg/60 border-ag-border hover:border-ag-borderStrong'
              }`}
            >
              <div className="mt-0.5 shrink-0">{opt.icon}</div>
              <div>
                <div className="text-[13.5px] font-medium text-white">{opt.title}</div>
                <div className="text-[12px] text-ag-secondary mt-0.5">{opt.desc}</div>
              </div>
            </button>
          ))}
        </div>

        {/* PSD-specific Settings */}
        {mode !== 'export_png' && (
          <div className="space-y-3.5 p-4 rounded-xl bg-ag-bg/70 border border-ag-border mb-4">
            <div>
              <label className="block text-[12px] text-ag-secondary mb-1.5">
                {t(locale, 'mergeSourcePsd')}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={sourcePsdPath}
                  placeholder={t(locale, 'mergeNoPsdSelected')}
                  className="flex-1 px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white placeholder:text-ag-muted truncate"
                />
                <button
                  type="button"
                  onClick={handleChoosePsd}
                  className="px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-[12px] text-white flex items-center gap-1.5 shrink-0 transition"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{t(locale, 'mergeChoosePsd')}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] text-ag-secondary mb-1.5">
                  {t(locale, 'mergeLayerName')}
                </label>
                <input
                  type="text"
                  value={layerName}
                  onChange={(e) => setLayerName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white focus:outline-none focus:border-ag-accent/60"
                />
              </div>

              <div>
                <label className="block text-[12px] text-ag-secondary mb-1.5">
                  {t(locale, 'mergePlacement')}
                </label>
                <select
                  value={placement}
                  onChange={(e) => setPlacement(e.target.value as PlacementMode)}
                  className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white focus:outline-none focus:border-ag-accent/60"
                >
                  <option value="fit_canvas">{t(locale, 'mergePlaceFit')}</option>
                  {selectionBbox && (
                    <option value="selection_bbox">{t(locale, 'mergePlaceSelection')}</option>
                  )}
                  <option value="center">{t(locale, 'mergePlaceCenter')}</option>
                  <option value="original">{t(locale, 'mergePlaceOriginal')}</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex justify-between text-[12px] mb-1">
                <span className="text-ag-secondary">{t(locale, 'mergeOpacity')}</span>
                <span className="text-white">{opacity}%</span>
              </div>
              <input
                type="range"
                min={5}
                max={100}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                className="w-full accent-[#9cc2ff]"
              />
            </div>

            {mode === 'overwrite' && confirmOverwrite && (
              <div className="p-3 rounded-lg bg-amber-500/15 border border-amber-500/35 text-[12px] text-amber-200">
                {t(locale, 'mergeOverwriteConfirm')}
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="mb-4 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-[12.5px] text-red-300">
            {error}
          </div>
        )}

        {donePath && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between gap-2 text-[12px] text-emerald-300">
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="truncate">{donePath}</span>
            </div>
            <button
              type="button"
              onClick={() => window.aritsia.shell.revealPath(donePath)}
              className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 flex items-center gap-1 shrink-0"
            >
              <ExternalLink className="w-3 h-3" />
              <span>{t(locale, 'revealInExplorer')}</span>
            </button>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.06]"
          >
            {t(locale, 'close')}
          </button>
          <button
            type="button"
            disabled={working}
            onClick={handleExecute}
            className={`px-5 py-2 rounded-full font-medium text-[13px] flex items-center gap-2 transition disabled:opacity-50 ${
              mode === 'overwrite' && confirmOverwrite
                ? 'bg-amber-400 text-[#0c0d10] hover:bg-amber-300'
                : 'bg-white text-[#0c0d10] hover:bg-white/90'
            }`}
          >
            {working && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>
              {mode === 'export_png'
                ? t(locale, 'mergeExportBtn')
                : mode === 'overwrite' && confirmOverwrite
                  ? t(locale, 'confirm')
                  : t(locale, 'mergeExecute')}
            </span>
          </button>
        </div>
        </div>
      </div>
    </div>
  )
}
