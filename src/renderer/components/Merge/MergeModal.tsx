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
import { MenuSelect, type MenuOption } from '../ui/MenuSelect'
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
  { value: 'normal', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'soft_light', label: 'Soft Light' },
  { value: 'linear_dodge', label: 'Linear Dodge (Add)' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'color', label: 'Color' }
] as const

function psdLayerOptions(nodes: PsdLayerNode[]) {
  const options: Array<MenuOption & { isGroup: boolean }> = []

  function visit(node: PsdLayerNode, parentPath: string) {
    options.push({
      value: node.id,
      label: node.name,
      detail: parentPath,
      icon: node.isGroup ? <FolderOpen size={15} /> : <Layers size={15} />,
      isGroup: node.isGroup
    })
    const path = parentPath ? `${parentPath} / ${node.name}` : node.name
    node.children?.forEach((child) => visit(child, path))
  }

  nodes.forEach((node) => visit(node, ''))
  return options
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

  const layerOptions = useMemo(
    () => (psdMeta?.layers ? psdLayerOptions(psdMeta.layers) : []),
    [psdMeta]
  )
  const groupOptions = useMemo(() => layerOptions.filter((n) => n.isGroup), [layerOptions])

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
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3 sm:p-4">
      <div className="md-dialog w-full max-w-[660px] max-h-[90dvh] overflow-y-auto p-4 sm:p-6 animate-ag-fade-up">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2 text-ag-text">
            <Layers className="w-4 h-4 text-ag-secondary" />
            <h3 className="text-xl font-medium">{t(locale, 'mergeTitle')}</h3>
          </div>
          <button
            onClick={onClose}
            aria-label={t(locale, 'close')}
            className="md-icon-button shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-1 mb-4">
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
                icon: <FileWarning className="w-4 h-4 text-ag-warn" />
              },
              {
                id: 'export_png' as const,
                title: t(locale, 'mergeExportPng'),
                desc: t(locale, 'mergeExportPngDesc'),
                icon: <ImageDown className="w-4 h-4 text-ag-success" />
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
              aria-pressed={mode === opt.id}
              data-selected={mode === opt.id || undefined}
              className="ag-menu-item !items-start"
            >
              <span className="mt-0.5 shrink-0">{opt.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="font-medium text-ag-text">{opt.title}</span>
                <span className="ag-menu-detail">{opt.desc}</span>
              </span>
              {mode === opt.id && <CheckCircle2 className="ag-menu-check w-4 h-4 mt-0.5" />}
            </button>
          ))}
        </div>

        {/* PSD-specific Settings */}
        {mode !== 'export_png' && (
          <div className="space-y-3.5 pt-4 border-t border-ag-border mb-4">
            <div>
              <label className="block text-[13px] text-ag-secondary mb-1.5">
                {t(locale, 'mergeSourcePsd')}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={sourcePsdPath}
                  placeholder={t(locale, 'mergeNoPsdSelected')}
                  className="md-field min-w-0 flex-1 truncate"
                />
                <button
                  type="button"
                  onClick={handleChoosePsd}
                  className="md-button md-tonal shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{t(locale, 'mergeChoosePsd')}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[13px] text-ag-secondary mb-1.5">
                  {t(locale, 'mergeLayerName')}
                </label>
                <input
                  type="text"
                  value={layerName}
                  onChange={(e) => setLayerName(e.target.value)}
                  className="md-field w-full"
                />
              </div>

              <div className="min-w-0">
                <span className="block text-[13px] text-ag-secondary mb-1.5">
                  {t(locale, 'mergePlacement')}
                </span>
                <MenuSelect
                  label={t(locale, 'mergePlacement')}
                  value={placement}
                  onChange={(value) => setPlacement(value as PlacementMode)}
                  options={[
                    { value: 'fit_canvas', label: t(locale, 'mergePlaceFit') },
                    ...(selectionBbox
                      ? [{ value: 'selection_bbox', label: t(locale, 'mergePlaceSelection') }]
                      : []),
                    { value: 'center', label: t(locale, 'mergePlaceCenter') },
                    { value: 'original', label: t(locale, 'mergePlaceOriginal') }
                  ]}
                />
              </div>
            </div>

            {/* F01: Precise Insertion Position, Target Group/Layer, Blend Mode & Clipping Mask */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="min-w-0">
                <span className="block text-[13px] text-ag-secondary mb-1.5">
                  {locale === 'zh_CN' ? '插入位置' : 'Insert Position'}
                </span>
                <MenuSelect
                  label={locale === 'zh_CN' ? '插入位置' : 'Insert Position'}
                  value={insertPosition}
                  onChange={(value) => {
                    setInsertPosition(value as InsertPosition)
                    if (value === 'clipping_mask') setClipping(true)
                  }}
                  options={[
                    { value: 'top', label: locale === 'zh_CN' ? '顶层 / 目标组顶部' : 'Top of Document / Group' },
                    { value: 'above_layer', label: locale === 'zh_CN' ? '指定图层上方' : 'Above Target Layer' },
                    { value: 'below_layer', label: locale === 'zh_CN' ? '指定图层下方' : 'Below Target Layer' },
                    { value: 'replace_layer', label: locale === 'zh_CN' ? '替换目标图层' : 'Replace Target Layer' },
                    { value: 'clipping_mask', label: locale === 'zh_CN' ? '剪贴蒙版（附着于目标图层）' : 'Clipping Mask onto Layer' }
                  ]}
                />
              </div>

              <div className="min-w-0">
                <span className="block text-[13px] text-ag-secondary mb-1.5">
                  {locale === 'zh_CN' ? '混合模式' : 'Blend Mode'}
                </span>
                <MenuSelect
                  label={locale === 'zh_CN' ? '混合模式' : 'Blend Mode'}
                  value={blendMode}
                  onChange={setBlendMode}
                  options={BLEND_MODES}
                />
              </div>
            </div>

            {layerOptions.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {insertPosition === 'top' && groupOptions.length > 0 && (
                  <div className="min-w-0">
                    <span className="block text-[13px] text-ag-secondary mb-1.5">
                      {locale === 'zh_CN' ? '目标图层组（可选）' : 'Target Group (Optional)'}
                    </span>
                    <MenuSelect
                      label={locale === 'zh_CN' ? '目标图层组（可选）' : 'Target Group (Optional)'}
                      value={targetGroupId}
                      onChange={setTargetGroupId}
                      options={[
                        { value: '', label: locale === 'zh_CN' ? '根目录顶层' : 'Root Top Level' },
                        ...groupOptions
                      ]}
                    />
                  </div>
                )}

                {insertPosition !== 'top' && (
                  <div className="min-w-0 md:col-span-2">
                    <span className="block text-[13px] text-ag-secondary mb-1.5">
                      {locale === 'zh_CN' ? '锚点目标图层' : 'Anchor Target Layer'}
                    </span>
                    <MenuSelect
                      label={locale === 'zh_CN' ? '锚点目标图层' : 'Anchor Target Layer'}
                      value={targetLayerId}
                      onChange={setTargetLayerId}
                      options={[
                        { value: '', label: locale === 'zh_CN' ? '请选择图层…' : 'Select layer…' },
                        ...layerOptions
                      ]}
                    />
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
                className="md-field w-full"
              />
              <input
                type="text"
                value={roleName}
                onChange={(e) => setRoleName(e.target.value)}
                placeholder={locale === 'zh_CN' ? '角色名 {角色}' : 'Role {role}'}
                className="md-field w-full"
              />
              <input
                type="text"
                value={partName}
                onChange={(e) => setPartName(e.target.value)}
                placeholder={locale === 'zh_CN' ? '部位名 {部位}' : 'Part {part}'}
                className="md-field w-full"
              />
            </div>

            <div className="flex items-center justify-between text-[12px] text-ag-secondary">
              <span>{locale === 'zh_CN' ? '设为剪贴蒙版 (Clipping Mask)' : 'Set as Clipping Mask'}</span>
              <ToggleSwitch
                size="sm"
                ariaLabel={locale === 'zh_CN' ? '设为剪贴蒙版' : 'Set as Clipping Mask'}
                checked={clipping || insertPosition === 'clipping_mask'}
                onChange={setClipping}
              />
            </div>

            {/* PSD Metadata & Backup History Bar */}
            {psdMeta && (
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-ag-border text-xs text-ag-secondary">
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
                    aria-expanded={showBackups}
                    className="md-chip shrink-0"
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
              <div className="space-y-1.5 max-h-[140px] overflow-y-auto">
                {backups.map((b) => (
                  <div
                    key={b.path}
                    className="flex items-center justify-between gap-2 text-xs text-ag-secondary"
                  >
                    <span className="truncate" title={b.name}>
                      {b.name} · {(b.size / (1024 * 1024)).toFixed(1)} MB
                    </span>
                    <button
                      type="button"
                      disabled={restoring}
                      onClick={() => void handleRestoreBackup(b.path)}
                      className="md-button md-compact shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{locale === 'zh_CN' ? '恢复' : 'Restore'}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {lastBackupPath && (
              <div className="text-xs text-ag-success [overflow-wrap:anywhere]">
                {locale === 'zh_CN'
                  ? `已自动创建时间戳备份：${lastBackupPath.split(/[\\/]/).pop()}`
                  : `Automatic backup created: ${lastBackupPath.split(/[\\/]/).pop()}`}
              </div>
            )}

            <div>
              <div className="flex justify-between text-[12px] mb-1">
                <span className="text-ag-secondary">{t(locale, 'mergeOpacity')}</span>
                <span className="text-ag-text">{opacity}%</span>
              </div>
              <RangeSlider
                min={5}
                max={100}
                value={opacity}
                onChange={setOpacity}
              />
            </div>

            {mode === 'overwrite' && confirmOverwrite && (
              <div className="p-3 rounded-xl bg-ag-surface text-sm text-ag-warn">
                {t(locale, 'mergeOverwriteConfirm')}
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="mb-4 text-sm text-ag-danger [overflow-wrap:anywhere]">
            {error}
          </div>
        )}

        {donePath && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm text-ag-success">
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="truncate">{donePath}</span>
            </div>
            <button
              type="button"
              onClick={() => window.aritsia.shell.revealPath(donePath)}
              className="md-button md-compact shrink-0"
            >
              <ExternalLink className="w-3 h-3" />
              <span>{t(locale, 'revealInExplorer')}</span>
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="md-button"
          >
            {t(locale, 'close')}
          </button>
          <button
            type="button"
            disabled={working}
            onClick={handleExecute}
            className={mode === 'overwrite' && confirmOverwrite ? 'md-button md-danger md-outlined' : 'md-button md-filled'}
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
