import React, { useEffect, useRef, useState } from 'react'
import { Layers, FolderArchive, Plus, Play, Square, CheckCircle2, Loader2, ExternalLink, Trash2 } from 'lucide-react'
import type { AttachmentItem, GeneratedImageItem, GeminiLayerMode, RetryProgress, TimelineItem } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { t } from '@shared/i18n'
import { isMarkdownFile } from '@shared/models'
import { ChatDialog } from './ChatDialog'
import { RetryStatus } from './RetryStatus'
import { retryProgress } from '../../store/retry-progress'
import { GeneratedImageAlbum } from './GeneratedImageAlbum'
import { collectAlbum } from './image-album'
import { mergeLiveImages } from '../../store/live-images'

interface BatchArtModalProps {
  open: boolean
  workspaceId: string
  sessionId: string
  imageProviderId?: string
  imageModel: string
  imageSize: string
  imageQuality: 'auto' | 'low' | 'medium' | 'high'
  imageBackground: 'auto' | 'transparent' | 'opaque'
  geminiLayerMode?: GeminiLayerMode
  onClose: () => void
}

interface BatchItemState {
  id: string
  attachment: AttachmentItem
  status: 'pending' | 'running' | 'done' | 'error'
  outputPaths?: string[]
  received?: GeneratedImageItem[]
  prompt?: string
  retry?: RetryProgress
  error?: string
}

interface BatchRun {
  cancelled: boolean
  requestId: string | null
}

const BatchThumbnail = React.memo(function BatchThumbnail({ path, output, name }: { path: string; output?: string; name: string }) {
  const tile = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(tile.current!)
    return () => observer.disconnect()
  }, [])
  return <span ref={tile} className="size-10 shrink-0 overflow-hidden rounded-lg bg-checkerboard">
    {visible && <img src={output ? window.aritsia.toFileUrl(output, 'thumbnail') : window.aritsia.toFileUrl(path)}
      decoding="async" alt={name} className="size-full object-cover" />}
  </span>
})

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
  geminiLayerMode,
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
    if (paths.some(isMarkdownFile)) showToast(t(locale, 'markdownTextOnly'))
    for (const p of paths) {
      if (isMarkdownFile(p)) continue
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
      const pending = items.filter((item) => item.status !== 'done')
      let failed = 0
      for (const [index, current] of pending.entries()) {
        if (run.cancelled) break

        const updateItem = (patch: Partial<BatchItemState>) => {
          setItems((prev) => prev.map((it) => (it.id === current.id ? { ...it, ...patch } : it)))
        }
        let received: GeneratedImageItem[] = []
        const requestId = `batch_${crypto.randomUUID()}`
        run.requestId = requestId
        const prompt = promptTemplate.replace(/\{name\}/g, current.attachment.name.replace(/\.[^.]+$/, ''))
        updateItem({ status: 'running', error: undefined, received: undefined, prompt })
        const unsubscribe = window.aritsia.openai.onImageEvent((event) => {
          if (!run.cancelled && event.requestId === requestId && (event.type === 'retry' || event.type === 'partial_image')) {
            if (event.type === 'partial_image') received = mergeLiveImages(received, event)
            updateItem({ retry: retryProgress(event), received })
          }
        })

        try {
          const params = {
            model: imageModel, prompt, size: imageSize, quality: imageQuality,
            background: imageBackground, geminiLayerMode, n: 1, attachments: [current.attachment]
          }
          const res = await window.aritsia.openai.generateImage({
            requestId,
            workspaceId,
            sessionId,
            itemId: `batch_item_${current.id}`,
            providerId: imageProviderId,
            purpose: 'batch',
            batch: { index: index + 1, total: pending.length, failed },
            params
          })
          if (res.images?.length) {
            const outputPaths = res.images.filter((img) => !res.ok || img.receipt?.stage !== 'preview')
              .flatMap((image) => image.layeredSvgPath ? [image.path, image.layeredSvgPath] : [image.path])
            updateItem({ outputPaths, received: res.images.filter(image => outputPaths.includes(image.path)) })
            if (!res.ok || res.images.some((img) => img.receipt?.outcome)) {
              const session = useAppStore.getState().sessions.find((s) => s.id === sessionId)
              if (session) {
                const recovered: TimelineItem = {
                  id: 'batch_result_' + requestId, role: 'image_result', mode: 'image', model: imageModel,
                  content: prompt, imageParams: params, attachments: params.attachments, createdAt: Date.now(),
                  images: res.images, interrupted: res.error === 'ABORTED',
                  error: res.error === 'ABORTED' ? undefined : res.error
                }
                const next = { ...session, started: true, items: [...session.items, recovered] }
                useAppStore.setState((st) => ({ sessions: st.sessions.map((s) => s.id === sessionId ? next : s) }))
                void window.aritsia.session.save(next)
              }
            }
          }
          if (res.ok && res.images?.length) {
            updateItem({ status: 'done' })
          } else if (res.error === 'ABORTED' || run.cancelled) {
            run.cancelled = true
            updateItem({ status: 'pending' })
          } else {
            failed++
            updateItem({ status: 'error', error: res.error || 'Failed' })
          }
        } catch (err) {
          failed++
          updateItem(
            run.cancelled
              ? { status: 'pending' }
              : { status: 'error', error: err instanceof Error ? err.message : String(err) }
          )
        } finally {
          unsubscribe()
          updateItem({ retry: undefined })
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
    const completed = items.filter((i) => i.status === 'done')
    if (completed.length === 0 || !window.aritsia.history) return
    const res = await window.aritsia.history.archiveBatch({
      workspaceId,
      project: projectName,
      role: roleName,
      version: versionTag,
      template: archiveTemplate,
      items: completed.flatMap((c) => (c.outputPaths ?? []).map((imagePath) => ({
        imagePath, name: c.attachment.name, size: imageSize
      })))
    })
    setArchiveResultRoot(res.targetRoot)
    showToast(
      locale === 'zh_CN'
        ? `已归档 ${res.archived.length} 张资产至 ${res.targetRoot}`
        : `Archived ${res.archived.length} assets to ${res.targetRoot}`
    )
  }

  const doneCount = items.filter((i) => i.status === 'done').length
  const { entries } = collectAlbum(items.flatMap((item): TimelineItem[] => item.received?.length ? [{
    id: item.id, role: 'image_result', mode: 'image', model: imageModel, images: item.received,
    content: item.prompt ?? '', createdAt: item.received[0].receipt?.receivedAt ?? 0,
    attachments: [item.attachment], error: item.error
  }] : []))

  return (
    <ChatDialog
      icon={Layers}
      title={locale === 'zh_CN' ? '批处理出图与结构化归档' : 'Batch Art Pipeline & Archiver'}
      detail={[imageModel, imageSize, geminiLayerMode && t(locale, geminiLayerMode === 'raster' ? 'bgLayersPng' : 'bgLayersSvg')].filter(Boolean).join(' · ')}
      className="max-w-[820px]"
      onClose={handleClose}
    >
      <div className="min-h-24 flex-1 overflow-y-auto px-4 sm:px-6 pb-4 space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="batch-prompt-template" className="text-[13px] text-ag-secondary leading-relaxed block">
            {locale === 'zh_CN'
              ? '使用{name}指代任一文件，例如"帮我把{name}变高清"的意思是把每一个待处理文件都变高清'
              : 'Use {name} to refer to any file, e.g. "upscale {name}" means upscaling every queued file'}
          </label>
          <textarea
            rows={2}
            value={promptTemplate}
            onChange={(e) => setPromptTemplate(e.target.value)}
            id="batch-prompt-template"
            className="md-field w-full"
          />
        </div>

        <div className="flex items-center justify-between flex-wrap gap-2">
          <span className="text-sm font-medium text-ag-text">
            {locale === 'zh_CN'
              ? `待处理资产 (${doneCount}/${items.length})`
              : `Assets (${doneCount}/${items.length})`}
          </span>
          <button
            type="button"
            disabled={running}
            onClick={() => void handlePickFiles()}
            className="md-button md-tonal"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{locale === 'zh_CN' ? '添加图片素材' : 'Add Images'}</span>
          </button>
        </div>

        {entries.length > 0 && (
          <GeneratedImageAlbum entries={entries} workspaceId={workspaceId} locale={locale} />
        )}
        <div className="divide-y divide-ag-border max-h-[240px] overflow-y-auto">
          {items.map((it) => (
            <div
              key={it.id}
              className="py-2 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <BatchThumbnail path={it.attachment.path} output={it.outputPaths?.[0]} name={it.attachment.name} />
                <div className="min-w-0">
                  <div className="text-sm text-ag-text truncate">{it.attachment.name}</div>
                  {it.retry ? <RetryStatus locale={locale} retry={it.retry} /> : (
                    <div className={it.error ? 'text-xs text-ag-danger select-text [overflow-wrap:anywhere]' : 'text-[11px] text-ag-muted truncate'} title={it.outputPaths?.join('\n')}>
                      {it.status === 'done' ? it.outputPaths?.join(' · ') : it.error || it.status}
                    </div>
                  )}
                </div>
              </div>
              <div className="shrink-0 flex items-center gap-1.5">
                {it.status === 'running' && !it.retry && <Loader2 className="w-4 h-4 animate-spin text-ag-accent" />}
                {it.status === 'done' && <CheckCircle2 className="size-4 text-ag-success" />}
                {!running && (
                  <button
                    type="button"
                    onClick={() => handleRemoveItem(it.id)}
                    title={locale === 'zh_CN' ? '移除此素材' : 'Remove asset'}
                    aria-label={t(locale, 'delete') + ' ' + it.attachment.name}
                    className="md-icon-button md-danger md-compact"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Archive Template */}
        <div className="space-y-3">
          <div className="text-sm font-medium text-ag-text flex items-center gap-2">
            <FolderArchive className="size-4 text-ag-accent" />
            <span>{locale === 'zh_CN' ? '输出资产自动归档模板' : 'Structured Archive Template'}</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
            <input
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="{project}"
              className="md-field min-w-0"
            />
            <input
              value={roleName}
              onChange={(e) => setRoleName(e.target.value)}
              placeholder="{role}"
              className="md-field min-w-0"
            />
            <input
              value={versionTag}
              onChange={(e) => setVersionTag(e.target.value)}
              placeholder="{version}"
              className="md-field min-w-0"
            />
            <input
              value={archiveTemplate}
              onChange={(e) => setArchiveTemplate(e.target.value)}
              placeholder="{project}/{role}/{size}/{version}"
              className="md-field min-w-0"
            />
          </div>
          {archiveResultRoot && (
            <button
              type="button"
              onClick={() => window.aritsia.shell.revealPath(archiveResultRoot)}
              className="md-button max-w-full"
            >
              <ExternalLink className="w-3 h-3" />
              <span className="truncate">{archiveResultRoot}</span>
            </button>
          )}
        </div>
      </div>

      <div className="px-4 sm:px-6 py-3 border-t border-ag-border flex flex-wrap items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          disabled={doneCount === 0 || running}
          onClick={() => void handleArchiveOutputs()}
          className="md-button md-outlined"
        >
          <FolderArchive className="w-3.5 h-3.5" />
          <span>{locale === 'zh_CN' ? `一键归档 (${doneCount})` : `Archive (${doneCount})`}</span>
        </button>

        <div className="ml-auto flex items-center gap-2">
          {running ? (
            <button
              type="button"
              onClick={handleStop}
              disabled={stopping}
              className="md-button md-danger md-outlined"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{stopping ? (locale === 'zh_CN' ? '正在停止…' : 'Stopping…') : (locale === 'zh_CN' ? '停止' : 'Stop')}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={items.length === 0}
              onClick={() => void handleRunBatch()}
              className="md-button md-filled"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{locale === 'zh_CN' ? '开始批量生成' : 'Run Batch'}</span>
            </button>
          )}
        </div>
      </div>
    </ChatDialog>
  )
}
