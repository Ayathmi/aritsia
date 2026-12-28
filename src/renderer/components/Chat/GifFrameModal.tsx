import React, { useEffect, useState } from 'react'
import { Film, Play, Pause, Download, Loader2, Check, Activity, Replace } from 'lucide-react'
import type { AttachmentItem, GifDisassembleResult } from '@shared/types'
import { t } from '@shared/i18n'
import { isMarkdownFile } from '@shared/models'
import { useAppStore } from '../../store/useAppStore'
import { MenuSelect } from '../ui/MenuSelect'
import { NumberInput } from '../ui/NumberInput'
import { RangeSlider } from '../ui/RangeSlider'
import { ChatDialog } from './ChatDialog'

interface GifFrameModalProps {
  open: boolean
  attachment: AttachmentItem | null
  workspaceId: string
  sessionId: string
  onClose: () => void
  onAttachFrames: (frames: AttachmentItem[]) => void
}

export const GifFrameModal: React.FC<GifFrameModalProps> = ({
  open,
  attachment,
  workspaceId,
  sessionId,
  onClose,
  onAttachFrames
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const showToast = useAppStore((s) => s.showToast)

  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<GifDisassembleResult | null>(null)
  const [selectedIdx, setSelectedIdx] = useState<Record<number, boolean>>({})
  const [playing, setPlaying] = useState(true)
  const [previewFrame, setPreviewFrame] = useState(0)
  const [outputFormat, setOutputFormat] = useState<'gif' | 'webp'>('gif')
  const [replaceMap, setReplaceMap] = useState<Record<number, string>>({})
  const [anomalies, setAnomalies] = useState<Record<number, number>>({})
  const [checkingContinuity, setCheckingContinuity] = useState(false)
  const [rangeStart, setRangeStart] = useState(1)
  const [rangeEnd, setRangeEnd] = useState(1)

  useEffect(() => {
    if (!open || !attachment) return
    setLoading(true)
    setData(null)
    setSelectedIdx({})
    setPreviewFrame(0)
    window.aritsia.art
      .disassembleGif({
        workspaceId,
        sessionId,
        gifPath: attachment.sourcePath
      })
      .then((res) => {
        setData(res)
        setReplaceMap({})
        setAnomalies({})
        setRangeStart(1)
        setRangeEnd(res.frames.length || 1)
        if (res.frames.length > 0) {
          setSelectedIdx({ 0: true })
        }
      })
      .catch((err) => showToast(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false))
  }, [open, attachment, workspaceId, sessionId, showToast])

  useEffect(() => {
    if (!open || !playing || !data || data.frames.length <= 1) return
    const dur = Math.max(30, data.frames[previewFrame]?.duration || 100)
    const timer = setTimeout(() => {
      setPreviewFrame((i) => (i + 1) % data.frames.length)
    }, dur)
    return () => clearTimeout(timer)
  }, [open, playing, data, previewFrame])

  if (!open || !attachment) return null

  const chosenFrames = (data?.frames || []).filter((f) => selectedIdx[f.index])

  const handleAttach = () => {
    if (!data || chosenFrames.length === 0) return
    const items: AttachmentItem[] = chosenFrames.map((f) => ({
      id: `att_gif_${Date.now()}_${f.index}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'gif_frame',
      name: `${attachment.name} [F${f.index + 1}].png`,
      path: f.path,
      sourcePath: attachment.sourcePath,
      mimeType: 'image/png',
      width: f.width,
      height: f.height,
      hasAlpha: true,
      gifFrameIndex: f.index
    }))
    onAttachFrames(items)
    onClose()
  }

  const handleReassemble = async () => {
    if (!data || chosenFrames.length === 0) return
    const effectivePaths = chosenFrames.map((f) => replaceMap[f.index] || f.path)
    const disposals = chosenFrames.map((f) => f.disposal ?? 2)
    const res = await window.aritsia.art.reassembleGif({
      workspaceId,
      framePaths: effectivePaths,
      durations: chosenFrames.map((f) => f.duration),
      loop: data.loop,
      outputFormat,
      disposals
    })
    if (res) {
      showToast(t(locale, 'mergeSuccess', { path: res.outputPath }))
    }
  }

  const handleReplaceFrame = async (frameIndex: number) => {
    const picked = await window.aritsia.dialog.pickArtFiles()
    if (picked && picked[0]) {
      if (isMarkdownFile(picked[0])) {
        showToast(t(locale, 'markdownTextOnly'))
        return
      }
      setReplaceMap((prev) => ({ ...prev, [frameIndex]: picked[0] }))
      showToast(
        locale === 'zh_CN'
          ? `已替换第 #${frameIndex + 1} 帧`
          : `Replaced frame #${frameIndex + 1}`
      )
    }
  }

  const handleCheckContinuity = async () => {
    if (!data || !window.aritsia.art.analyzeGifContinuity) return
    setCheckingContinuity(true)
    try {
      const paths = data.frames.map((f) => replaceMap[f.index] || f.path)
      const res = await window.aritsia.art.analyzeGifContinuity({ framePaths: paths })
      const map: Record<number, number> = {}
      for (const a of res.anomalies || []) {
        map[a.toIndex] = a.score
      }
      setAnomalies(map)
      showToast(
        locale === 'zh_CN'
          ? res.anomalies.length > 0
            ? `检测到 ${res.anomalies.length} 处帧间跳变`
            : '帧序列过渡平滑，未检测到明显跳变'
          : res.anomalies.length > 0
            ? `Detected ${res.anomalies.length} frame continuity jump(s)`
            : 'Frame continuity looks smooth'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setCheckingContinuity(false)
    }
  }

  const handleSelectRange = () => {
    if (!data) return
    const lo = Math.max(1, Math.min(rangeStart, rangeEnd)) - 1
    const hi = Math.min(data.frames.length, Math.max(rangeStart, rangeEnd)) - 1
    const next: Record<number, boolean> = {}
    for (let i = lo; i <= hi; i++) next[i] = true
    setSelectedIdx(next)
  }

  return (
    <ChatDialog
      icon={Film}
      title={t(locale, 'gifModalTitle')}
      detail={attachment.name}
      className="max-w-[840px]"
      onClose={onClose}
    >
      <div className="flex-1 min-h-24 overflow-y-auto px-4 pb-4 sm:px-6">
        {loading ? (
          <div className="py-20 flex flex-col items-center gap-3 text-ag-secondary">
            <Loader2 className="w-6 h-6 animate-spin text-ag-accent" />
            <span className="text-[13px]">{locale === 'zh_CN' ? '正在拆解 GIF…' : 'Disassembling GIF frames…'}</span>
          </div>
        ) : data ? (
          <div className="space-y-5">
            {/* Animated Preview Bar */}
            <div className="flex flex-wrap items-center gap-3 border-b border-ag-border pb-4 sm:gap-5">
              <div className="mx-auto w-24 h-24 sm:w-28 sm:h-28 rounded-lg bg-checkerboard border border-ag-border overflow-hidden flex items-center justify-center shrink-0">
                {data.frames[previewFrame] && (
                  <img
                    src={window.aritsia.toFileUrl(
                      replaceMap[data.frames[previewFrame].index] || data.frames[previewFrame].path
                    )}
                    alt={`Frame ${previewFrame + 1}`}
                    className="max-w-full max-h-full object-contain"
                  />
                )}
              </div>
              <div className="min-w-0 flex-[1_1_220px] space-y-2">
                <div className="text-[13.5px] font-medium text-ag-text">
                  {data.width}×{data.height} · {data.frameCount} {locale === 'zh_CN' ? '帧' : 'frames'}
                </div>
                <div className="text-[12px] text-ag-secondary">
                  {locale === 'zh_CN' ? `第 ${previewFrame + 1} 帧` : `Frame #${previewFrame + 1}`} ({data.frames[previewFrame]?.duration ?? 100} ms)
                </div>
                <div className="flex items-center gap-1 flex-wrap">
                  <button
                    onClick={() => setPlaying((p) => !p)}
                    className="ag-toolbar-action"
                  >
                    {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{locale === 'zh_CN' ? (playing ? '暂停' : '播放') : (playing ? 'Pause' : 'Play')}</span>
                  </button>
                  <button
                    onClick={() => {
                      const all: Record<number, boolean> = {}
                      data.frames.forEach((f) => (all[f.index] = true))
                      setSelectedIdx(all)
                    }}
                    className="ag-toolbar-action"
                  >
                    {locale === 'zh_CN' ? '全选' : 'Select All'}
                  </button>
                  <button
                    onClick={() => setSelectedIdx({})}
                    className="ag-toolbar-action"
                  >
                    {locale === 'zh_CN' ? '清除' : 'Clear'}
                  </button>
                  <button
                    onClick={() => void handleCheckContinuity()}
                    disabled={checkingContinuity}
                    className="ag-toolbar-action"
                  >
                    {checkingContinuity ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Activity className="w-3.5 h-3.5" />
                    )}
                    <span>{locale === 'zh_CN' ? '连续性检测' : 'Continuity'}</span>
                  </button>
                  <div className="flex flex-wrap items-center gap-1 text-[11.5px] text-ag-muted">
                    <NumberInput
                      min={1}
                      max={data.frames.length}
                      value={rangeStart}
                      ariaLabel={locale === 'zh_CN' ? '起始帧' : 'First frame'}
                      onChange={(value) => setRangeStart(value ?? 1)}
                      size="sm"
                      className="w-24"
                    />
                    <span>–</span>
                    <NumberInput
                      min={1}
                      max={data.frames.length}
                      value={rangeEnd}
                      ariaLabel={locale === 'zh_CN' ? '结束帧' : 'Last frame'}
                      onChange={(value) => setRangeEnd(value ?? 1)}
                      size="sm"
                      className="w-24"
                    />
                    <button
                      type="button"
                      onClick={handleSelectRange}
                      className="ag-toolbar-action"
                    >
                      {locale === 'zh_CN' ? '选范围' : 'Range'}
                    </button>
                  </div>
                </div>
                {/* Timeline scrubber */}
                {data.frames.length > 1 && (
                  <RangeSlider
                    min={0}
                    max={data.frames.length - 1}
                    value={previewFrame}
                    ariaLabel={locale === 'zh_CN' ? '预览帧' : 'Preview frame'}
                    onChange={(frame) => {
                      setPlaying(false)
                      setPreviewFrame(frame)
                    }}
                  />
                )}
              </div>
            </div>

            {/* Frames Grid */}
            <div className="grid grid-cols-2 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-3">
              {data.frames.map((frame) => {
                const checked = Boolean(selectedIdx[frame.index])
                return (
                  <div key={frame.index} className="group relative">
                    <button
                      type="button"
                      aria-pressed={checked}
                      onClick={() => {
                        setSelectedIdx((prev) => ({ ...prev, [frame.index]: !prev[frame.index] }))
                        setPreviewFrame(frame.index)
                      }}
                      className="w-full rounded-xl p-1.5 text-left hover:bg-ag-hover aria-pressed:bg-ag-active aria-pressed:ring-2 aria-pressed:ring-ag-accent"
                    >
                      <span className="flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-checkerboard">
                        <img
                          src={window.aritsia.toFileUrl(replaceMap[frame.index] || frame.path)}
                          alt={`Frame ${frame.index + 1}`}
                          className="max-w-full max-h-full object-contain"
                        />
                      </span>
                      <span className="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs">
                        <span className="text-ag-text font-medium">
                          #{frame.index + 1}
                          {replaceMap[frame.index] ? ' *' : ''}
                        </span>
                        <span className="text-ag-muted">{frame.duration}ms</span>
                      </span>
                      {anomalies[frame.index] !== undefined && (
                        <span className="mt-1 block text-xs text-ag-warn">
                          {locale === 'zh_CN' ? '跳变' : 'Jump'} {anomalies[frame.index]}
                        </span>
                      )}
                      {checked && (
                        <Check className="absolute top-2.5 right-2.5 size-6 rounded-full bg-[var(--md-primary)] p-1 text-[var(--md-on-primary)]" />
                      )}
                    </button>
                    <button
                      type="button"
                      title={locale === 'zh_CN' ? '局部替换此帧' : 'Replace this frame'}
                      onClick={() => void handleReplaceFrame(frame.index)}
                      className="md-icon-button md-compact md-tonal absolute top-2.5 left-2.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                    >
                      <Replace className="size-4" />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}
      </div>

      <div className="px-4 sm:px-6 py-3 border-t border-ag-border flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="shrink-0">
            <MenuSelect
              compact
              label={locale === 'zh_CN' ? '导出格式' : 'Export format'}
              value={outputFormat}
              onChange={(value) => setOutputFormat(value as 'gif' | 'webp')}
              options={[
                { value: 'gif', label: 'GIF' },
                { value: 'webp', label: 'WebP' }
              ]}
            />
          </div>
          <button
            onClick={handleReassemble}
            disabled={chosenFrames.length === 0}
            className="md-button md-tonal"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t(locale, 'gifReassembleBtn', { format: outputFormat === 'gif' ? 'GIF' : 'WebP' })}</span>
          </button>
        </div>

        <div className="ml-auto flex flex-wrap justify-end items-center gap-1 sm:gap-2.5">
          <button
            onClick={onClose}
            className="md-button"
          >
            {t(locale, 'cancel')}
          </button>
          <button
            onClick={handleAttach}
            disabled={chosenFrames.length === 0}
            className="md-button md-filled"
          >
            {t(locale, 'gifExtractFrames', { count: chosenFrames.length })}
          </button>
        </div>
      </div>
    </ChatDialog>
  )
}
