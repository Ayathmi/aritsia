import React, { useEffect, useRef, useState } from 'react'
import { MapPin, Circle, Square, Trash2, X, Check, Loader2 } from 'lucide-react'
import type { AttachmentItem, GeneratedImageItem } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'

interface AnnotationMarker {
  id: string
  index: number
  shape: 'circle' | 'rect'
  x: number
  y: number
  w: number
  h: number
  comment: string
}

interface ImageAnnotateModalProps {
  open: boolean
  image: GeneratedImageItem | null
  workspaceId: string
  sessionId: string
  onClose: () => void
  onSubmitFeedback: (payload: {
    feedbackText: string
    annotatedAttachment: AttachmentItem
    maskedAttachment?: AttachmentItem
  }) => void
}

/**
 * F04: Visual issue annotation modal on generated images.
 * Draw numbered circles/boxes, attach per-region comments, and synthesize
 * an annotated visual reference + inpaint mask + structured revision prompt.
 */
export const ImageAnnotateModal: React.FC<ImageAnnotateModalProps> = ({
  open,
  image,
  workspaceId,
  sessionId,
  onClose,
  onSubmitFeedback
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const showToast = useAppStore((s) => s.showToast)

  const [shape, setShape] = useState<'circle' | 'rect'>('circle')
  const [markers, setMarkers] = useState<AnnotationMarker[]>([])
  const [imgSize, setImgSize] = useState({ w: 512, h: 512 })
  const [submitting, setSubmitting] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const draggingRef = useRef(false)
  const startRef = useRef<{ x: number; y: number } | null>(null)
  const currentRef = useRef<{ x: number; y: number } | null>(null)

  const redraw = (liveBox?: { x: number; y: number; w: number; h: number }) => {
    const canvas = canvasRef.current
    const img = imgRef.current
    if (!canvas || !img) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

    const drawMarker = (
      m: { shape: 'circle' | 'rect'; x: number; y: number; w: number; h: number },
      idx?: number
    ) => {
      ctx.save()
      ctx.strokeStyle = '#f43f5e'
      ctx.fillStyle = 'rgba(244, 63, 94, 0.16)'
      ctx.lineWidth = Math.max(2.5, canvas.width / 260)
      if (m.shape === 'circle') {
        const cx = m.x + m.w / 2
        const cy = m.y + m.h / 2
        ctx.beginPath()
        ctx.ellipse(cx, cy, Math.max(4, Math.abs(m.w) / 2), Math.max(4, Math.abs(m.h) / 2), 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      } else {
        ctx.fillRect(m.x, m.y, m.w, m.h)
        ctx.strokeRect(m.x, m.y, m.w, m.h)
      }
      if (idx !== undefined) {
        const r = Math.max(12, canvas.width / 46)
        ctx.fillStyle = '#f43f5e'
        ctx.beginPath()
        ctx.arc(m.x, m.y, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.font = `bold ${Math.round(r * 1.15)}px sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(String(idx), m.x, m.y)
      }
      ctx.restore()
    }

    markers.forEach((m) => drawMarker(m, m.index))
    if (liveBox) drawMarker({ shape, ...liveBox })
  }

  useEffect(() => {
    if (!open || !image) return
    setMarkers([])
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      imgRef.current = img
      const w = img.naturalWidth || 512
      const h = img.naturalHeight || 512
      setImgSize({ w, h })
      if (canvasRef.current) {
        canvasRef.current.width = w
        canvasRef.current.height = h
      }
      redraw()
    }
    img.src = window.aritsia.toFileUrl(image.path)
  }, [open, image?.path])

  useEffect(() => {
    if (open) redraw()
  }, [open, markers, shape])

  if (!open || !image) return null

  const toCanvasPt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!
    const rect = c.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) / rect.width) * c.width,
      y: ((e.clientY - rect.top) / rect.height) * c.height
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = toCanvasPt(e)
    draggingRef.current = true
    startRef.current = pt
    currentRef.current = pt
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingRef.current || !startRef.current) return
    const pt = toCanvasPt(e)
    currentRef.current = pt
    const x = Math.min(startRef.current.x, pt.x)
    const y = Math.min(startRef.current.y, pt.y)
    const w = Math.abs(pt.x - startRef.current.x)
    const h = Math.abs(pt.y - startRef.current.y)
    redraw({ x, y, w, h })
  }

  const handlePointerUp = () => {
    if (!draggingRef.current || !startRef.current || !currentRef.current) return
    draggingRef.current = false
    const x = Math.min(startRef.current.x, currentRef.current.x)
    const y = Math.min(startRef.current.y, currentRef.current.y)
    const w = Math.max(24, Math.abs(currentRef.current.x - startRef.current.x))
    const h = Math.max(24, Math.abs(currentRef.current.y - startRef.current.y))
    setMarkers((prev) => [
      ...prev,
      {
        id: `mk_${Date.now()}_${prev.length}`,
        index: prev.length + 1,
        shape,
        x,
        y,
        w,
        h,
        comment: ''
      }
    ])
    startRef.current = null
    currentRef.current = null
  }

  const handleRemoveMarker = (id: string) => {
    setMarkers((prev) =>
      prev.filter((m) => m.id !== id).map((m, idx) => ({ ...m, index: idx + 1 }))
    )
  }

  const handleSubmit = async () => {
    if (markers.length === 0 || !canvasRef.current) {
      showToast(locale === 'zh_CN' ? '请先在图上圈出至少一处待修改区域' : 'Please draw at least one marker')
      return
    }
    setSubmitting(true)
    try {
      // 1. Stage annotated reference PNG
      const annotatedDataUrl = canvasRef.current.toDataURL('image/png')
      const staged = await window.aritsia.art.stageDataUrlPng({
        sessionId,
        dataUrl: annotatedDataUrl,
        suggestedName: `annotated_feedback_${Date.now()}.png`
      })
      const annotatedAtt: AttachmentItem = {
        id: `att_ann_${Date.now()}`,
        kind: 'image',
        name: `Annotated_Feedback.png`,
        path: staged.path,
        sourcePath: staged.path,
        mimeType: 'image/png',
        width: imgSize.w,
        height: imgSize.h
      }

      // 2. Synthesize binary alpha mask covering all markers for optional inpainting
      const maskCanvas = document.createElement('canvas')
      maskCanvas.width = imgSize.w
      maskCanvas.height = imgSize.h
      const mctx = maskCanvas.getContext('2d')!
      mctx.fillStyle = 'rgba(255,255,255,1)'
      for (const m of markers) {
        if (m.shape === 'circle') {
          mctx.beginPath()
          mctx.ellipse(m.x + m.w / 2, m.y + m.h / 2, m.w / 2, m.h / 2, 0, 0, Math.PI * 2)
          mctx.fill()
        } else {
          mctx.fillRect(m.x, m.y, m.w, m.h)
        }
      }
      const maskDataUrl = maskCanvas.toDataURL('image/png')
      let maskedAtt: AttachmentItem | undefined
      try {
        const extracted = await window.aritsia.art.extractSelection({
          workspaceId,
          sessionId,
          sourceImagePath: image.path,
          maskPngBase64: maskDataUrl,
          cropToSelection: false,
          featherPx: 4
        })
        maskedAtt = {
          id: `att_ann_mask_${Date.now()}`,
          kind: 'image',
          name: `Source_Masked.png`,
          path: image.path,
          sourcePath: image.path,
          mimeType: 'image/png',
          width: imgSize.w,
          height: imgSize.h,
          selection: { ...extracted, submissionMode: 'inpaint_mask' },
          selectionMaskDataUrl: maskDataUrl
        }
      } catch {
        // non-fatal
      }

      const lines = markers.map((m) => {
        const pctX = Math.round(((m.x + m.w / 2) / imgSize.w) * 100)
        const pctY = Math.round(((m.y + m.h / 2) / imgSize.h) * 100)
        const note = m.comment.trim() || (locale === 'zh_CN' ? '请修复此处细节' : 'Refine this area')
        return `#${m.index} (${pctX}%, ${pctY}%): ${note}`
      })
      const header =
        locale === 'zh_CN'
          ? '请根据标注图中的红色编号圈注，保持其余画面不变，按以下修改意见迭代优化：'
          : 'Based on the numbered red annotations on the image, keep untouched regions consistent and apply these revisions:'
      const feedbackText = `${header}\n${lines.join('\n')}`

      onSubmitFeedback({
        feedbackText,
        annotatedAttachment: annotatedAtt,
        maskedAttachment: maskedAtt
      })
      onClose()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[1040px] max-h-[90vh] rounded-2xl ag-dialog-surface border border-white/[0.11] shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-2 text-white">
            <MapPin className="w-4 h-4 text-rose-400" />
            <h3 className="text-[15px] font-medium">
              {locale === 'zh_CN' ? '视觉圈注反馈（闭环迭代）' : 'Visual Revision Annotation'}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShape('circle')}
              className={`px-2.5 py-1 rounded-lg text-[12px] flex items-center gap-1 ${
                shape === 'circle' ? 'bg-rose-500/20 text-rose-200 border border-rose-400/35' : 'text-ag-secondary hover:bg-white/[0.06]'
              }`}
            >
              <Circle className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '圈选' : 'Circle'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShape('rect')}
              className={`px-2.5 py-1 rounded-lg text-[12px] flex items-center gap-1 ${
                shape === 'rect' ? 'bg-rose-500/20 text-rose-200 border border-rose-400/35' : 'text-ag-secondary hover:bg-white/[0.06]'
              }`}
            >
              <Square className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '框选' : 'Box'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
          <div className="flex-1 ag-preview-surface p-4 flex items-center justify-center overflow-auto">
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              style={{ maxWidth: '100%', maxHeight: '66vh', touchAction: 'none' }}
              className="rounded-lg border border-white/[0.1] cursor-crosshair bg-checkerboard"
            />
          </div>

          <div className="w-full md:w-[300px] border-t md:border-t-0 md:border-l border-white/[0.07] ag-dialog-surface p-3.5 flex flex-col min-h-0">
            <div className="text-[12px] font-medium text-white mb-2">
              {locale === 'zh_CN'
                ? `批注列表 (${markers.length}) — 在左侧拖拽画圈`
                : `Markers (${markers.length}) — Drag on canvas`}
            </div>
            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
              {markers.length === 0 ? (
                <div className="text-[12px] text-ag-muted py-8 text-center">
                  {locale === 'zh_CN'
                    ? '在左侧图像上拖拽框选或圈出问题部位，系统将自动编号并合成修改建议与蒙版。'
                    : 'Drag on the image to circle problem regions. Aritsia will number them and generate a mask + revision prompt.'}
                </div>
              ) : (
                markers.map((m) => (
                  <div
                    key={m.id}
                    className="p-2.5 rounded-xl bg-ag-bg border border-ag-border space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-rose-300">
                        <span className="w-5 h-5 rounded-full bg-rose-500 text-white text-[11px] flex items-center justify-center">
                          {m.index}
                        </span>
                        <span>
                          {Math.round(m.w)}×{Math.round(m.h)} px
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveMarker(m.id)}
                        className="p-1 rounded text-ag-muted hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={m.comment}
                      onChange={(e) =>
                        setMarkers((prev) =>
                          prev.map((x) => (x.id === m.id ? { ...x, comment: e.target.value } : x))
                        )
                      }
                      placeholder={
                        locale === 'zh_CN' ? '输入此处修改意见（如：修正手指结构）' : 'Enter revision note...'
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white placeholder:text-ag-muted focus:outline-none focus:border-rose-400/60"
                    />
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="px-4 py-3 border-t border-white/[0.07] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.06]"
          >
            {locale === 'zh_CN' ? '取消' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={submitting || markers.length === 0}
            onClick={() => void handleSubmit()}
            className="px-5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[13px] hover:bg-white/90 disabled:opacity-40 flex items-center gap-1.5"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            <span>{locale === 'zh_CN' ? '填入输入框与蒙版' : 'Send to Composer & Mask'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
