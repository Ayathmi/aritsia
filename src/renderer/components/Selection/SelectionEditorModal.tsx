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

  const parameterControls = (
    <div className="space-y-4 text-[13px]">
      {editorMode === 'outpaint' ? (
        <div className="space-y-3">
          <div className="font-medium text-ag-text">
            {locale === 'zh_CN' ? '四边扩展像素 (Outpaint)' : 'Canvas Padding (px)'}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-ag-muted">{locale === 'zh_CN' ? '左侧' : 'Left'}</span>
              <input
                type="number"
                min={0}
                max={2048}
                step={32}
                value={padLeft}
                onChange={(e) => setPadLeft(Math.max(0, Number(e.target.value) || 0))}
                className="md-field w-full"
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
                className="md-field w-full"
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
                className="md-field w-full"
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
                className="md-field w-full"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPadLeft(256); setPadRight(256); setPadTop(0); setPadBottom(0)
              }}
              className="md-chip md-compact"
            >
              {locale === 'zh_CN' ? '左右 +256' : 'H +256'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPadLeft(0); setPadRight(0); setPadTop(256); setPadBottom(256)
              }}
              className="md-chip md-compact"
            >
              {locale === 'zh_CN' ? '上下 +256' : 'V +256'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPadLeft(192); setPadRight(192); setPadTop(192); setPadBottom(192)
              }}
              className="md-chip md-compact"
            >
              {locale === 'zh_CN' ? '四周 +192' : 'All +192'}
            </button>
          </div>
          <div className="text-xs text-ag-secondary">
            {locale === 'zh_CN' ? '输出画布' : 'Output canvas'} {imgSize.w + padLeft + padRight} × {imgSize.h + padTop + padBottom} px
          </div>
        </div>
      ) : (
        <>
          {isBrushTool && (
            <div className="space-y-3">
              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-ag-secondary">{t(locale, 'selBrushSize')}</span>
                  <span className="text-ag-text">{brushSize}px</span>
                </div>
                <RangeSlider ariaLabel={t(locale, 'selBrushSize')} min={4} max={240} value={brushSize} onChange={setBrushSize} />
              </div>
              {tool === 'soft_brush' && (
                <div>
                  <div className="flex justify-between mb-1">
                    <span className="text-ag-secondary">{t(locale, 'selBrushHardness')}</span>
                    <span className="text-ag-text">{softHardness}%</span>
                  </div>
                  <RangeSlider ariaLabel={t(locale, 'selBrushHardness')} min={0} max={95} value={softHardness} onChange={setSoftHardness} />
                </div>
              )}
              <div className="flex items-center justify-between gap-2 text-ag-text">
                <span className="flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-ag-secondary" />
                  {t(locale, 'selStabilizer')}
                </span>
                <ToggleSwitch ariaLabel={t(locale, 'selStabilizer')} size="sm" checked={stabilizerEnabled} onChange={setStabilizerEnabled} />
              </div>
              {stabilizerEnabled && (
                <div>
                  <div className="flex justify-between mb-1">
                    <span className="text-ag-muted">{t(locale, 'selStabilizerStrength')}</span>
                    <span className="text-ag-text">{stabilizerStrength}%</span>
                  </div>
                  <RangeSlider ariaLabel={t(locale, 'selStabilizerStrength')} min={5} max={95} value={stabilizerStrength} onChange={setStabilizerStrength} />
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="font-medium text-ag-text">{t(locale, 'selSubmissionMode')}</div>
            <label className="flex items-start gap-2 min-h-7 text-ag-secondary cursor-pointer">
              <input
                type="radio"
                checked={submissionMode === 'extract'}
                onChange={() => setSubmissionMode('extract')}
                name="selection-submission"
              />
              <span>{t(locale, 'selModeExtract')}</span>
            </label>
            <label className="flex items-start gap-2 min-h-7 text-ag-secondary cursor-pointer">
              <input
                type="radio"
                checked={submissionMode === 'inpaint_mask'}
                onChange={() => setSubmissionMode('inpaint_mask')}
                name="selection-submission"
              />
              <span>{t(locale, 'selModeInpaint')}</span>
            </label>
            {submissionMode === 'extract' && (
              <div className="flex items-center justify-between gap-2 text-ag-secondary pt-1">
                <span>{t(locale, 'selCropTight')}</span>
                <ToggleSwitch ariaLabel={t(locale, 'selCropTight')} size="sm" checked={cropToSelection} onChange={setCropToSelection} />
              </div>
            )}
          </div>

          <div className="space-y-2.5 pt-2 border-t border-ag-border">
            <div>
              <div className="flex justify-between mb-1">
                <span className="text-ag-secondary">{locale === 'zh_CN' ? '边缘羽化' : 'Feather'}</span>
                <span className="text-ag-text">{featherPx}px</span>
              </div>
              <RangeSlider ariaLabel={locale === 'zh_CN' ? '边缘羽化' : 'Feather'} min={0} max={48} value={featherPx} onChange={setFeatherPx} />
            </div>
            <div>
              <div className="flex justify-between mb-1">
                <span className="text-ag-secondary">{locale === 'zh_CN' ? '选区扩展 / 收缩' : 'Expand / Contract'}</span>
                <span className="text-ag-text">{expandPx > 0 ? `+${expandPx}` : expandPx}px</span>
              </div>
              <RangeSlider ariaLabel={locale === 'zh_CN' ? '选区扩展 / 收缩' : 'Expand / Contract'} min={-32} max={32} value={expandPx} onChange={setExpandPx} />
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

  const drawingButtons = (
    <>
      {toolButtons.map((tb) => (
        <button
          key={tb.id}
          type="button"
          className="md-icon-button md-compact"
          aria-pressed={editorMode === 'selection' && tool === tb.id}
          aria-label={tb.label}
          onClick={() => {
            setEditorMode('selection')
            setTool(tb.id)
            triggerFloatingTip(tb.label)
          }}
        >
          {tb.icon}
        </button>
      ))}
      <button
        type="button"
        className="md-icon-button md-compact"
        aria-pressed={editorMode === 'outpaint'}
        aria-label={locale === 'zh_CN' ? '画布扩图' : 'Outpaint'}
        onClick={() => {
          const outpaint = editorMode !== 'outpaint'
          setEditorMode(outpaint ? 'outpaint' : 'selection')
          if (outpaint && isAndroidPhone) setMobileSheetOpen(true)
          triggerFloatingTip(outpaint
            ? (locale === 'zh_CN' ? '画布扩图' : 'Outpaint')
            : (locale === 'zh_CN' ? '选区蒙版' : 'Selection'))
        }}
      >
        <Maximize2 size={18} />
      </button>
    </>
  )

  const operationButtons = opModeButtons.map((m) => (
    <button
      key={m.id}
      type="button"
      className="md-icon-button md-compact max-[359px]:!size-8"
      aria-pressed={editorMode === 'selection' && opMode === m.id}
      aria-label={m.label}
      onClick={() => {
        setEditorMode('selection')
        setOpMode(m.id)
        triggerFloatingTip(m.label)
      }}
    >
      <SelectionModeIcon mode={m.id} className="size-[18px]" />
    </button>
  ))

  const displayButtons = (
    <>
      <button
        type="button"
        className="md-icon-button md-compact"
        aria-pressed={showMaskOverlay}
        aria-label={locale === 'zh_CN' ? '蒙版显示' : 'Mask overlay'}
        onClick={() => {
          setShowMaskOverlay(!showMaskOverlay)
          if (isAndroidPad) triggerFloatingTip(showMaskOverlay
            ? (locale === 'zh_CN' ? '隐藏蒙版覆盖' : 'Mask overlay off')
            : (locale === 'zh_CN' ? '显示蒙版覆盖' : 'Mask overlay on'))
        }}
      >
        {showMaskOverlay ? <Eye size={18} /> : <EyeOff size={18} />}
      </button>
      <button
        type="button"
        className="md-icon-button md-compact"
        aria-expanded={mobileSheetOpen}
        aria-label={locale === 'zh_CN' ? '参数' : 'Parameters'}
        onClick={() => setMobileSheetOpen((v) => !v)}
      >
        <SlidersHorizontal size={18} />
      </button>
    </>
  )

  if (isAndroidPad) {
    return (
      <div className="fixed inset-0 z-50 bg-ag-bg flex flex-col overflow-hidden select-none">
        <div
          style={{
            paddingTop: 'max(0.6rem, var(--aritsia-inset-top, 0px))',
            paddingLeft: 'max(0.9rem, var(--aritsia-inset-left, 0px))',
            paddingRight: 'max(0.9rem, var(--aritsia-inset-right, 0px))'
          }}
          className="relative z-20 flex flex-wrap items-center justify-between gap-1 pb-2 bg-ag-surface"
        >
          <div className="flex items-center lg:gap-1">
            <button
              type="button"
              onClick={handleClosePreserveDraft}
              className="md-icon-button md-compact"
              aria-label={t(locale, 'close')}
            >
              <X className="w-5 h-5" />
            </button>
            <div className="w-px h-4 bg-ag-active mx-1" />
            {drawingButtons}
          </div>

          <div className="flex items-center lg:gap-1">
            {operationButtons}
            <div className="w-px h-4 bg-ag-active mx-1" />

            {displayButtons}
            <button
              type="button"
              disabled={applying}
              onClick={handleApply}
              className="md-button md-filled md-compact ml-1"
              aria-label={t(locale, 'selApply')}
            >
              {applying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">{t(locale, 'selApply')}</span>
            </button>
          </div>
        </div>

        {/* Temporary Floating Pill Notification on Tool / Mode / Slider tap */}
        {floatingTip && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-4 py-2 rounded-xl bg-ag-text text-ag-bg text-sm shadow-panel">
            {floatingTip}
          </div>
        )}

        {/* Drawing surface and floating tool rail */}
        <div className="flex-1 relative flex items-center justify-center overflow-auto p-6">
          {interactiveCanvas}

          <div
            style={{ left: 'max(0.75rem, var(--aritsia-inset-left, 0px))' }}
            className="fixed top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-1 py-3 px-1.5 rounded-full bg-ag-elevated shadow-panel"
          >
            <div className="flex items-center justify-center h-[min(168px,30dvh)] w-10 mb-2">
              <RangeSlider
                ariaLabel={t(locale, 'selBrushSize')}
                className="-rotate-90 !w-[min(168px,30dvh)] shrink-0 touch-none"
                min={4}
                max={240}
                value={brushSize}
                onChange={(value) => {
                  setBrushSize(value)
                  triggerFloatingTip(`${t(locale, 'selBrushSize')}: ${value}px`)
                }}
              />
            </div>
            <div className="w-5 h-px bg-ag-borderStrong my-0.5" />
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              className="md-icon-button md-compact"
              aria-label={t(locale, 'selUndo')}
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              className="md-icon-button md-compact"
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
              className="md-icon-button md-compact"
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
              className="md-icon-button md-compact md-danger"
              aria-label={t(locale, 'selClear')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          {/* Bottom-Right Subtle Zoom Pill */}
          <div className="fixed bottom-5 right-5 z-30 flex items-center gap-1 p-1 rounded-full bg-ag-elevated text-ag-text shadow-panel">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
              aria-label={locale === 'zh_CN' ? '缩小' : 'Zoom out'}
              className="md-icon-button md-compact"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-[11px] tabular-nums min-w-[38px] text-center">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              aria-label={locale === 'zh_CN' ? '放大' : 'Zoom in'}
              className="md-icon-button md-compact"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {mobileSheetOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMobileSheetOpen(false)} />
            <div className="fixed top-16 right-5 z-40 w-[300px] max-h-[72dvh] overflow-y-auto rounded-[28px] bg-ag-elevated p-5 shadow-panel animate-ag-fade-up">
              {parameterControls}
            </div>
          </>
        )}
      </div>
    )
  }

  if (isAndroidPhone) {
    return (
      <div className="fixed inset-0 z-50 bg-ag-bg flex flex-col overflow-hidden select-none">
        <div
          style={{ paddingTop: 'max(0.5rem, var(--aritsia-inset-top, 0px))' }}
          className="px-2 pb-2 bg-ag-surface flex items-center justify-between gap-0.5 shrink-0"
        >
          <div className="flex items-center">
            <button
              type="button"
              onClick={handleClosePreserveDraft}
              className="md-icon-button max-[399px]:!size-9"
              aria-label={t(locale, 'close')}
            >
              <X className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              className="md-icon-button max-[399px]:!size-9"
              aria-label={t(locale, 'selUndo')}
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              className="md-icon-button max-[399px]:!size-9"
              aria-label={t(locale, 'selRedo')}
            >
              <Redo2 className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
              className="md-icon-button max-[399px]:!size-9"
              aria-label={locale === 'zh_CN' ? '缩小' : 'Zoom Out'}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-xs tabular-nums text-ag-secondary min-w-[34px] text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              className="md-icon-button max-[399px]:!size-9"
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
              className="md-button md-filled md-compact whitespace-nowrap max-[359px]:!size-9 max-[359px]:!p-0"
            >
              {applying ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span className="hidden min-[440px]:inline">{t(locale, 'selApply')}</span>
              <span className="hidden min-[360px]:inline min-[440px]:hidden">{locale === 'zh_CN' ? '附加' : 'Attach'}</span>
            </button>
          </div>
        </div>

        {/* Floating Toast Tip */}
        {floatingTip && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-4 py-2 rounded-xl bg-ag-text text-ag-bg text-sm shadow-panel">
            {floatingTip}
          </div>
        )}

        {/* Maximized Full-Bleed Canvas */}
        <div className="flex-1 bg-ag-bg overflow-auto flex items-center justify-center p-3">
          {interactiveCanvas}
        </div>

        {/* Selection actions directly above the drawing tool dock. */}
        <div className="px-2 py-1.5 bg-ag-surface flex items-center justify-between gap-2 shrink-0 max-[399px]:flex-wrap max-[399px]:gap-y-0">
          {editorMode === 'selection' && isBrushTool ? (
            <div className="flex items-center gap-2 flex-1 min-w-0 max-[399px]:basis-full">
              <span className="text-[11px] text-ag-muted shrink-0 tabular-nums w-9">{brushSize}px</span>
              <div className="flex-1 min-w-0">
                <RangeSlider ariaLabel={t(locale, 'selBrushSize')} min={4} max={240} value={brushSize} onChange={setBrushSize} />
              </div>
            </div>
          ) : (
            <span className="text-xs text-ag-muted truncate max-[399px]:basis-full max-[399px]:py-2">
              {editorMode === 'outpaint'
                ? locale === 'zh_CN'
                  ? '扩图模式 · 点击右下参数调节边距'
                  : 'Outpaint · Tap sliders for margins'
                : toolButtons.find((x) => x.id === tool)?.label}
            </span>
          )}

          <div className="flex items-center gap-0.5 shrink-0 max-[399px]:w-full max-[399px]:justify-around">
            {operationButtons}
            <div className="w-px h-4 bg-ag-active mx-1" />
            <button
              type="button"
              onClick={handleInvert}
              className="md-icon-button md-compact"
              aria-label={t(locale, 'selInvert')}
            >
              <Contrast className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="md-icon-button md-compact md-danger"
              aria-label={t(locale, 'selClear')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Drawing toolbar */}
        <div
          style={{ paddingBottom: 'max(0.5rem, var(--aritsia-inset-bottom, 0px))' }}
          className="px-2 pt-1.5 bg-ag-surface grid grid-cols-8 justify-items-center shrink-0"
        >
          {drawingButtons}
          {displayButtons}
        </div>

        {/* Slide-up Bottom Parameter Sheet */}
        {mobileSheetOpen && (
          <>
            <div className="fixed inset-0 z-30 bg-black/45" onClick={() => setMobileSheetOpen(false)} />
            <div
              style={{ paddingBottom: 'max(1rem, var(--aritsia-inset-bottom, 0px))' }}
              className="fixed bottom-0 left-0 right-0 z-40 max-h-[70dvh] overflow-y-auto rounded-t-[28px] bg-ag-elevated px-5 pt-3 shadow-panel animate-ag-fade-up"
            >
              <div className="w-8 h-1 rounded-full bg-ag-secondary/50 mx-auto mb-4" />
              {parameterControls}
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
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center px-2.5 sm:px-4"
    >
      <div className="md-dialog w-full max-w-[1120px] h-full max-h-[90dvh] flex flex-col overflow-hidden animate-ag-fade-up">
        {/* Strict 3-Zone Non-Crowding Header: Left (Title) | Center (Truncated File Name) | Right (Zoom & Actions) */}
        <div className="px-4 sm:px-5 py-3 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 shrink-0">
          {/* Left Zone */}
          <h3 className="text-base sm:text-lg font-medium text-ag-text shrink-0">
            {t(locale, 'selTitle')}
          </h3>

          {/* Center Zone: compresses strictly inside center without pushing left or right */}
          <div className="min-w-0 px-1 text-center sm:text-left">
            <div
              className="text-xs text-ag-secondary truncate"
              title={`${attachment.name} (${imgSize.w}×${imgSize.h})`}
            >
              {attachment.name} ({imgSize.w}×{imgSize.h})
            </div>
          </div>

          {/* Right Zone: never shrinks or wraps */}
          <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0 whitespace-nowrap">
            <button
              onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
              className="md-icon-button md-compact"
              aria-label={locale === 'zh_CN' ? '缩小' : 'Zoom out'}
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="text-[11.5px] sm:text-[12px] text-ag-secondary min-w-[38px] sm:w-12 text-center tabular-nums shrink-0">
              {Math.round(zoom * 100)}%
            </span>
            <button
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              className="md-icon-button md-compact"
              aria-label={locale === 'zh_CN' ? '放大' : 'Zoom in'}
            >
              <ZoomIn className="w-4 h-4" />
            </button>

            <div className="hidden sm:flex items-center gap-1">
              <div className="w-px h-4 bg-ag-border mx-1" />
              <button
                onClick={handleUndo}
                disabled={!canUndo}
                className="md-icon-button md-compact"
                title={t(locale, 'selUndo')}
              >
                <Undo2 className="w-4 h-4" />
              </button>
              <button
                onClick={handleRedo}
                disabled={!canRedo}
                className="md-icon-button md-compact"
                title={t(locale, 'selRedo')}
              >
                <Redo2 className="w-4 h-4" />
              </button>
              <button
                onClick={handleInvert}
                className="md-icon-button md-compact"
                title={t(locale, 'selInvert')}
              >
                <Contrast className="w-4 h-4" />
              </button>
              <button
                onClick={handleClear}
                className="md-icon-button md-compact md-danger"
                title={t(locale, 'selClear')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>

            <div className="w-px h-4 bg-ag-border mx-0.5 sm:mx-1 shrink-0" />
            <button
              onClick={handleClosePreserveDraft}
              className="md-icon-button md-compact"
              aria-label={t(locale, 'close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Secondary Quick-Actions Bar so Undo/Redo/Invert/Clear never crowd the 3-zone header */}
        <div className="flex sm:hidden flex-wrap items-center justify-evenly px-2 py-1.5 border-b border-ag-border shrink-0">
          <button
            onClick={handleUndo}
            disabled={!canUndo}
            className="md-button md-compact !px-1.5"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span>{t(locale, 'selUndo')}</span>
          </button>
          <button
            onClick={handleRedo}
            disabled={!canRedo}
            className="md-button md-compact !px-1.5"
          >
            <Redo2 className="w-3.5 h-3.5" />
            <span>{t(locale, 'selRedo')}</span>
          </button>
          <button
            onClick={handleInvert}
            className="md-button md-compact !px-1.5"
          >
            <Contrast className="w-3.5 h-3.5" />
            <span>{t(locale, 'selInvert')}</span>
          </button>
          <button
            onClick={handleClear}
            className="md-button md-compact md-danger !px-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t(locale, 'selClear')}</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0">
          {/* Left / Top Tool Controls */}
          <div className="w-full md:w-[276px] max-h-[34dvh] md:max-h-none shrink-0 border-b md:border-b-0 md:border-r border-ag-border p-4 overflow-y-auto space-y-4">
            <div role="group" aria-label={locale === 'zh_CN' ? '编辑模式' : 'Edit mode'} className="md-segmented md-compact w-full">
              <button
                type="button"
                onClick={() => setEditorMode('selection')}
                aria-pressed={editorMode === 'selection'}
                className="flex-auto"
              >
                {locale === 'zh_CN' ? '局部选区 / 蒙版' : 'Selection / Mask'}
              </button>
              <button
                type="button"
                onClick={() => setEditorMode('outpaint')}
                aria-pressed={editorMode === 'outpaint'}
                className="flex-auto"
              >
                <Maximize2 className="w-3 h-3" />
                <span>{locale === 'zh_CN' ? '画布扩图' : 'Outpaint'}</span>
              </button>
            </div>

            {editorMode === 'selection' && (
              <>
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-sm font-medium">{locale === 'zh_CN' ? '工具' : 'Tools'}</h4>
                    <button
                      type="button"
                      onClick={() => setShowMaskOverlay((v) => !v)}
                      aria-pressed={showMaskOverlay}
                      className="md-chip"
                      title={locale === 'zh_CN' ? '切换蒙版叠加显示' : 'Toggle mask overlay'}
                    >
                      {showMaskOverlay ? <Eye size={16} /> : <EyeOff size={16} />}
                      {locale === 'zh_CN' ? '蒙版显示' : 'Overlay'}
                    </button>
                  </div>
                  {toolButtons.map((tb) => (
                    <button
                      key={tb.id}
                      type="button"
                      onClick={() => setTool(tb.id)}
                      aria-pressed={tool === tb.id}
                      className="ag-toolbar-action w-full !justify-start !min-h-10"
                    >
                      {tb.icon}
                      <span>{tb.label}</span>
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {opModeButtons.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setOpMode(m.id)}
                      aria-pressed={opMode === m.id}
                      className="md-chip !px-1"
                    >
                      <SelectionModeIcon mode={m.id} className="size-4" />
                      {m.label}
                    </button>
                  ))}
                </div>
              </>
            )}
            {parameterControls}
          </div>

          {/* Interactive Canvas */}
          <div className="flex-1 bg-ag-bg overflow-auto flex items-center justify-center p-6">
            {interactiveCanvas}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 flex flex-wrap items-center justify-end gap-2 shrink-0">
          <button
            onClick={handleClosePreserveDraft}
            className="md-button"
          >
            {t(locale, 'selCancel')}
          </button>
          <button
            onClick={handleApply}
            disabled={applying}
            className="md-button md-filled"
          >
            {applying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{t(locale, 'selApply')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
