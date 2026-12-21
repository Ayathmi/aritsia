import React, { useEffect, useState } from 'react'
import { Film, Play, Pause, X, Download, Loader2, Check, Activity, Replace } from 'lucide-react'
import type { AttachmentItem, GifDisassembleResult } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { MenuSelect } from '../ui/MenuSelect'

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
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-[840px] max-h-[86vh] rounded-2xl bg-ag-surface border border-ag-borderStrong shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        <div className="px-4 py-3 border-b border-ag-border flex items-center justify-between shrink-0">
          <div className="flex min-w-0 items-center gap-2 text-ag-text">
            <Film className="w-4 h-4 shrink-0 text-ag-secondary" />
            <div className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
              <h3 className="text-[15.5px] font-medium">{t(locale, 'gifModalTitle')}</h3>
              <span className="min-w-0 truncate text-[12px] text-ag-muted" title={attachment.name}>
                {attachment.name}
              </span>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t(locale, 'close')}
            className="ag-toolbar-action shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 sm:p-5">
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
                      <input
                        type="number"
                        min={1}
                        max={data.frames.length}
                        value={rangeStart}
                        aria-label={locale === 'zh_CN' ? '起始帧' : 'First frame'}
                        onChange={(e) => setRangeStart(Number(e.target.value) || 1)}
                        className="w-12 px-1.5 py-1 rounded bg-ag-surface border border-ag-border text-white text-center"
                      />
                      <span>–</span>
                      <input
                        type="number"
                        min={1}
                        max={data.frames.length}
                        value={rangeEnd}
                        aria-label={locale === 'zh_CN' ? '结束帧' : 'Last frame'}
                        onChange={(e) => setRangeEnd(Number(e.target.value) || 1)}
                        className="w-12 px-1.5 py-1 rounded bg-ag-surface border border-ag-border text-white text-center"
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
                    <input
                      type="range"
                      min={0}
                      max={data.frames.length - 1}
                      value={previewFrame}
                      onChange={(e) => {
                        setPlaying(false)
                        setPreviewFrame(Number(e.target.value))
                      }}
                      className="w-full accent-ag-accent cursor-pointer"
                    />
                  )}
                </div>
              </div>

              {/* Frames Grid */}
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-3">
                {data.frames.map((frame) => {
                  const checked = Boolean(selectedIdx[frame.index])
                  return (
                    <button
                      key={frame.index}
                      type="button"
                      onClick={() => {
                        setSelectedIdx((prev) => ({ ...prev, [frame.index]: !prev[frame.index] }))
                        setPreviewFrame(frame.index)
                      }}
                      className={`group relative rounded-xl p-2 border text-left transition ${
                        checked
                          ? 'bg-ag-accent/12 dark:bg-ag-active border-ag-accent/55'
                          : 'bg-ag-bg/70 border-ag-border hover:border-ag-borderStrong'
                      }`}
                    >
                      <div className="aspect-square rounded-lg bg-checkerboard overflow-hidden flex items-center justify-center mb-1.5">
                        <img
                          src={window.aritsia.toFileUrl(replaceMap[frame.index] || frame.path)}
                          alt={`Frame ${frame.index + 1}`}
                          className="max-w-full max-h-full object-contain"
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-ag-text font-medium">
                          #{frame.index + 1}
                          {replaceMap[frame.index] ? ' *' : ''}
                        </span>
                        <span className="text-ag-muted">{frame.duration}ms</span>
                      </div>
                      {anomalies[frame.index] !== undefined && (
                        <div className="mt-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9.5px]">
                          {locale === 'zh_CN' ? '跳变' : 'Jump'} {anomalies[frame.index]}
                        </div>
                      )}
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleReplaceFrame(frame.index)
                        }}
                        className="absolute top-2.5 left-2.5 p-1 rounded bg-black/65 text-white/75 hover:text-white opacity-0 group-hover:opacity-100 transition"
                        title={locale === 'zh_CN' ? '局部替换此帧' : 'Replace this frame'}
                      >
                        <Replace className="w-3 h-3" />
                      </span>
                      {checked && (
                        <div className="absolute top-2.5 right-2.5 w-5 h-5 rounded-full bg-ag-accent text-[#0c0d10] flex items-center justify-center">
                          <Check className="w-3 h-3 stroke-[2.8]" />
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
        </div>

        <div className="px-4 py-2.5 border-t border-ag-border flex items-center justify-between gap-2 flex-wrap shrink-0">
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
              className="ag-toolbar-action"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t(locale, 'gifReassembleBtn', { format: outputFormat === 'gif' ? 'GIF' : 'WebP' })}</span>
            </button>
          </div>

          <div className="ml-auto flex flex-wrap justify-end items-center gap-1 sm:gap-2.5">
            <button
              onClick={onClose}
              className="ag-toolbar-action"
            >
              {t(locale, 'cancel')}
            </button>
            <button
              onClick={handleAttach}
              disabled={chosenFrames.length === 0}
              className="ag-primary-button px-2 sm:px-4 py-2 rounded-full font-medium text-[13px] disabled:opacity-40 transition"
            >
              {t(locale, 'gifExtractFrames', { count: chosenFrames.length })}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
