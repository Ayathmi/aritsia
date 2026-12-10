import React, { useEffect, useMemo, useState } from 'react'
import {
  Layers,
  FilePlus2,
  FileWarning,
  ImageDown,
  X,
  FolderOpen,
  Loader2,
  CheckCircle2,
  ExternalLink,
  History,
  RotateCcw,
  ShieldCheck
} from 'lucide-react'
import type { GeneratedImageItem, PsdInspectResult, PsdLayerNode, TimelineItem } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { RangeSlider } from '../ui/RangeSlider'
import { ToggleSwitch } from '../ui/ToggleSwitch'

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
type InsertPosition = 'top' | 'above_layer' | 'below_layer' | 'replace_layer' | 'clipping_mask'

const BLEND_MODES = [
  { id: 'normal', label: 'Normal' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'screen', label: 'Screen' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'soft_light', label: 'Soft Light' },
  { id: 'linear_dodge', label: 'Linear Dodge (Add)' },
  { id: 'darken', label: 'Darken' },
  { id: 'lighten', label: 'Lighten' },
  { id: 'color', label: 'Color' }
] as const

function flattenPsdNodes(
  nodes: PsdLayerNode[],
  depth = 0
): Array<{ id: string; name: string; isGroup: boolean; depth: number }> {
  const out: Array<{ id: string; name: string; isGroup: boolean; depth: number }> = []
  for (const n of nodes) {
    out.push({ id: n.id, name: n.name, isGroup: n.isGroup, depth })
    if (n.children && n.children.length > 0) {
      out.push(...flattenPsdNodes(n.children, depth + 1))
    }
  }
  return out
}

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
  const [psdMeta, setPsdMeta] = useState<PsdInspectResult | null>(null)
  const [layerName, setLayerName] = useState<string>('Aritsia AI Layer')
  const [nameTemplate, setNameTemplate] = useState<string>('')
  const [roleName, setRoleName] = useState<string>('')
  const [partName, setPartName] = useState<string>('')
  const [placement, setPlacement] = useState<PlacementMode>('fit_canvas')
  const [insertPosition, setInsertPosition] = useState<InsertPosition>('top')
  const [targetGroupId, setTargetGroupId] = useState<string>('')
  const [targetLayerId, setTargetLayerId] = useState<string>('')
  const [blendMode, setBlendMode] = useState<string>('normal')
  const [clipping, setClipping] = useState<boolean>(false)
  const [opacity, setOpacity] = useState<number>(100)
  const [backups, setBackups] = useState<Array<{ path: string; name: string; mtimeMs: number; size: number }>>([])
  const [showBackups, setShowBackups] = useState<boolean>(false)
  const [restoring, setRestoring] = useState<boolean>(false)
  const [confirmOverwrite, setConfirmOverwrite] = useState<boolean>(false)
  const [working, setWorking] = useState<boolean>(false)
  const [donePath, setDonePath] = useState<string | null>(null)
  const [lastBackupPath, setLastBackupPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const flatNodes = useMemo(
    () => (psdMeta?.layers ? flattenPsdNodes(psdMeta.layers) : []),
    [psdMeta]
  )
  const groupNodes = useMemo(() => flatNodes.filter((n) => n.isGroup), [flatNodes])

  const selectionBbox = item?.imageParams?.attachments?.find((a) => a.selection?.bbox)?.selection
    ?.bbox

  useEffect(() => {
    if (!open) return
    const psd = item?.sourcePsdPath || defaultPsdPath || ''
    setSourcePsdPath(psd)
    setMode(psd ? 'save_as' : 'export_png')
    setLayerName(`Aritsia_${new Date().toTimeString().slice(0, 5).replace(':', '')}`)
    setNameTemplate('')
    setRoleName('')
    setPartName('')
    setPlacement(selectionBbox ? 'selection_bbox' : 'fit_canvas')
    setInsertPosition('top')
    setTargetGroupId('')
    setTargetLayerId('')
    setBlendMode('normal')
    setClipping(false)
    setOpacity(100)
    setShowBackups(false)
    setConfirmOverwrite(false)
    setDonePath(null)
    setLastBackupPath(null)
    setError(null)
  }, [open, item, defaultPsdPath])

  // F01: Inspect target PSD structure & available timestamped backups automatically
  useEffect(() => {
    if (!open || !sourcePsdPath || mode === 'export_png') {
      setPsdMeta(null)
      setBackups([])
      return
    }
    let cancelled = false
    window.aritsia.art
      .inspectFile(sourcePsdPath)
      .then((att) => {
        if (!cancelled && att.psdInfo) setPsdMeta(att.psdInfo)
      })
      .catch(() => {
        if (!cancelled) setPsdMeta(null)
      })
    window.aritsia.art.listPsdBackups?.({ sourcePsdPath }).then((list) => {
      if (!cancelled) setBackups(list || [])
    }).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, sourcePsdPath, mode])

  if (!open || !item || !image) return null

  const handleChoosePsd = async () => {
    const picked = await window.aritsia.dialog.pickPsdFile(primaryFolder)
    if (picked) {
      setSourcePsdPath(picked)
      setError(null)
    }
  }

  const handleRestoreBackup = async (backupPath: string) => {
    if (!sourcePsdPath || !window.aritsia.art.restorePsdBackup) return
    setRestoring(true)
    setError(null)
    try {
      await window.aritsia.art.restorePsdBackup({ backupPath, targetPsdPath: sourcePsdPath })
      showToast(
        locale === 'zh_CN' ? '已成功从备份恢复 PSD 文件' : 'PSD restored from backup'
      )
      const list = await window.aritsia.art.listPsdBackups?.({ sourcePsdPath })
      if (list) setBackups(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRestoring(false)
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
          suggestedName: `aritsia_${Date.now()}.png`,
          model: item.model,
          prompt: item.content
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
        opacity: Math.round((opacity / 100) * 255),
        targetGroupId: targetGroupId || undefined,
        targetLayerId: targetLayerId || undefined,
        insertPosition,
        blendMode,
        clipping: clipping || insertPosition === 'clipping_mask',
        nameTemplate: nameTemplate.trim() || undefined,
        roleName: roleName.trim() || undefined,
        partName: partName.trim() || undefined,
        expectedMtimeMs: mode === 'overwrite' ? psdMeta?.mtimeMs : undefined
      })

      if (!res.canceled && res.outputPath) {
        setDonePath(res.outputPath)
        setLastBackupPath(res.backupPath || null)
        await recordMergeOnItem(sessionId, item.id, {
          mode,
          outputPath: res.outputPath
        })
        showToast(t(locale, 'mergeSuccess', { path: res.outputPath }))
        if (window.aritsia.art.listPsdBackups) {
          const list = await window.aritsia.art.listPsdBackups({ sourcePsdPath })
          setBackups(list || [])
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/72 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[660px] max-h-[90vh] overflow-y-auto rounded-2xl bg-[#111216] border border-white/[0.11] shadow-panel p-5 animate-ag-fade-up">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2 text-white">
            <Layers className="w-4 h-4 text-ag-secondary" />
            <h3 className="text-[16.5px] font-medium">{t(locale, 'mergeTitle')}</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06]"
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

            {/* F01: Precise Insertion Position, Target Group/Layer, Blend Mode & Clipping Mask */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] text-ag-secondary mb-1.5">
                  {locale === 'zh_CN' ? '插入位置' : 'Insert Position'}
                </label>
                <select
                  value={insertPosition}
                  onChange={(e) => {
                    const pos = e.target.value as InsertPosition
                    setInsertPosition(pos)
                    if (pos === 'clipping_mask') setClipping(true)
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white focus:outline-none focus:border-ag-accent/60"
                >
                  <option value="top">{locale === 'zh_CN' ? '顶层 / 目标组顶部' : 'Top of Document / Group'}</option>
                  <option value="above_layer">{locale === 'zh_CN' ? '指定图层上方' : 'Above Target Layer'}</option>
                  <option value="below_layer">{locale === 'zh_CN' ? '指定图层下方' : 'Below Target Layer'}</option>
                  <option value="replace_layer">{locale === 'zh_CN' ? '替换目标图层' : 'Replace Target Layer'}</option>
                  <option value="clipping_mask">{locale === 'zh_CN' ? '剪贴蒙版（附着于目标图层）' : 'Clipping Mask onto Layer'}</option>
                </select>
              </div>

              <div>
                <label className="block text-[12px] text-ag-secondary mb-1.5">
                  {locale === 'zh_CN' ? '混合模式' : 'Blend Mode'}
                </label>
                <select
                  value={blendMode}
                  onChange={(e) => setBlendMode(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white focus:outline-none focus:border-ag-accent/60"
                >
                  {BLEND_MODES.map((bm) => (
                    <option key={bm.id} value={bm.id}>
                      {bm.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {flatNodes.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {insertPosition === 'top' && groupNodes.length > 0 && (
                  <div>
                    <label className="block text-[12px] text-ag-secondary mb-1.5">
                      {locale === 'zh_CN' ? '目标图层组（可选）' : 'Target Group (Optional)'}
                    </label>
                    <select
                      value={targetGroupId}
                      onChange={(e) => setTargetGroupId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white focus:outline-none focus:border-ag-accent/60"
                    >
                      <option value="">{locale === 'zh_CN' ? '根目录顶层' : 'Root Top Level'}</option>
                      {groupNodes.map((g) => (
                        <option key={g.id} value={g.id}>
                          {'　'.repeat(g.depth)}📁 {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {insertPosition !== 'top' && (
                  <div className="md:col-span-2">
                    <label className="block text-[12px] text-ag-secondary mb-1.5">
                      {locale === 'zh_CN' ? '锚点目标图层' : 'Anchor Target Layer'}
                    </label>
                    <select
                      value={targetLayerId}
                      onChange={(e) => setTargetLayerId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white focus:outline-none focus:border-ag-accent/60"
                    >
                      <option value="">{locale === 'zh_CN' ? '请选择图层...' : 'Select layer...'}</option>
                      {flatNodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {'　'.repeat(n.depth)}{n.isGroup ? '📁 ' : '▫ '}{n.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* Naming Template Helper */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <input
                type="text"
                value={nameTemplate}
                onChange={(e) => setNameTemplate(e.target.value)}
                placeholder={locale === 'zh_CN' ? '命名模板如 AI_{角色}_{部位}_{日期}' : 'Template e.g. AI_{role}_{part}_{date}'}
                className="px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[11.5px] text-white placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/60"
              />
              <input
                type="text"
                value={roleName}
                onChange={(e) => setRoleName(e.target.value)}
                placeholder={locale === 'zh_CN' ? '角色名 {角色}' : 'Role {role}'}
                className="px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[11.5px] text-white placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/60"
              />
              <input
                type="text"
                value={partName}
                onChange={(e) => setPartName(e.target.value)}
                placeholder={locale === 'zh_CN' ? '部位名 {部位}' : 'Part {part}'}
                className="px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[11.5px] text-white placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/60"
              />
            </div>

            <div className="flex items-center justify-between text-[12px] text-ag-secondary">
              <span>{locale === 'zh_CN' ? '设为剪贴蒙版 (Clipping Mask)' : 'Set as Clipping Mask'}</span>
              <ToggleSwitch
                size="sm"
                checked={clipping || insertPosition === 'clipping_mask'}
                onChange={setClipping}
              />
            </div>

            {/* PSD Metadata & Backup History Bar */}
            {psdMeta && (
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06] text-[11px] text-ag-muted">
                <span className="flex items-center gap-1.5 truncate">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    {psdMeta.width}×{psdMeta.height} · {psdMeta.colorMode} {psdMeta.depth}bit
                    {psdMeta.iccProfile ? ` · ${psdMeta.iccProfile}` : ''}
                    {psdMeta.isPsb ? ' · PSB' : ''}
                  </span>
                </span>
                {backups.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowBackups((v) => !v)}
                    className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-ag-secondary hover:text-white flex items-center gap-1 shrink-0"
                  >
                    <History className="w-3 h-3" />
                    <span>
                      {locale === 'zh_CN' ? `备份(${backups.length})` : `Backups (${backups.length})`}
                    </span>
                  </button>
                )}
              </div>
            )}

            {showBackups && backups.length > 0 && (
              <div className="space-y-1.5 p-2.5 rounded-lg bg-black/30 border border-white/[0.06] max-h-[120px] overflow-y-auto">
                {backups.map((b) => (
                  <div
                    key={b.path}
                    className="flex items-center justify-between gap-2 text-[11px] text-ag-secondary"
                  >
                    <span className="truncate" title={b.name}>
                      {b.name} · {(b.size / (1024 * 1024)).toFixed(1)} MB
                    </span>
                    <button
                      type="button"
                      disabled={restoring}
                      onClick={() => void handleRestoreBackup(b.path)}
                      className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 flex items-center gap-1 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{locale === 'zh_CN' ? '恢复' : 'Restore'}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {lastBackupPath && (
              <div className="text-[11px] text-emerald-300/80">
                {locale === 'zh_CN'
                  ? `已自动创建时间戳备份：${lastBackupPath.split(/[\\/]/).pop()}`
                  : `Automatic backup created: ${lastBackupPath.split(/[\\/]/).pop()}`}
              </div>
            )}

            <div>
              <div className="flex justify-between text-[12px] mb-1">
                <span className="text-ag-secondary">{t(locale, 'mergeOpacity')}</span>
                <span className="text-white">{opacity}%</span>
              </div>
              <RangeSlider
                min={5}
                max={100}
                value={opacity}
                onChange={setOpacity}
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
  )
}
