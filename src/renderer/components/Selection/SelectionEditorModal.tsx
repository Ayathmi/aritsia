import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Square,
  Circle,
  Lasso,
  Brush,
  Sparkles,
  Undo2,
  Redo2,
  Trash2,
  Contrast,
  ZoomIn,
  ZoomOut,
  X,
  Loader2,
  Activity,
  Maximize2,
  Eye,
  EyeOff,
  SlidersHorizontal,
  Check
} from 'lucide-react'
import type { AttachmentItem, SelectionExtractInfo } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { useAndroidPhoneLayout } from '../../utils/android-layout'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { RangeSlider } from '../ui/RangeSlider'

/** Crisp Photoshop/Procreate-style 18×18 boolean selection mode icons (no borders or text) */
const SelectionModeIcon: React.FC<{ mode: SelectionOpMode; className?: string }> = ({
  mode,
  className = 'w-[18px] h-[18px]'
}) => {
  if (mode === 'new') {
    return (
      <svg viewBox="0 0 20 20" fill="none" className={className}>
        <rect x="4" y="4" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="1.7" fill="currentColor" fillOpacity="0.22" />
      </svg>
    )
  }
  if (mode === 'add') {
    return (
      <svg viewBox="0 0 20 20" fill="none" className={className}>
        <rect x="3" y="3" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.28" />
        <rect x="8" y="8" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.28" />
      </svg>
    )
  }
  if (mode === 'subtract') {
    return (
      <svg viewBox="0 0 20 20" fill="none" className={className}>
        <rect x="3" y="3" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.3" />
        <rect x="8" y="8" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.2 1.6" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 20 20" fill="none" className={className}>
      <rect x="3" y="3" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.55" />
      <rect x="8" y="8" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.55" />
      <rect x="8" y="8" width="4" height="4" rx="0.6" fill="currentColor" />
    </svg>
  )
}

/** Procreate-style smooth vertical brush size rail slider */
const VerticalBrushSlider: React.FC<{
  min: number
  max: number
  value: number
  onChange: (v: number) => void
  onTip?: (v: number) => void
}> = ({ min, max, value, onChange, onTip }) => {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / Math.max(1, rect.height)))
    const next = Math.round(min + ratio * (max - min))
    onChange(next)
    onTip?.(next)
  }
  const pct = Math.max(0, Math.min(100, ((value - min) / Math.max(1, max - min)) * 100))

  return (
    <div
      ref={trackRef}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        updateFromClientY(e.clientY)
      }}
      onPointerMove={(e) => {
        if (e.buttons > 0 || e.pressure > 0) updateFromClientY(e.clientY)
      }}
      style={{ touchAction: 'none' }}
      className="relative w-9 h-[168px] flex items-center justify-center cursor-ns-resize select-none"
    >
      {/* Background pill rail */}
      <div className="w-2.5 h-full rounded-full bg-white/[0.12] overflow-hidden relative">
        <div
          style={{ height: `${pct}%` }}
          className="absolute bottom-0 left-0 right-0 rounded-full bg-sky-400/85 dark:bg-ag-accent transition-[height] duration-75"
        />
      </div>
      {/* Thumb indicator */}
      <div
        style={{ bottom: `calc(${pct}% - 9px)` }}
        className="absolute left-1/2 -translate-x-1/2 w-[18px] h-[18px] rounded-full bg-white shadow-[0_2px_8px_rgba(0,0,0,0.65)] pointer-events-none"
      />
    </div>
  )
}

type SelectionTool = 'rect' | 'ellipse' | 'lasso' | 'hard_brush' | 'soft_brush'
type SelectionOpMode = 'new' | 'add' | 'subtract' | 'intersect'

interface Point {
  x: number
  y: number
}

interface SelectionEditorModalProps {
  open: boolean
  attachment: AttachmentItem | null
  workspaceId: string
  sessionId: string
  onClose: () => void
  onSaveMaskDraft: (
    attachmentId: string,
    maskDataUrl: string | undefined,
    draftOptions: { submissionMode: 'extract' | 'inpaint_mask'; cropToSelection: boolean }
  ) => void
  onApplied: (
    attachmentId: string,
    selection: SelectionExtractInfo,
    maskDataUrl: string,
    draftOptions: { submissionMode: 'extract' | 'inpaint_mask'; cropToSelection: boolean }
  ) => void
}

function maskHasSelectedPixels(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return false
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 2) return true
  }
  return false
}

export const SelectionEditorModal: React.FC<SelectionEditorModalProps> = ({
  open,
  attachment,
  workspaceId,
  sessionId,
  onClose,
  onSaveMaskDraft,
  onApplied
}) => {
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const locale = settings?.locale ?? 'zh_CN'

  const [tool, setTool] = useState<SelectionTool>('soft_brush')
  const [opMode, setOpMode] = useState<SelectionOpMode>('new')
  const [brushSize, setBrushSize] = useState<number>(48)
  const [softHardness, setSoftHardness] = useState<number>(35)
  const [stabilizerEnabled, setStabilizerEnabled] = useState<boolean>(
    settings?.stabilizer.enabled ?? true
  )
  const [stabilizerStrength, setStabilizerStrength] = useState<number>(
    settings?.stabilizer.strength ?? 55
  )
  const [submissionMode, setSubmissionMode] = useState<'extract' | 'inpaint_mask'>('extract')
  const [cropToSelection, setCropToSelection] = useState<boolean>(true)
  const [featherPx, setFeatherPx] = useState<number>(0)
  const [expandPx, setExpandPx] = useState<number>(0)
  const [showMaskOverlay, setShowMaskOverlay] = useState<boolean>(true)
  const [editorMode, setEditorMode] = useState<'selection' | 'outpaint'>('selection')
  const [padLeft, setPadLeft] = useState<number>(0)
  const [padTop, setPadTop] = useState<number>(0)
  const [padRight, setPadRight] = useState<number>(256)
  const [padBottom, setPadBottom] = useState<number>(0)
  const [zoom, setZoom] = useState<number>(1)
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 512, h: 512 })
  const [applying, setApplying] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [floatingTip, setFloatingTip] = useState<string | null>(null)
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false)
  const tipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isAndroid = window.aritsia.platform === 'android'
  const isAndroidPhone = useAndroidPhoneLayout()
  const isAndroidPad = isAndroid && !isAndroidPhone

  const triggerFloatingTip = useCallback((label: string) => {
    setFloatingTip(label)
    if (tipTimerRef.current) clearTimeout(tipTimerRef.current)
    tipTimerRef.current = setTimeout(() => setFloatingTip(null), 1350)
  }, [])

  useEffect(() => () => {
    if (tipTimerRef.current) clearTimeout(tipTimerRef.current)
  }, [])

  // Canvases:
  // displayCanvasRef -> visible viewport
  // maskCanvasRef -> authoritative selection mask (full resolution)
  // strokeCanvasRef -> temporary stroke buffer used for 'new' and 'intersect' brush/shape operations
  // baseMaskRef -> snapshot of maskCanvas at pointerdown (for live 'new'/'intersect' brush preview)
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const strokeCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const baseMaskRef = useRef<HTMLCanvasElement | null>(null)
  const loadedImageRef = useRef<HTMLImageElement | null>(null)

  const drawingRef = useRef(false)
  const startPtRef = useRef<Point | null>(null)
  const currentPtRef = useRef<Point | null>(null)
  const smoothPtRef = useRef<Point | null>(null)
  const lassoPtsRef = useRef<Point[]>([])
  const undoStackRef = useRef<ImageData[]>([])
  const redoStackRef = useRef<ImageData[]>([])

  const syncUndoState = () => {
    setCanUndo(undoStackRef.current.length > 1)
    setCanRedo(redoStackRef.current.length > 0)
  }

  const pushSnapshot = useCallback(() => {
    const maskCanvas = maskCanvasRef.current
    if (!maskCanvas) return
    const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    const snap = ctx.getImageData(0, 0, maskCanvas.width, maskCanvas.height)
    undoStackRef.current.push(snap)
    if (undoStackRef.current.length > 25) undoStackRef.current.shift()
    redoStackRef.current = []
    syncUndoState()
  }, [])

  const redrawDisplay = useCallback(() => {
    const display = displayCanvasRef.current
    const maskCanvas = maskCanvasRef.current
    const img = loadedImageRef.current
    if (!display || !maskCanvas || !img) return

    const ctx = display.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, display.width, display.height)
    ctx.drawImage(img, 0, 0, display.width, display.height)

    // Compose tinted selection mask (toggleable via showMaskOverlay)
    if (showMaskOverlay) {
      const tintCanvas = document.createElement('canvas')
      tintCanvas.width = maskCanvas.width
      tintCanvas.height = maskCanvas.height
      const tctx = tintCanvas.getContext('2d')!
      tctx.drawImage(maskCanvas, 0, 0)
      tctx.globalCompositeOperation = 'source-in'
      tctx.fillStyle = 'rgba(138, 180, 248, 0.48)'
      tctx.fillRect(0, 0, tintCanvas.width, tintCanvas.height)
      ctx.drawImage(tintCanvas, 0, 0, display.width, display.height)
    }

    const s = startPtRef.current
    const c = currentPtRef.current

    if (drawingRef.current && s && c) {
      ctx.save()
      const strokeColor =
        opMode === 'subtract'
          ? '#f87171'
          : opMode === 'intersect'
            ? '#fbbf24'
            : '#a8c7fa'
      const fillColor =
        opMode === 'subtract'
          ? 'rgba(248, 113, 113, 0.22)'
          : opMode === 'intersect'
            ? 'rgba(251, 191, 36, 0.22)'
            : 'rgba(168, 199, 250, 0.22)'

      ctx.strokeStyle = strokeColor
      ctx.fillStyle = fillColor
      ctx.lineWidth = Math.max(1.5, 2 / zoom)
      ctx.setLineDash([6 / zoom, 4 / zoom])

      if (tool === 'rect') {
        const x = Math.min(s.x, c.x)
        const y = Math.min(s.y, c.y)
        const w = Math.abs(c.x - s.x)
        const h = Math.abs(c.y - s.y)
        ctx.fillRect(x, y, w, h)
        ctx.strokeRect(x, y, w, h)
      } else if (tool === 'ellipse') {
        const cx = (s.x + c.x) / 2
        const cy = (s.y + c.y) / 2
        const rx = Math.abs(c.x - s.x) / 2
        const ry = Math.abs(c.y - s.y) / 2
        ctx.beginPath()
        ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      } else if (tool === 'lasso' && lassoPtsRef.current.length > 1) {
        ctx.beginPath()
        const pts = lassoPtsRef.current
        ctx.moveTo(pts[0].x, pts[0].y)
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y)
        ctx.closePath()
        ctx.fill()
        ctx.stroke()
      } else if (
        (tool === 'hard_brush' || tool === 'soft_brush') &&
        stabilizerEnabled &&
        smoothPtRef.current
      ) {
        // Stabilizer tether line between real cursor (never interfered!) and stabilized stroke position
        ctx.setLineDash([])
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)'
        ctx.lineWidth = Math.max(1, 1.5 / zoom)
        ctx.beginPath()
        ctx.moveTo(smoothPtRef.current.x, smoothPtRef.current.y)
        ctx.lineTo(c.x, c.y)
        ctx.stroke()
      }
      ctx.restore()
    }

    if (c && (tool === 'hard_brush' || tool === 'soft_brush')) {
      ctx.save()
      ctx.strokeStyle =
        opMode === 'subtract'
          ? 'rgba(248,113,113,0.9)'
          : opMode === 'intersect'
            ? 'rgba(251,191,36,0.9)'
            : 'rgba(255,255,255,0.85)'
      ctx.lineWidth = Math.max(1, 1.5 / zoom)
      ctx.beginPath()
      ctx.arc(c.x, c.y, brushSize / 2, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
  }, [brushSize, opMode, showMaskOverlay, stabilizerEnabled, tool, zoom])

  // Load source image + restore any previously persisted selection mask (Item #36!)
  useEffect(() => {
    if (!open || !attachment) return
    setStabilizerEnabled(settings?.stabilizer.enabled ?? true)
    setStabilizerStrength(settings?.stabilizer.strength ?? 55)
    setSubmissionMode(
      attachment.selectionDraftOptions?.submissionMode ??
        attachment.selection?.submissionMode ??
        'extract'
    )
    setCropToSelection(attachment.selectionDraftOptions?.cropToSelection ?? true)

    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      loadedImageRef.current = img
      const w = img.naturalWidth || 512
      const h = img.naturalHeight || 512
      setImgSize({ w, h })

      const maxW = isAndroid ? Math.max(260, window.innerWidth - (isAndroidPad ? 110 : 32)) : 680
      const maxH = isAndroid ? Math.max(260, window.innerHeight - (isAndroidPad ? 130 : 210)) : 480
      const fitZoom = Math.min(1, maxW / w, maxH / h)
      setZoom(Number(Math.max(0.2, fitZoom).toFixed(2)))

      const display = displayCanvasRef.current
      if (display) {
        display.width = w
        display.height = h
      }

      const maskCanvas = document.createElement('canvas')
      maskCanvas.width = w
      maskCanvas.height = h
      maskCanvasRef.current = maskCanvas

      const strokeCanvas = document.createElement('canvas')
      strokeCanvas.width = w
      strokeCanvas.height = h
      strokeCanvasRef.current = strokeCanvas

      const baseMask = document.createElement('canvas')
      baseMask.width = w
      baseMask.height = h
      baseMaskRef.current = baseMask

      undoStackRef.current = []
      redoStackRef.current = []

      // Restore previous persisted selection mask so editing can resume seamlessly!
      if (attachment.selectionMaskDataUrl) {
        const prevMaskImg = new Image()
        prevMaskImg.onload = () => {
          maskCanvas.getContext('2d')!.drawImage(prevMaskImg, 0, 0, w, h)
          pushSnapshot()
          redrawDisplay()
        }
        prevMaskImg.onerror = () => {
          pushSnapshot()
          redrawDisplay()
        }
        prevMaskImg.src = attachment.selectionMaskDataUrl
      } else {
        pushSnapshot()
        redrawDisplay()
      }
    }
    img.src = window.aritsia.toFileUrl(attachment.path)
  }, [open, attachment?.id])

  useEffect(() => {
    if (open) redrawDisplay()
  }, [open, redrawDisplay])

  // Keyboard shortcuts: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z for multi-step Undo/Redo
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault()
        const maskCanvas = maskCanvasRef.current
        if (!maskCanvas || undoStackRef.current.length <= 1) return
        const current = undoStackRef.current.pop()!
        redoStackRef.current.push(current)
        const prev = undoStackRef.current[undoStackRef.current.length - 1]
        maskCanvas.getContext('2d')!.putImageData(prev, 0, 0)
        syncUndoState()
        redrawDisplay()
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault()
        const maskCanvas = maskCanvasRef.current
        if (!maskCanvas || redoStackRef.current.length === 0) return
        const next = redoStackRef.current.pop()!
        undoStackRef.current.push(next)
        maskCanvas.getContext('2d')!.putImageData(next, 0, 0)
        syncUndoState()
        redrawDisplay()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, redrawDisplay])

  // Item #36: Closing the editor preserves the current selection mask draft!
  // Kept strictly above early return so React Hooks order is always stable.
  const handleClosePreserveDraft = useCallback(() => {
    const maskCanvas = maskCanvasRef.current
    if (maskCanvas && attachment) {
      const hasPixels = maskHasSelectedPixels(maskCanvas)
      onSaveMaskDraft(
        attachment.id,
        hasPixels ? maskCanvas.toDataURL('image/png') : undefined,
        { submissionMode, cropToSelection }
      )
    }
    onClose()
  }, [attachment, cropToSelection, onClose, onSaveMaskDraft, submissionMode])

  useAndroidBackHandler(open && Boolean(attachment), handleClosePreserveDraft)
  useAndroidBackHandler(open && mobileSheetOpen, () => setMobileSheetOpen(false))

  if (!open || !attachment) return null

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = displayCanvasRef.current!
    const rect = canvas.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height
    }
  }

  const stampBrushOnto = (ctx: CanvasRenderingContext2D, x: number, y: number) => {
    const radius = Math.max(1, brushSize / 2)
    ctx.save()
    ctx.globalCompositeOperation = 'source-over'
    if (tool === 'hard_brush') {
      ctx.fillStyle = 'rgba(255, 255, 255, 1)'
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fill()
    } else {
      const hRatio = Math.max(0, Math.min(0.98, softHardness / 100))
      const grad = ctx.createRadialGradient(x, y, radius * hRatio, x, y, radius)
      grad.addColorStop(0, 'rgba(255, 255, 255, 1)')
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  /**
   * Combine baseMask + current strokeCanvas onto live maskCanvas using the 4 boolean selection modes:
   * - 'new':       mask = stroke
   * - 'add':       mask = base ∪ stroke
   * - 'subtract':  mask = base \ stroke
   * - 'intersect': mask = base ∩ stroke
   */
  const composeStrokeIntoMask = () => {
    const maskCanvas = maskCanvasRef.current
    const strokeCanvas = strokeCanvasRef.current
    const baseMask = baseMaskRef.current
    if (!maskCanvas || !strokeCanvas || !baseMask) return

    const mctx = maskCanvas.getContext('2d')!
    mctx.clearRect(0, 0, maskCanvas.width, maskCanvas.height)

    if (opMode === 'new') {
      mctx.globalCompositeOperation = 'source-over'
      mctx.drawImage(strokeCanvas, 0, 0)
    } else if (opMode === 'add') {
      mctx.globalCompositeOperation = 'source-over'
      mctx.drawImage(baseMask, 0, 0)
      mctx.drawImage(strokeCanvas, 0, 0)
    } else if (opMode === 'subtract') {
      mctx.globalCompositeOperation = 'source-over'
      mctx.drawImage(baseMask, 0, 0)
      mctx.globalCompositeOperation = 'destination-out'
      mctx.drawImage(strokeCanvas, 0, 0)
      mctx.globalCompositeOperation = 'source-over'
    } else if (opMode === 'intersect') {
      mctx.globalCompositeOperation = 'source-over'
      mctx.drawImage(baseMask, 0, 0)
      mctx.globalCompositeOperation = 'destination-in'
      mctx.drawImage(strokeCanvas, 0, 0)
      mctx.globalCompositeOperation = 'source-over'
    }
  }

  const paintBrushSegment = (from: Point, to: Point) => {
    const strokeCanvas = strokeCanvasRef.current
    if (!strokeCanvas) return
    const sctx = strokeCanvas.getContext('2d')!
    const dx = to.x - from.x
    const dy = to.y - from.y
    const dist = Math.hypot(dx, dy)
    const step = Math.max(1.5, brushSize * 0.14)
    const steps = Math.max(1, Math.ceil(dist / step))
    for (let i = 0; i <= steps; i++) {
      const u = i / steps
      stampBrushOnto(sctx, from.x + dx * u, from.y + dy * u)
    }
    composeStrokeIntoMask()
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = getCanvasPoint(e)
    drawingRef.current = true
    startPtRef.current = pt
    currentPtRef.current = pt

    // Snapshot current mask into baseMask and clear stroke buffer for clean 4-mode compositing
    const maskCanvas = maskCanvasRef.current
    const baseMask = baseMaskRef.current
    const strokeCanvas = strokeCanvasRef.current
    if (maskCanvas && baseMask && strokeCanvas) {
      const bctx = baseMask.getContext('2d')!
      bctx.clearRect(0, 0, baseMask.width, baseMask.height)
      bctx.drawImage(maskCanvas, 0, 0)
      strokeCanvas.getContext('2d')!.clearRect(0, 0, strokeCanvas.width, strokeCanvas.height)
    }

    if (tool === 'lasso') {
      lassoPtsRef.current = [pt]
    } else if (tool === 'hard_brush' || tool === 'soft_brush') {
      smoothPtRef.current = pt
      paintBrushSegment(pt, pt)
    }
    redrawDisplay()
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPoint(e)
    currentPtRef.current = pt

    if (!drawingRef.current) {
      redrawDisplay()
      return
    }

    if (tool === 'lasso') {
      // Lasso strictly does NOT apply brush stabilizer
      const last = lassoPtsRef.current[lassoPtsRef.current.length - 1]
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
        lassoPtsRef.current.push(pt)
      }
    } else if (tool === 'hard_brush' || tool === 'soft_brush') {
      const prev = smoothPtRef.current || pt
      let nextPt = pt
      if (stabilizerEnabled && stabilizerStrength > 0) {
        const alpha = Math.max(0.06, 1 - (stabilizerStrength / 100) * 0.9)
        nextPt = {
          x: prev.x + (pt.x - prev.x) * alpha,
          y: prev.y + (pt.y - prev.y) * alpha
        }
      }
      paintBrushSegment(prev, nextPt)
      smoothPtRef.current = nextPt
    }
    redrawDisplay()
  }

  const handlePointerUp = () => {
    if (!drawingRef.current) return
    drawingRef.current = false

    const strokeCanvas = strokeCanvasRef.current
    const s = startPtRef.current
    const c = currentPtRef.current

    if (strokeCanvas && s && c && (tool === 'rect' || tool === 'ellipse' || tool === 'lasso')) {
      const sctx = strokeCanvas.getContext('2d')!
      sctx.clearRect(0, 0, strokeCanvas.width, strokeCanvas.height)
      sctx.fillStyle = 'rgba(255, 255, 255, 1)'

      let drew = false
      if (tool === 'rect') {
        const x = Math.min(s.x, c.x)
        const y = Math.min(s.y, c.y)
        const w = Math.abs(c.x - s.x)
        const h = Math.abs(c.y - s.y)
        if (w >= 1 && h >= 1) {
          sctx.fillRect(x, y, w, h)
          drew = true
        }
      } else if (tool === 'ellipse') {
        const cx = (s.x + c.x) / 2
        const cy = (s.y + c.y) / 2
        const rx = Math.abs(c.x - s.x) / 2
        const ry = Math.abs(c.y - s.y) / 2
        if (rx >= 1 && ry >= 1) {
          sctx.beginPath()
          sctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
          sctx.fill()
          drew = true
        }
      } else if (tool === 'lasso' && lassoPtsRef.current.length > 2) {
        sctx.beginPath()
        const pts = lassoPtsRef.current
        sctx.moveTo(pts[0].x, pts[0].y)
        for (let i = 1; i < pts.length; i++) sctx.lineTo(pts[i].x, pts[i].y)
        sctx.closePath()
        sctx.fill()
        drew = true
      }

      if (drew) {
        composeStrokeIntoMask()
        pushSnapshot()
      }
    } else if (tool === 'hard_brush' || tool === 'soft_brush') {
      pushSnapshot()
    }

    lassoPtsRef.current = []
    smoothPtRef.current = null
    startPtRef.current = null
    redrawDisplay()
  }

  const handleUndo = () => {
    const maskCanvas = maskCanvasRef.current
    if (!maskCanvas || undoStackRef.current.length <= 1) return
    const current = undoStackRef.current.pop()!
    redoStackRef.current.push(current)
    const prev = undoStackRef.current[undoStackRef.current.length - 1]
    maskCanvas.getContext('2d')!.putImageData(prev, 0, 0)
    syncUndoState()
    redrawDisplay()
  }

  const handleRedo = () => {
    const maskCanvas = maskCanvasRef.current
    if (!maskCanvas || redoStackRef.current.length === 0) return
    const next = redoStackRef.current.pop()!
    undoStackRef.current.push(next)
    maskCanvas.getContext('2d')!.putImageData(next, 0, 0)
    syncUndoState()
    redrawDisplay()
  }

  const handleClear = () => {
    const maskCanvas = maskCanvasRef.current
    if (!maskCanvas) return
    maskCanvas.getContext('2d')!.clearRect(0, 0, maskCanvas.width, maskCanvas.height)
    pushSnapshot()
    redrawDisplay()
  }

  const handleInvert = () => {
    const maskCanvas = maskCanvasRef.current
    if (!maskCanvas) return
    const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })!
    const imgData = ctx.getImageData(0, 0, maskCanvas.width, maskCanvas.height)
    const d = imgData.data
    for (let i = 0; i < d.length; i += 4) {
      d[i] = 255
      d[i + 1] = 255
      d[i + 2] = 255
      d[i + 3] = 255 - d[i + 3]
    }
    ctx.putImageData(imgData, 0, 0)
    pushSnapshot()
    redrawDisplay()
  }

  const handleApply = async () => {
    if (editorMode === 'outpaint') {
      if (padLeft + padTop + padRight + padBottom <= 0) {
        showToast(locale === 'zh_CN' ? '请设置至少一个方向的扩图像素' : 'Set at least one outpaint margin > 0')
        return
      }
      if (!window.aritsia.art.prepareOutpaint) return
      setApplying(true)
      try {
        const res = await window.aritsia.art.prepareOutpaint({
          workspaceId,
          sessionId,
          sourceImagePath: attachment.path,
          padLeft,
          padTop,
          padRight,
          padBottom
        })
        onApplied(
          attachment.id,
          {
            extractedPath: res.canvasPath,
            inpaintMaskPath: res.inpaintMaskPath,
            submissionMode: 'inpaint_mask',
            width: res.width,
            height: res.height,
            sourceWidth: res.sourceWidth,
            sourceHeight: res.sourceHeight,
            bbox: res.bbox
          },
          '',
          { submissionMode: 'inpaint_mask', cropToSelection: false }
        )
        showToast(
          locale === 'zh_CN'
            ? `扩图画布与蒙版已生成 (${res.width}×${res.height})`
            : `Outpaint canvas & mask prepared (${res.width}×${res.height})`
        )
        onClose()
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      } finally {
        setApplying(false)
      }
      return
    }

    const maskCanvas = maskCanvasRef.current
    if (!maskCanvas) return

    if (!maskHasSelectedPixels(maskCanvas)) {
      showToast(t(locale, 'selEmptyWarn'))
      return
    }

    setApplying(true)
    try {
      void updateSettings({
        stabilizer: { enabled: stabilizerEnabled, strength: stabilizerStrength }
      })

      const maskBase64 = maskCanvas.toDataURL('image/png')
      const res = await window.aritsia.art.extractSelection({
        workspaceId,
        sessionId,
        sourceImagePath: attachment.path,
        maskPngBase64: maskBase64,
        cropToSelection,
        featherPx,
        expandPx
      })

      onApplied(
        attachment.id,
        { ...res, submissionMode },
        maskBase64,
        { submissionMode, cropToSelection }
      )
      onClose()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setApplying(false)
    }
  }

  const isBrushTool = tool === 'hard_brush' || tool === 'soft_brush'

  const toolButtons: Array<{ id: SelectionTool; label: string; icon: React.ReactNode }> = [
    { id: 'rect', label: t(locale, 'selToolRect'), icon: <Square className="w-4 h-4" /> },
    { id: 'ellipse', label: t(locale, 'selToolEllipse'), icon: <Circle className="w-4 h-4" /> },
    { id: 'lasso', label: t(locale, 'selToolLasso'), icon: <Lasso className="w-4 h-4" /> },
    { id: 'hard_brush', label: t(locale, 'selToolHardBrush'), icon: <Brush className="w-4 h-4" /> },
    { id: 'soft_brush', label: t(locale, 'selToolSoftBrush'), icon: <Sparkles className="w-4 h-4" /> }
  ]

  // Item #34: 4 boolean selection modes (新选区, 添加, 减去, 交集)
  const opModeButtons: Array<{ id: SelectionOpMode; label: string }> = [
    { id: 'new', label: t(locale, 'selModeNew') },
    { id: 'add', label: t(locale, 'selModeAdd') },
    { id: 'subtract', label: t(locale, 'selModeSubtract') },
    { id: 'intersect', label: t(locale, 'selModeIntersect') }
  ]

  const renderParamsControls = () => (
    <div className="space-y-3.5">
      {editorMode === 'outpaint' ? (
        <div className="space-y-3">
          <div className="text-[12px] font-medium text-ag-text">
            {locale === 'zh_CN' ? '四边扩展像素 (Outpaint)' : 'Canvas Padding (px)'}
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11.5px]">
            <label className="space-y-1">
              <span className="text-ag-muted">{locale === 'zh_CN' ? '左侧' : 'Left'}</span>
              <input
                type="number"
                min={0}
                max={2048}
                step={32}
                value={padLeft}
                onChange={(e) => setPadLeft(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
              />
            </label>
            <label className="space-y-1">
              <span className="text-ag-muted">{locale === 'zh_CN' ? '右侧' : 'Right'}</span>
              <input
                type="number"
                min={0}
                max={2048}
                step={32}
                value={padRight}
                onChange={(e) => setPadRight(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
              />
            </label>
            <label className="space-y-1">
              <span className="text-ag-muted">{locale === 'zh_CN' ? '顶部' : 'Top'}</span>
              <input
                type="number"
                min={0}
                max={2048}
                step={32}
                value={padTop}
                onChange={(e) => setPadTop(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
              />
            </label>
            <label className="space-y-1">
              <span className="text-ag-muted">{locale === 'zh_CN' ? '底部' : 'Bottom'}</span>
              <input
                type="number"
                min={0}
                max={2048}
                step={32}
                value={padBottom}
                onChange={(e) => setPadBottom(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPadLeft(256); setPadRight(256); setPadTop(0); setPadBottom(0)
              }}
              className="px-2 py-1 rounded bg-ag-hover text-[11px] text-ag-secondary"
            >
              {locale === 'zh_CN' ? '左右 +256' : 'H +256'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPadLeft(0); setPadRight(0); setPadTop(256); setPadBottom(256)
              }}
              className="px-2 py-1 rounded bg-ag-hover text-[11px] text-ag-secondary"
            >
              {locale === 'zh_CN' ? '上下 +256' : 'V +256'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPadLeft(192); setPadRight(192); setPadTop(192); setPadBottom(192)
              }}
              className="px-2 py-1 rounded bg-ag-hover text-[11px] text-ag-secondary"
            >
              {locale === 'zh_CN' ? '四周 +192' : 'All +192'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {isBrushTool && (
            <div className="space-y-3">
              <div>
                <div className="flex justify-between text-[12px] mb-1">
                  <span className="text-ag-secondary">{t(locale, 'selBrushSize')}</span>
                  <span className="text-ag-text">{brushSize}px</span>
                </div>
                <RangeSlider min={4} max={240} value={brushSize} onChange={setBrushSize} />
              </div>
              {tool === 'soft_brush' && (
                <div>
                  <div className="flex justify-between text-[12px] mb-1">
                    <span className="text-ag-secondary">{t(locale, 'selBrushHardness')}</span>
                    <span className="text-ag-text">{softHardness}%</span>
                  </div>
                  <RangeSlider min={0} max={95} value={softHardness} onChange={setSoftHardness} />
                </div>
              )}
              <div className="flex items-center justify-between text-[12px] text-ag-text">
                <span className="flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-ag-secondary" />
                  {t(locale, 'selStabilizer')}
                </span>
                <ToggleSwitch size="sm" checked={stabilizerEnabled} onChange={setStabilizerEnabled} />
              </div>
              {stabilizerEnabled && (
                <div>
                  <div className="flex justify-between text-[11.5px] mb-1">
                    <span className="text-ag-muted">{t(locale, 'selStabilizerStrength')}</span>
                    <span className="text-ag-text">{stabilizerStrength}%</span>
                  </div>
                  <RangeSlider min={5} max={95} value={stabilizerStrength} onChange={setStabilizerStrength} />
                </div>
              )}
            </div>
          )}

          <div className="space-y-2 pt-2 border-t border-ag-border">
            <div className="text-[11.5px] font-medium text-ag-secondary">{t(locale, 'selSubmissionMode')}</div>
            <label className="flex items-start gap-2 text-[12px] text-ag-text cursor-pointer">
              <input
                type="radio"
                checked={submissionMode === 'extract'}
                onChange={() => setSubmissionMode('extract')}
                className="mt-0.5 accent-white"
              />
              <span>{t(locale, 'selModeExtract')}</span>
            </label>
            <label className="flex items-start gap-2 text-[12px] text-ag-secondary cursor-pointer">
              <input
                type="radio"
                checked={submissionMode === 'inpaint_mask'}
                onChange={() => setSubmissionMode('inpaint_mask')}
                className="mt-0.5 accent-white"
              />
              <span>{t(locale, 'selModeInpaint')}</span>
            </label>
            {submissionMode === 'extract' && (
              <div className="flex items-center justify-between text-[11.5px] text-ag-secondary pt-1">
                <span>{t(locale, 'selCropTight')}</span>
                <ToggleSwitch size="sm" checked={cropToSelection} onChange={setCropToSelection} />
              </div>
            )}
          </div>

          <div className="space-y-2.5 pt-2 border-t border-ag-border">
            <div>
              <div className="flex justify-between text-[11.5px] mb-1">
                <span className="text-ag-secondary">{locale === 'zh_CN' ? '边缘羽化' : 'Feather'}</span>
                <span className="text-ag-text">{featherPx}px</span>
              </div>
              <RangeSlider min={0} max={48} value={featherPx} onChange={setFeatherPx} />
            </div>
            <div>
              <div className="flex justify-between text-[11.5px] mb-1">
                <span className="text-ag-secondary">{locale === 'zh_CN' ? '选区扩展 / 收缩' : 'Expand / Contract'}</span>
                <span className="text-ag-text">{expandPx > 0 ? `+${expandPx}` : expandPx}px</span>
              </div>
              <RangeSlider min={-32} max={32} value={expandPx} onChange={setExpandPx} />
            </div>
          </div>
        </>
      )}
    </div>
  )

  const interactiveCanvas = (
    <div
      className="relative bg-checkerboard rounded-lg ring-1 ring-ag-borderStrong overflow-hidden"
      style={{
        width: `${imgSize.w * zoom}px`,
        height: `${imgSize.h * zoom}px`
      }}
    >
      <canvas
        ref={displayCanvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (!drawingRef.current) {
            currentPtRef.current = null
            redrawDisplay()
          }
        }}
        style={{
          width: `${imgSize.w * zoom}px`,
          height: `${imgSize.h * zoom}px`,
          touchAction: 'none'
        }}
        className="block cursor-crosshair"
      />
    </div>
  )

  // Item #32a: Android Pad — Procreate-inspired distraction-free canvas studio
  // Top-left borderless icon tools, Top-right borderless icon selection modes (temporary toast pill on tap),
  // Left-side vertical brush size slider + Undo/Redo/Invert/Clear stack.
  if (isAndroidPad) {
    return (
      <div className="fixed inset-0 z-50 bg-ag-bg flex flex-col overflow-hidden select-none">
        {/* Top Floating Procreate Header: Left = Borderless Tools | Right = Borderless Modes & Apply */}
        <div
          style={{
            paddingTop: 'max(0.6rem, var(--aritsia-inset-top, 0px))',
            paddingLeft: 'max(0.9rem, var(--aritsia-inset-left, 0px))',
            paddingRight: 'max(0.9rem, var(--aritsia-inset-right, 0px))'
          }}
          className="relative z-20 flex items-center justify-between gap-3 pb-2 bg-ag-surface/90 backdrop-blur-md"
        >
          {/* Top-Left: Close + Borderless, textless Tool icons */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleClosePreserveDraft}
              className="p-2 text-ag-secondary hover:text-ag-text active:scale-95 transition"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="w-px h-4 bg-ag-active mx-1" />
            {toolButtons.map((tb) => {
              const active = editorMode === 'selection' && tool === tb.id
              return (
                <button
                  key={tb.id}
                  type="button"
                  onClick={() => {
                    setEditorMode('selection')
                    setTool(tb.id)
                    triggerFloatingTip(tb.label)
                  }}
                  className={`p-2.5 transition active:scale-90 ${
                    active ? 'text-ag-accent drop-shadow-[0_0_8px_rgba(56,189,248,0.55)]' : 'text-ag-secondary hover:text-ag-text'
                  }`}
                  aria-label={tb.label}
                >
                  {tb.icon}
                </button>
              )
            })}
            <button
              type="button"
              onClick={() => {
                const next = editorMode === 'outpaint' ? 'selection' : 'outpaint'
                setEditorMode(next)
                triggerFloatingTip(
                  next === 'outpaint'
                    ? locale === 'zh_CN'
                      ? '画布扩图'
                      : 'Outpaint'
                    : locale === 'zh_CN'
                      ? '选区蒙版'
                      : 'Selection'
                )
              }}
              className={`p-2.5 transition active:scale-90 ${
                editorMode === 'outpaint'
                  ? 'text-ag-accent drop-shadow-[0_0_8px_rgba(56,189,248,0.55)]'
                  : 'text-ag-secondary hover:text-ag-text'
              }`}
              aria-label="Outpaint"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          </div>

          {/* Top-Right: Borderless, textless Mode icons + Overlay + Params + Apply */}
          <div className="flex items-center gap-1">
            {opModeButtons.map((m) => {
              const active = opMode === m.id
              const activeColor =
                m.id === 'subtract'
                  ? 'text-ag-danger drop-shadow-[0_0_8px_rgba(248,113,113,0.55)]'
                  : m.id === 'intersect'
                    ? 'text-ag-warn drop-shadow-[0_0_8px_rgba(251,191,36,0.55)]'
                    : 'text-ag-accent drop-shadow-[0_0_8px_rgba(56,189,248,0.55)]'
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setEditorMode('selection')
                    setOpMode(m.id)
                    triggerFloatingTip(m.label)
                  }}
                  className={`p-2.5 transition active:scale-90 ${
                    active ? activeColor : 'text-ag-secondary hover:text-ag-text'
                  }`}
                  aria-label={m.label}
                >
                  <SelectionModeIcon mode={m.id} className="w-[19px] h-[19px]" />
                </button>
              )
            })}

            <div className="w-px h-4 bg-ag-active mx-1" />

            <button
              type="button"
              onClick={() => {
                setShowMaskOverlay((v) => {
                  const next = !v
                  triggerFloatingTip(
                    next
                      ? locale === 'zh_CN'
                        ? '显示蒙版覆盖'
                        : 'Mask overlay on'
                      : locale === 'zh_CN'
                        ? '隐藏蒙版覆盖'
                        : 'Mask overlay off'
                  )
                  return next
                })
              }}
              className={`p-2 transition ${showMaskOverlay ? 'text-ag-text' : 'text-ag-muted'}`}
              aria-label="Overlay"
            >
              {showMaskOverlay ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setMobileSheetOpen((v) => !v)}
              className={`p-2 transition ${mobileSheetOpen ? 'text-ag-accent' : 'text-ag-secondary hover:text-ag-text'}`}
              aria-label="Parameters"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>

            <button
              type="button"
              disabled={applying}
              onClick={handleApply}
              className="ml-1.5 h-8 px-4 rounded-full bg-ag-text text-ag-bg font-medium text-[12.5px] flex items-center gap-1.5 disabled:opacity-50"
            >
              {applying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span>{t(locale, 'selApply')}</span>
            </button>
          </div>
        </div>

        {/* Temporary Floating Pill Notification on Tool / Mode / Slider tap */}
        {floatingTip && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-4 py-1.5 rounded-full bg-ag-elevated backdrop-blur-md text-ag-text text-[12.5px] font-medium shadow-panel animate-ag-fade-up">
            {floatingTip}
          </div>
        )}

        {/* Fullscreen Canvas + Procreate Left Floating Brush Size Rail */}
        <div className="flex-1 relative flex items-center justify-center overflow-auto p-6">
          {interactiveCanvas}

          {/* Procreate Left-Side Vertical Brush Size Slider + Undo/Redo/Invert/Clear Rail */}
          <div
            style={{ left: 'max(0.75rem, var(--aritsia-inset-left, 0px))' }}
            className="fixed top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-2 py-3 px-1.5 rounded-2xl bg-ag-elevated/90 backdrop-blur-md shadow-panel"
          >
            <VerticalBrushSlider
              min={4}
              max={240}
              value={brushSize}
              onChange={setBrushSize}
              onTip={(v) => triggerFloatingTip(`${t(locale, 'selBrushSize')}: ${v}px`)}
            />
            <div className="w-5 h-px bg-white/12 my-0.5" />
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              className="p-2 text-ag-text hover:text-ag-text disabled:opacity-25 active:scale-90 transition"
              aria-label={t(locale, 'selUndo')}
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              className="p-2 text-ag-text hover:text-ag-text disabled:opacity-25 active:scale-90 transition"
              aria-label={t(locale, 'selRedo')}
            >
              <Redo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                handleInvert()
                triggerFloatingTip(t(locale, 'selInvert'))
              }}
              className="p-2 text-ag-secondary hover:text-ag-text active:scale-90 transition"
              aria-label={t(locale, 'selInvert')}
            >
              <Contrast className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                handleClear()
                triggerFloatingTip(t(locale, 'selClear'))
              }}
              className="p-2 text-ag-secondary hover:text-ag-danger active:scale-90 transition"
              aria-label={t(locale, 'selClear')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          {/* Bottom-Right Subtle Zoom Pill */}
          <div className="fixed bottom-5 right-5 z-30 flex items-center gap-1 px-2 py-1 rounded-full bg-ag-elevated/90 backdrop-blur-md text-ag-text">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
              className="p-1 hover:text-ag-text"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-[11px] tabular-nums min-w-[38px] text-center">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              className="p-1 hover:text-ag-text"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Procreate Floating Params Popover (Hardness / Feather / Expand / Outpaint) */}
        {mobileSheetOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMobileSheetOpen(false)} />
            <div className="fixed top-16 right-5 z-40 w-[300px] max-h-[72vh] overflow-y-auto rounded-2xl bg-ag-elevated/95 backdrop-blur-md border border-ag-borderStrong p-4 shadow-panel animate-ag-fade-up">
              {renderParamsControls()}
            </div>
          </>
        )}
      </div>
    )
  }

  // Item #32b: Android Phone — Huashijie (画世界)-inspired mobile drawing layout
  // Slim top action strip, maximized touch canvas, inline brush size quick-slider, bottom tool dock & slide-up sheet.
  if (isAndroidPhone) {
    return (
      <div className="fixed inset-0 z-50 bg-ag-bg flex flex-col overflow-hidden select-none">
        {/* Slim Huashijie Top Header */}
        <div
          style={{ paddingTop: 'max(0.5rem, var(--aritsia-inset-top, 0px))' }}
          className="px-2.5 pb-2 bg-ag-surface/95 border-b border-ag-border grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 shrink-0"
        >
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={handleClosePreserveDraft}
              className="p-2 rounded-lg text-ag-text hover:text-ag-text"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              className="p-2 rounded-lg text-ag-text disabled:opacity-25"
              aria-label={t(locale, 'selUndo')}
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              className="p-2 rounded-lg text-ag-text disabled:opacity-25"
              aria-label={t(locale, 'selRedo')}
            >
              <Redo2 className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center justify-center gap-0.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
              className="p-1.5 max-[359px]:px-1 text-ag-secondary"
              aria-label={locale === 'zh_CN' ? '缩小' : 'Zoom Out'}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-[11px] tabular-nums text-ag-secondary min-w-[36px] max-[359px]:min-w-[30px] text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              className="p-1.5 max-[359px]:px-1 text-ag-secondary"
              aria-label={locale === 'zh_CN' ? '放大' : 'Zoom In'}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={applying}
              onClick={handleApply}
              aria-label={t(locale, 'selApply')}
              className="px-3 py-1.5 rounded-full bg-ag-text text-ag-bg font-medium text-[12px] flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
            >
              {applying ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span className="hidden min-[360px]:inline">{t(locale, 'selApply')}</span>
              <span className="min-[360px]:hidden">{locale === 'zh_CN' ? '附加' : 'Attach'}</span>
            </button>
          </div>
        </div>

        {/* Floating Toast Tip */}
        {floatingTip && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-3.5 py-1 rounded-full bg-ag-elevated text-ag-text text-[12px] shadow-panel">
            {floatingTip}
          </div>
        )}

        {/* Maximized Full-Bleed Canvas */}
        <div className="flex-1 bg-ag-bg overflow-auto flex items-center justify-center p-3">
          {interactiveCanvas}
        </div>

        {/* Selection actions directly above the drawing tool dock. */}
        <div className="px-3 py-1.5 bg-ag-surface/95 border-t border-ag-border flex items-center justify-between gap-2 shrink-0">
          {editorMode === 'selection' && isBrushTool ? (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <span className="text-[11px] text-ag-muted shrink-0 tabular-nums w-9">{brushSize}px</span>
              <div className="flex-1">
                <RangeSlider min={4} max={240} value={brushSize} onChange={setBrushSize} />
              </div>
            </div>
          ) : (
            <span className="text-[11px] text-ag-muted truncate">
              {editorMode === 'outpaint'
                ? locale === 'zh_CN'
                  ? '扩图模式 · 点击右下参数调节边距'
                  : 'Outpaint · Tap sliders for margins'
                : toolButtons.find((x) => x.id === tool)?.label}
            </span>
          )}

          <div className="flex items-center gap-0.5 shrink-0">
            {opModeButtons.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setEditorMode('selection')
                  setOpMode(m.id)
                  triggerFloatingTip(m.label)
                }}
                className={`p-1.5 rounded-lg transition ${
                  opMode === m.id
                    ? m.id === 'subtract'
                      ? 'bg-rose-500/20 text-ag-danger'
                      : m.id === 'intersect'
                        ? 'bg-amber-400/20 text-ag-warn'
                        : 'bg-sky-500/20 dark:bg-ag-active text-ag-accent'
                    : 'text-ag-muted'
                }`}
                aria-label={m.label}
              >
                <SelectionModeIcon mode={m.id} className="w-4 h-4" />
              </button>
            ))}
            <div className="w-px h-4 bg-ag-active mx-1" />
            <button
              type="button"
              onClick={handleInvert}
              className="p-2 rounded-lg text-ag-secondary hover:text-ag-text"
              aria-label={t(locale, 'selInvert')}
            >
              <Contrast className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="p-2 rounded-lg text-ag-secondary hover:text-ag-danger"
              aria-label={t(locale, 'selClear')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Bottom Huashijie Tool Dock */}
        <div
          style={{ paddingBottom: 'max(0.5rem, var(--aritsia-inset-bottom, 0px))' }}
          className="px-2 pt-1.5 bg-ag-elevated border-t border-ag-border flex items-center justify-around gap-1 shrink-0"
        >
          {toolButtons.map((tb) => {
            const active = editorMode === 'selection' && tool === tb.id
            return (
              <button
                key={tb.id}
                type="button"
                onClick={() => {
                  setEditorMode('selection')
                  setTool(tb.id)
                  triggerFloatingTip(tb.label)
                }}
                className={`flex flex-col items-center justify-center px-2 py-1 rounded-xl transition ${
                  active ? 'text-ag-accent bg-sky-500/12 dark:bg-ag-active' : 'text-ag-secondary'
                }`}
              >
                {tb.icon}
              </button>
            )
          })}
          <button
            type="button"
            onClick={() => {
              const next = editorMode === 'outpaint' ? 'selection' : 'outpaint'
              setEditorMode(next)
              if (next === 'outpaint') setMobileSheetOpen(true)
              triggerFloatingTip(next === 'outpaint' ? (locale === 'zh_CN' ? '画布扩图' : 'Outpaint') : (locale === 'zh_CN' ? '选区蒙版' : 'Selection'))
            }}
            className={`flex flex-col items-center justify-center px-2 py-1 rounded-xl transition ${
              editorMode === 'outpaint' ? 'text-ag-accent bg-sky-500/12 dark:bg-ag-active' : 'text-ag-secondary'
            }`}
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowMaskOverlay((v) => !v)}
            className={`flex flex-col items-center justify-center px-2 py-1 rounded-xl transition ${
              showMaskOverlay ? 'text-ag-text' : 'text-ag-muted'
            }`}
          >
            {showMaskOverlay ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMobileSheetOpen((v) => !v)}
            className={`flex flex-col items-center justify-center px-2 py-1 rounded-xl transition ${
              mobileSheetOpen ? 'text-ag-accent bg-sky-500/12 dark:bg-ag-active' : 'text-ag-secondary'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>

        {/* Slide-up Bottom Parameter Sheet */}
        {mobileSheetOpen && (
          <>
            <div className="fixed inset-0 z-30 bg-black/45" onClick={() => setMobileSheetOpen(false)} />
            <div
              style={{ paddingBottom: 'max(1rem, var(--aritsia-inset-bottom, 0px))' }}
              className="fixed bottom-0 left-0 right-0 z-40 max-h-[65vh] overflow-y-auto rounded-t-2xl bg-ag-elevated border-t border-ag-borderStrong px-4 pt-3.5 shadow-panel animate-ag-fade-up"
            >
              <div className="w-10 h-1 rounded-full bg-ag-active mx-auto mb-3" />
              {renderParamsControls()}
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div
      style={{
        paddingTop: 'max(0.75rem, var(--aritsia-inset-top, 0px))',
        paddingBottom: 'max(0.75rem, var(--aritsia-inset-bottom, 0px))'
      }}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center px-2.5 sm:px-4"
    >
      <div className="w-full max-w-[1120px] h-full max-h-[90vh] rounded-2xl bg-ag-surface border border-ag-borderStrong shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        {/* Strict 3-Zone Non-Crowding Header: Left (Title) | Center (Truncated File Name) | Right (Zoom & Actions) */}
        <div className="px-3 sm:px-4 py-2.5 border-b border-ag-border grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 shrink-0">
          {/* Left Zone */}
          <h3 className="text-[14px] sm:text-[15.5px] font-medium text-ag-text whitespace-nowrap shrink-0">
            {t(locale, 'selTitle')}
          </h3>

          {/* Center Zone: compresses strictly inside center without pushing left or right */}
          <div className="min-w-0 px-1 text-center sm:text-left">
            <div
              className="text-[11.5px] sm:text-[12px] text-ag-muted truncate"
              title={`${attachment.name} (${imgSize.w}×${imgSize.h})`}
            >
              {attachment.name} ({imgSize.w}×{imgSize.h})
            </div>
          </div>

          {/* Right Zone: never shrinks or wraps */}
          <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0 whitespace-nowrap">
            <button
              onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
              className="p-1.5 rounded-lg text-ag-secondary hover:text-ag-text hover:bg-ag-hover shrink-0"
              aria-label="Zoom Out"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="text-[11.5px] sm:text-[12px] text-ag-secondary min-w-[38px] sm:w-12 text-center tabular-nums shrink-0">
              {Math.round(zoom * 100)}%
            </span>
            <button
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              className="p-1.5 rounded-lg text-ag-secondary hover:text-ag-text hover:bg-ag-hover shrink-0"
              aria-label="Zoom In"
            >
              <ZoomIn className="w-4 h-4" />
            </button>

            <div className="hidden sm:flex items-center gap-1">
              <div className="w-px h-4 bg-ag-border mx-1" />
              <button
                onClick={handleUndo}
                disabled={!canUndo}
                className="p-1.5 rounded-lg text-ag-secondary hover:text-ag-text hover:bg-ag-hover disabled:opacity-30"
                title={t(locale, 'selUndo')}
              >
                <Undo2 className="w-4 h-4" />
              </button>
              <button
                onClick={handleRedo}
                disabled={!canRedo}
                className="p-1.5 rounded-lg text-ag-secondary hover:text-ag-text hover:bg-ag-hover disabled:opacity-30"
                title={t(locale, 'selRedo')}
              >
                <Redo2 className="w-4 h-4" />
              </button>
              <button
                onClick={handleInvert}
                className="p-1.5 rounded-lg text-ag-secondary hover:text-ag-text hover:bg-ag-hover"
                title={t(locale, 'selInvert')}
              >
                <Contrast className="w-4 h-4" />
              </button>
              <button
                onClick={handleClear}
                className="p-1.5 rounded-lg text-ag-secondary hover:text-red-400 hover:bg-ag-hover"
                title={t(locale, 'selClear')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>

            <div className="w-px h-4 bg-ag-border mx-0.5 sm:mx-1 shrink-0" />
            <button
              onClick={handleClosePreserveDraft}
              className="p-1.5 rounded-lg text-ag-muted hover:text-ag-text hover:bg-ag-hover shrink-0"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Secondary Quick-Actions Bar so Undo/Redo/Invert/Clear never crowd the 3-zone header */}
        <div className="flex sm:hidden items-center justify-around px-3 py-1.5 border-b border-ag-border bg-ag-sidebar shrink-0">
          <button
            onClick={handleUndo}
            disabled={!canUndo}
            className="px-2.5 py-1 rounded-lg text-[11.5px] text-ag-secondary hover:text-ag-text hover:bg-ag-hover disabled:opacity-30 flex items-center gap-1 whitespace-nowrap"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span>{t(locale, 'selUndo')}</span>
          </button>
          <button
            onClick={handleRedo}
            disabled={!canRedo}
            className="px-2.5 py-1 rounded-lg text-[11.5px] text-ag-secondary hover:text-ag-text hover:bg-ag-hover disabled:opacity-30 flex items-center gap-1 whitespace-nowrap"
          >
            <Redo2 className="w-3.5 h-3.5" />
            <span>{t(locale, 'selRedo')}</span>
          </button>
          <button
            onClick={handleInvert}
            className="px-2.5 py-1 rounded-lg text-[11.5px] text-ag-secondary hover:text-ag-text hover:bg-ag-hover flex items-center gap-1 whitespace-nowrap"
          >
            <Contrast className="w-3.5 h-3.5" />
            <span>{t(locale, 'selInvert')}</span>
          </button>
          <button
            onClick={handleClear}
            className="px-2.5 py-1 rounded-lg text-[11.5px] text-ag-secondary hover:text-red-400 hover:bg-ag-hover flex items-center gap-1 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t(locale, 'selClear')}</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0">
          {/* Left / Top Tool Controls */}
          <div className="w-full md:w-[266px] max-h-[34vh] md:max-h-none shrink-0 border-b md:border-b-0 md:border-r border-ag-border bg-ag-sidebar p-3.5 overflow-y-auto no-scrollbar space-y-4">
            {/* F03: Selection Inpaint vs Canvas Outpaint Mode Switch */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-ag-bg border border-ag-border">
              <button
                type="button"
                onClick={() => setEditorMode('selection')}
                className={`py-1.5 rounded-lg text-[12px] transition ${
                  editorMode === 'selection'
                    ? 'bg-ag-active text-ag-text font-medium'
                    : 'text-ag-muted hover:text-ag-text'
                }`}
              >
                {locale === 'zh_CN' ? '局部选区 / 蒙版' : 'Selection / Mask'}
              </button>
              <button
                type="button"
                onClick={() => setEditorMode('outpaint')}
                className={`py-1.5 rounded-lg text-[12px] flex items-center justify-center gap-1 transition ${
                  editorMode === 'outpaint'
                    ? 'bg-ag-accent/25 dark:bg-ag-active text-ag-accent font-medium'
                    : 'text-ag-muted hover:text-ag-text'
                }`}
              >
                <Maximize2 className="w-3 h-3" />
                <span>{locale === 'zh_CN' ? '画布扩图' : 'Outpaint'}</span>
              </button>
            </div>

            {editorMode === 'outpaint' ? (
              <div className="space-y-3 p-3 rounded-xl bg-ag-bg/70 border border-ag-border">
                <div className="text-[12px] font-medium text-ag-text">
                  {locale === 'zh_CN' ? '四边扩展像素 (Outpaint)' : 'Canvas Padding (px)'}
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                  <label className="space-y-1">
                    <span className="text-ag-muted">{locale === 'zh_CN' ? '左侧' : 'Left'}</span>
                    <input
                      type="number"
                      min={0}
                      max={2048}
                      step={32}
                      value={padLeft}
                      onChange={(e) => setPadLeft(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ag-muted">{locale === 'zh_CN' ? '右侧' : 'Right'}</span>
                    <input
                      type="number"
                      min={0}
                      max={2048}
                      step={32}
                      value={padRight}
                      onChange={(e) => setPadRight(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ag-muted">{locale === 'zh_CN' ? '顶部' : 'Top'}</span>
                    <input
                      type="number"
                      min={0}
                      max={2048}
                      step={32}
                      value={padTop}
                      onChange={(e) => setPadTop(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ag-muted">{locale === 'zh_CN' ? '底部' : 'Bottom'}</span>
                    <input
                      type="number"
                      min={0}
                      max={2048}
                      step={32}
                      value={padBottom}
                      onChange={(e) => setPadBottom(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full px-2 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-ag-text"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setPadLeft(256); setPadRight(256); setPadTop(0); setPadBottom(0)
                    }}
                    className="px-2 py-1 rounded bg-ag-hover hover:bg-white/[0.12] text-[11px] text-ag-secondary"
                  >
                    {locale === 'zh_CN' ? '左右 +256' : 'H +256'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPadLeft(0); setPadRight(0); setPadTop(256); setPadBottom(256)
                    }}
                    className="px-2 py-1 rounded bg-ag-hover hover:bg-white/[0.12] text-[11px] text-ag-secondary"
                  >
                    {locale === 'zh_CN' ? '上下 +256' : 'V +256'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPadLeft(192); setPadRight(192); setPadTop(192); setPadBottom(192)
                    }}
                    className="px-2 py-1 rounded bg-ag-hover hover:bg-white/[0.12] text-[11px] text-ag-secondary"
                  >
                    {locale === 'zh_CN' ? '四周 +192' : 'All +192'}
                  </button>
                </div>
                <div className="text-[11px] text-ag-muted">
                  {locale === 'zh_CN'
                    ? `输出画布：${imgSize.w + padLeft + padRight} × ${imgSize.h + padTop + padBottom} px`
                    : `Output Canvas: ${imgSize.w + padLeft + padRight} × ${imgSize.h + padTop + padBottom} px`}
                </div>
              </div>
            ) : (
            <>
            <div>
              <div className="flex items-center justify-between mb-2">
                <div className="text-[11px] uppercase tracking-wider text-ag-muted">Tools</div>
                <button
                  type="button"
                  onClick={() => setShowMaskOverlay((v) => !v)}
                  className="text-[11px] text-ag-secondary hover:text-ag-text flex items-center gap-1"
                  title={locale === 'zh_CN' ? '切换蒙版叠加显示' : 'Toggle mask overlay'}
                >
                  {showMaskOverlay ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                  <span>{locale === 'zh_CN' ? '蒙版显示' : 'Overlay'}</span>
                </button>
              </div>
              <div className="space-y-1">
                {toolButtons.map((tb) => (
                  <button
                    key={tb.id}
                    onClick={() => setTool(tb.id)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[12.5px] transition ${
                      tool === tb.id
                        ? 'bg-ag-active text-ag-text border border-ag-borderStrong font-medium'
                        : 'text-ag-secondary hover:bg-ag-hover hover:text-ag-text border border-transparent'
                    }`}
                  >
                    {tb.icon}
                    <span>{tb.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 4 Selection Boolean Modes: 新选区 / 添加 / 减去 / 交集 */}
            <div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-ag-bg border border-ag-border">
                {opModeButtons.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setOpMode(m.id)}
                    className={`py-1.5 px-2 rounded-lg text-[12px] transition ${
                      opMode === m.id
                        ? m.id === 'subtract'
                          ? 'bg-red-500/20 text-red-300 font-medium'
                          : m.id === 'intersect'
                            ? 'bg-amber-400/20 text-amber-200 font-medium'
                            : 'bg-ag-active text-ag-text font-medium'
                        : 'text-ag-muted hover:text-ag-text'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Brush Settings */}
            {isBrushTool && (
              <div className="space-y-3.5 p-3 rounded-xl bg-ag-bg/70 border border-ag-border">
                <div>
                  <div className="flex justify-between text-[12px] mb-1">
                    <span className="text-ag-secondary">{t(locale, 'selBrushSize')}</span>
                    <span className="text-ag-text">{brushSize}px</span>
                  </div>
                  <RangeSlider
                    min={4}
                    max={240}
                    value={brushSize}
                    onChange={setBrushSize}
                  />
                </div>

                {tool === 'soft_brush' && (
                  <div>
                    <div className="flex justify-between text-[12px] mb-1">
                      <span className="text-ag-secondary">{t(locale, 'selBrushHardness')}</span>
                      <span className="text-ag-text">{softHardness}%</span>
                    </div>
                    <RangeSlider
                      min={0}
                      max={95}
                      value={softHardness}
                      onChange={setSoftHardness}
                    />
                  </div>
                )}

                <div className="pt-2 border-t border-ag-border space-y-2">
                  <div className="flex items-center justify-between text-[12px] text-ag-text">
                    <span className="flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5 text-ag-secondary" />
                      {t(locale, 'selStabilizer')}
                    </span>
                    <ToggleSwitch
                      size="sm"
                      checked={stabilizerEnabled}
                      onChange={setStabilizerEnabled}
                    />
                  </div>

                  {stabilizerEnabled && (
                    <div>
                      <div className="flex justify-between text-[11.5px] mb-1">
                        <span className="text-ag-muted">{t(locale, 'selStabilizerStrength')}</span>
                        <span className="text-ag-text">{stabilizerStrength}%</span>
                      </div>
                      <RangeSlider
                        min={5}
                        max={95}
                        value={stabilizerStrength}
                        onChange={setStabilizerStrength}
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Extraction / Submission Options */}
            <div className="space-y-2.5 p-3 rounded-xl bg-ag-bg/70 border border-ag-border">
              <div className="text-[11.5px] font-medium text-ag-secondary">
                {t(locale, 'selSubmissionMode')}
              </div>
              <label className="flex items-start gap-2 text-[12px] text-ag-text cursor-pointer">
                <input
                  type="radio"
                  checked={submissionMode === 'extract'}
                  onChange={() => setSubmissionMode('extract')}
                  className="mt-0.5 accent-white"
                />
                <span>{t(locale, 'selModeExtract')}</span>
              </label>
              <label className="flex items-start gap-2 text-[12px] text-ag-secondary cursor-pointer">
                <input
                  type="radio"
                  checked={submissionMode === 'inpaint_mask'}
                  onChange={() => setSubmissionMode('inpaint_mask')}
                  className="mt-0.5 accent-white"
                />
                <span>{t(locale, 'selModeInpaint')}</span>
              </label>

              {submissionMode === 'extract' && (
                <div className="flex items-center justify-between text-[11.5px] text-ag-secondary pt-2 border-t border-ag-border">
                  <span>{t(locale, 'selCropTight')}</span>
                  <ToggleSwitch
                    size="sm"
                    checked={cropToSelection}
                    onChange={setCropToSelection}
                  />
                </div>
              )}

              {/* F03: Mask Feather & Expand/Contract controls */}
              <div className="pt-2 border-t border-ag-border space-y-2.5">
                <div>
                  <div className="flex justify-between text-[11.5px] mb-1">
                    <span className="text-ag-secondary">{locale === 'zh_CN' ? '边缘羽化' : 'Feather'}</span>
                    <span className="text-ag-text">{featherPx}px</span>
                  </div>
                  <RangeSlider min={0} max={48} value={featherPx} onChange={setFeatherPx} />
                </div>
                <div>
                  <div className="flex justify-between text-[11.5px] mb-1">
                    <span className="text-ag-secondary">{locale === 'zh_CN' ? '选区扩展 / 收缩' : 'Expand / Contract'}</span>
                    <span className="text-ag-text">{expandPx > 0 ? `+${expandPx}` : expandPx}px</span>
                  </div>
                  <RangeSlider min={-32} max={32} value={expandPx} onChange={setExpandPx} />
                </div>
              </div>
            </div>
            </>
            )}
          </div>

          {/* Interactive Canvas */}
          <div className="flex-1 bg-ag-bg overflow-auto flex items-center justify-center p-6">
            <div
              className="relative bg-checkerboard rounded-lg ring-1 ring-ag-borderStrong overflow-hidden"
              style={{
                width: `${imgSize.w * zoom}px`,
                height: `${imgSize.h * zoom}px`
              }}
            >
              <canvas
                ref={displayCanvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={() => {
                  if (!drawingRef.current) {
                    currentPtRef.current = null
                    redrawDisplay()
                  }
                }}
                style={{
                  width: `${imgSize.w * zoom}px`,
                  height: `${imgSize.h * zoom}px`,
                  touchAction: 'none'
                }}
                className="block cursor-crosshair"
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-ag-border flex items-center justify-end gap-2.5 shrink-0">
          <button
            onClick={handleClosePreserveDraft}
            className="px-4 py-2 rounded-lg text-[13px] text-ag-secondary hover:text-ag-text hover:bg-ag-hover"
          >
            {t(locale, 'selCancel')}
          </button>
          <button
            onClick={handleApply}
            disabled={applying}
            className="px-5 py-2 rounded-full bg-ag-text text-ag-bg font-medium text-[13px] hover:bg-ag-text/90 disabled:opacity-50 flex items-center gap-2 transition"
          >
            {applying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{t(locale, 'selApply')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
