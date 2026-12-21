import React, { useEffect, useRef, useState } from 'react'
import { Layers, FolderArchive, Plus, Play, Square, X, CheckCircle2, Loader2, ExternalLink, Trash2 } from 'lucide-react'
import type { AttachmentItem } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'

interface BatchArtModalProps {
  open: boolean
  workspaceId: string
  sessionId: string
  imageProviderId?: string
  imageModel: string
  imageSize: string
  imageQuality: 'auto' | 'low' | 'medium' | 'high'
  imageBackground: 'auto' | 'transparent' | 'opaque'
  onClose: () => void
}

interface BatchItemState {
  id: string
  attachment: AttachmentItem
  status: 'pending' | 'running' | 'done' | 'error'
  outputPath?: string
  error?: string
}

interface BatchRun {
  cancelled: boolean
  requestId: string | null
}

function stopBatch(run: BatchRun | null): void {
  if (!run || run.cancelled) return
  run.cancelled = true
  if (run.requestId) void window.aritsia.openai.abort(run.requestId).catch(() => {})
}

/**
 * F06: Batch Art Pipeline Modal — pick multiple source images/layers,
 * apply a unified prompt template (`{name}`), run sequential generation with cancel,
 * and archive outputs into `{project}/{role}/{size}/{version}` folder structure.
 */
export const BatchArtModal: React.FC<BatchArtModalProps> = ({
  open,
  workspaceId,
  sessionId,
  imageProviderId,
  imageModel,
  imageSize,
  imageQuality,
  imageBackground,
  onClose
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const showToast = useAppStore((s) => s.showToast)

  const [items, setItems] = useState<BatchItemState[]>([])
  const [promptTemplate, setPromptTemplate] = useState(
    locale === 'zh_CN'
      ? '保持角色主体比例与配色，对 {name} 进行高精度游戏立绘精修，干净边缘'
      : 'Refine {name} as high-detail game art keeping original silhouette and palette'
  )
  const [projectName, setProjectName] = useState('GameArt')
  const [roleName, setRoleName] = useState('Hero')
  const [versionTag, setVersionTag] = useState('v1')
  const [archiveTemplate, setArchiveTemplate] = useState('{project}/{role}/{size}/{version}')
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [archiveResultRoot, setArchiveResultRoot] = useState<string | null>(null)
  const activeRun = useRef<BatchRun | null>(null)

  useEffect(() => () => stopBatch(activeRun.current), [])

  const handleStop = () => {
    setStopping(true)
    stopBatch(activeRun.current)
  }

  const handleClose = () => {
    if (activeRun.current) handleStop()
    onClose()
  }

  useAndroidBackHandler(open, handleClose)

  if (!open) return null

  const handleRemoveItem = (id: string) => {
    if (running) return
    setItems((prev) => prev.filter((it) => it.id !== id))
  }

  const handlePickFiles = async () => {
    const paths = await window.aritsia.dialog.pickArtFiles()
    if (!paths || paths.length === 0) return
    const next: BatchItemState[] = []
    for (const p of paths) {
      try {
        const att = await window.aritsia.art.inspectFile(p)
        if (att.kind === 'image' || att.kind === 'psd_layer' || att.kind === 'gif_frame') {
          next.push({ id: `bi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, attachment: att, status: 'pending' })
        }
      } catch {
        // skip unsupported
      }
    }
    setItems((prev) => [...prev, ...next])
  }

  const handleRunBatch = async () => {
    if (items.length === 0 || activeRun.current) return
    const run: BatchRun = { cancelled: false, requestId: null }
    activeRun.current = run
    setRunning(true)
    try {
      for (const current of items) {
        if (run.cancelled) break
        if (current.status === 'done') continue

        const updateItem = (patch: Partial<BatchItemState>) => {
          setItems((prev) => prev.map((it) => (it.id === current.id ? { ...it, ...patch } : it)))
        }
        updateItem({ status: 'running', error: undefined })
        const requestId = `batch_${crypto.randomUUID()}`
        run.requestId = requestId
        const prompt = promptTemplate.replace(/\{name\}/g, current.attachment.name.replace(/\.[^.]+$/, ''))

        try {
          const res = await window.aritsia.openai.generateImage({
            requestId,
            workspaceId,
            sessionId,
            itemId: `batch_item_${current.id}`,
            providerId: imageProviderId,
            purpose: 'batch',
            params: {
              model: imageModel,
              prompt,
              size: imageSize,
              quality: imageQuality,
              background: imageBackground,
              n: 1,
              attachments: [current.attachment]
            }
          })
          if (res.ok && res.images?.[0]?.path) {
            updateItem({ status: 'done', outputPath: res.images[0].path })
          } else if (res.error === 'ABORTED' || run.cancelled) {
            run.cancelled = true
            updateItem({ status: 'pending' })
          } else {
            updateItem({ status: 'error', error: res.error || 'Failed' })
          }
        } catch (err) {
          updateItem(
            run.cancelled
              ? { status: 'pending' }
              : { status: 'error', error: err instanceof Error ? err.message : String(err) }
          )
        } finally {
          run.requestId = null
        }
      }
    } finally {
      activeRun.current = null
      setRunning(false)
      setStopping(false)
    }
  }

  const handleArchiveOutputs = async () => {
    const completed = items.filter((i) => i.status === 'done' && i.outputPath)
    if (completed.length === 0 || !window.aritsia.history) return
    const res = await window.aritsia.history.archiveBatch({
      workspaceId,
      project: projectName,
      role: roleName,
      version: versionTag,
      template: archiveTemplate,
      items: completed.map((c) => ({
        imagePath: c.outputPath!,
        name: c.attachment.name,
        size: imageSize
      }))
    })
    setArchiveResultRoot(res.targetRoot)
    showToast(
      locale === 'zh_CN'
        ? `已归档 ${res.archived.length} 张资产至 ${res.targetRoot}`
        : `Archived ${res.archived.length} assets to ${res.targetRoot}`
    )
  }

  const doneCount = items.filter((i) => i.status === 'done').length

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[820px] max-h-[88vh] rounded-2xl ag-dialog-surface border border-white/[0.11] shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-2 text-white">
            <Layers className="w-4 h-4 text-ag-accent" />
            <h3 className="text-[15px] font-medium">
              {locale === 'zh_CN' ? '批处理出图与结构化归档' : 'Batch Art Pipeline & Archiver'}
            </h3>
            <span className="text-[11.5px] text-ag-muted">· {imageModel} ({imageSize})</span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="space-y-1.5">
            <label className="text-[12px] text-ag-secondary leading-relaxed block">
              {locale === 'zh_CN'
                ? '使用{name}指代任一文件，例如"帮我把{name}变高清"的意思是把每一个待处理文件都变高清'
                : 'Use {name} to refer to any file, e.g. "upscale {name}" means upscaling every queued file'}
            </label>
            <textarea
              rows={2}
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-ag-bg border border-ag-border text-[12.5px] text-white"
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-[12px] text-ag-secondary">
              {locale === 'zh_CN'
                ? `待处理资产 (${doneCount}/${items.length})`
                : `Assets (${doneCount}/${items.length})`}
            </span>
            <button
              type="button"
              disabled={running}
              onClick={() => void handlePickFiles()}
              className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[12px] text-white flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '添加图片素材' : 'Add Images'}</span>
            </button>
          </div>

          <div className="space-y-2 max-h-[240px] overflow-y-auto">
            {items.map((it) => (
              <div
                key={it.id}
                className="p-2.5 rounded-xl bg-ag-bg border border-ag-border flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={window.aritsia.toFileUrl(it.outputPath || it.attachment.path)}
                    alt={it.attachment.name}
                    className="w-10 h-10 rounded-lg object-cover bg-checkerboard shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-[12.5px] text-white truncate">{it.attachment.name}</div>
                    <div className="text-[11px] text-ag-muted truncate">
                      {it.status === 'done'
                        ? it.outputPath
                        : it.error || it.status}
                    </div>
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-1.5">
                  {it.status === 'running' && <Loader2 className="w-4 h-4 animate-spin text-ag-accent" />}
                  {it.status === 'done' && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                  {!running && (
                    <button
                      type="button"
                      onClick={() => handleRemoveItem(it.id)}
                      title={locale === 'zh_CN' ? '移除此素材' : 'Remove asset'}
                      className="p-1.5 rounded-lg text-ag-muted hover:text-red-400 hover:bg-red-500/10 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Archive Template */}
          <div className="p-3.5 rounded-xl bg-ag-bg/75 border border-ag-border space-y-2.5">
            <div className="text-[12px] font-medium text-white flex items-center gap-1.5">
              <FolderArchive className="w-3.5 h-3.5 text-emerald-300" />
              <span>{locale === 'zh_CN' ? '输出资产自动归档模板' : 'Structured Archive Template'}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
              <input
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="{project}"
                className="px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-white"
              />
              <input
                value={roleName}
                onChange={(e) => setRoleName(e.target.value)}
                placeholder="{role}"
                className="px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-white"
              />
              <input
                value={versionTag}
                onChange={(e) => setVersionTag(e.target.value)}
                placeholder="{version}"
                className="px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-white"
              />
              <input
                value={archiveTemplate}
                onChange={(e) => setArchiveTemplate(e.target.value)}
                placeholder="{project}/{role}/{size}/{version}"
                className="px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-white"
              />
            </div>
            {archiveResultRoot && (
              <button
                type="button"
                onClick={() => window.aritsia.shell.revealPath(archiveResultRoot)}
                className="text-[11.5px] text-emerald-300 hover:underline flex items-center gap-1"
              >
                <ExternalLink className="w-3 h-3" />
                <span>{archiveResultRoot}</span>
              </button>
            )}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-white/[0.07] flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={doneCount === 0 || running}
            onClick={() => void handleArchiveOutputs()}
            className="px-3.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 text-[12.5px] disabled:opacity-40 flex items-center gap-1.5"
          >
            <FolderArchive className="w-3.5 h-3.5" />
            <span>{locale === 'zh_CN' ? `一键归档 (${doneCount})` : `Archive (${doneCount})`}</span>
          </button>

          <div className="flex items-center gap-2">
            {running ? (
              <button
                type="button"
                onClick={handleStop}
                disabled={stopping}
                className="px-4 py-1.5 rounded-full bg-rose-500/25 text-rose-200 text-[12.5px] flex items-center gap-1.5 disabled:opacity-50"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{stopping ? (locale === 'zh_CN' ? '正在停止…' : 'Stopping…') : (locale === 'zh_CN' ? '停止' : 'Stop')}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={items.length === 0}
                onClick={() => void handleRunBatch()}
                className="px-5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12.5px] disabled:opacity-40 flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>{locale === 'zh_CN' ? '开始批量生成' : 'Run Batch'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
