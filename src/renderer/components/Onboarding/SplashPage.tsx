import React, { useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface SplashPageProps {
  onNext: () => void
}

// 5 selectable aurora hues: Red, Blue, Green, Yellow, Purple
const AURORA_HUES: Array<[number, number, number]> = [
  [255, 74, 114],  // Red
  [68, 152, 255],  // Blue
  [54, 226, 154],  // Green
  [255, 212, 82],  // Yellow
  [180, 96, 255]   // Purple
]

function lerpHue(phase: number): [number, number, number] {
  const n = AURORA_HUES.length
  const wrapped = ((phase % n) + n) % n
  const i0 = Math.floor(wrapped)
  const i1 = (i0 + 1) % n
  const f = wrapped - i0
  // Smoothstep easing between hues
  const s = f * f * (3 - 2 * f)
  const c0 = AURORA_HUES[i0]
  const c1 = AURORA_HUES[i1]
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * s),
    Math.round(c0[1] + (c1[1] - c0[1]) * s),
    Math.round(c0[2] + (c1[2] - c0[2]) * s)
  ]
}

export const SplashPage: React.FC<SplashPageProps> = ({ onNext }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const width = 680
    const height = 300

    // Offscreen buffers for fluted-glass rasterized aurora glow
    const auroraRaw = document.createElement('canvas')
    auroraRaw.width = width
    auroraRaw.height = height
    const aCtx = auroraRaw.getContext('2d')!

    const flutedCanvas = document.createElement('canvas')
    flutedCanvas.width = width
    flutedCanvas.height = height
    const fCtx = flutedCanvas.getContext('2d')!

    let animId = 0
    const startTime = performance.now()

    const computeWavePoints = (
      elapsed: number,
      phaseOffset: number,
      freq: number,
      amp: number,
      marginX: number,
      midY: number,
      steps = 160
    ) => {
      const span = width - marginX * 2
      const pts: Array<{ x: number; y: number; u: number; env: number }> = []
      for (let i = 0; i <= steps; i++) {
        const u = i / steps
        const x = marginX + u * span
        // Exact zero envelope at u=0 and u=1 -> both waves converge to IDENTICAL Y on left & right endpoints!
        const env = Math.pow(Math.sin(u * Math.PI), 1.45)
        const y = midY + Math.sin(u * Math.PI * 2 * freq + elapsed + phaseOffset) * amp * env
        pts.push({ x, y, u, env })
      }
      return pts
    }

    /**
     * Draw a tapered ribbon polygon (thick in middle, razor-fine at both ends)
     * with feathered horizontal end fade and optional blur filter.
     */
    const drawTaperedRibbon = (
      targetCtx: CanvasRenderingContext2D,
      pts: Array<{ x: number; y: number; u: number; env: number }>,
      maxHalfWidth: number,
      fillStyle: string | CanvasGradient,
      blurPx: number,
      globalAlpha = 1
    ) => {
      const upper: Array<{ x: number; y: number }> = []
      const lower: Array<{ x: number; y: number }> = []

      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]
        const prev = pts[Math.max(0, i - 1)]
        const next = pts[Math.min(pts.length - 1, i + 1)]
        const dx = next.x - prev.x
        const dy = next.y - prev.y
        const len = Math.hypot(dx, dy) || 1
        // Unit normal perpendicular to curve
        const nx = -dy / len
        const ny = dx / len
        // Smooth bell profile: thick in center (u=0.5), tapers cleanly to hairline at u=0 & u=1
        const taper = Math.pow(Math.sin(p.u * Math.PI), 1.35)
        const hw = 0.25 + maxHalfWidth * taper
        upper.push({ x: p.x + nx * hw, y: p.y + ny * hw })
        lower.push({ x: p.x - nx * hw, y: p.y - ny * hw })
      }

      targetCtx.save()
      targetCtx.globalAlpha = globalAlpha
      if (blurPx > 0) {
        targetCtx.filter = `blur(${blurPx}px)`
      }
      targetCtx.fillStyle = fillStyle
      targetCtx.beginPath()
      targetCtx.moveTo(upper[0].x, upper[0].y)
      for (let i = 1; i < upper.length; i++) {
        targetCtx.lineTo(upper[i].x, upper[i].y)
      }
      for (let i = lower.length - 1; i >= 0; i--) {
        targetCtx.lineTo(lower[i].x, lower[i].y)
      }
      targetCtx.closePath()
      targetCtx.fill()
      targetCtx.restore()
    }

    const render = (now: number) => {
      const dpr = window.devicePixelRatio || 1
      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr
        canvas.height = height * dpr
        canvas.style.width = `${width}px`
        canvas.style.height = `${height}px`
      }

      const elapsed = (now - startTime) * 0.00115
      const midY = height / 2
      const marginX = 68

      // Wave 1 & Wave 2 share exact midY endpoints on both left and right
      const wave1 = computeWavePoints(elapsed, 0, 1.35, 56, marginX, midY)
      const wave2 = computeWavePoints(elapsed * 0.96, Math.PI, 1.35, 56, marginX, midY)

      // Smoothly cycle each wave's aurora color across the 5 hues (Red, Blue, Green, Yellow, Purple)
      const hueCycle = (now - startTime) * 0.00022
      const [r1, g1, b1] = lerpHue(hueCycle)
      const [r1b, g1b, b1b] = lerpHue(hueCycle + 1.15)
      const [r2, g2, b2] = lerpHue(hueCycle + 2.5)
      const [r2b, g2b, b2b] = lerpHue(hueCycle + 3.65)

      // --- STEP A: Render rich dual-wave aurora curtains onto auroraRaw ---
      aCtx.clearRect(0, 0, width, height)
      aCtx.save()
      aCtx.globalCompositeOperation = 'lighter'

      const grad1 = aCtx.createLinearGradient(marginX, 0, width - marginX, 0)
      grad1.addColorStop(0, `rgba(${r1}, ${g1}, ${b1}, 0)`)
      grad1.addColorStop(0.25, `rgba(${r1}, ${g1}, ${b1}, 0.72)`)
      grad1.addColorStop(0.55, `rgba(${r1b}, ${g1b}, ${b1b}, 0.85)`)
      grad1.addColorStop(0.8, `rgba(${r1}, ${g1}, ${b1}, 0.65)`)
      grad1.addColorStop(1, `rgba(${r1b}, ${g1b}, ${b1b}, 0)`)

      const grad2 = aCtx.createLinearGradient(marginX, 0, width - marginX, 0)
      grad2.addColorStop(0, `rgba(${r2}, ${g2}, ${b2}, 0)`)
      grad2.addColorStop(0.22, `rgba(${r2}, ${g2}, ${b2}, 0.68)`)
      grad2.addColorStop(0.5, `rgba(${r2b}, ${g2b}, ${b2b}, 0.82)`)
      grad2.addColorStop(0.78, `rgba(${r2}, ${g2}, ${b2}, 0.65)`)
      grad2.addColorStop(1, `rgba(${r2b}, ${g2b}, ${b2b}, 0)`)

      // Wide atmospheric aurora plume + inner vibrant aurora core
      drawTaperedRibbon(aCtx, wave1, 46, grad1, 34, 0.78)
      drawTaperedRibbon(aCtx, wave2, 46, grad2, 34, 0.75)
      drawTaperedRibbon(aCtx, wave1, 20, grad1, 14, 0.62)
      drawTaperedRibbon(aCtx, wave2, 20, grad2, 14, 0.58)
      aCtx.restore()

      // --- STEP B: Pass aurora ONLY through fluted vertical raster + frosted acrylic glass ---
      fCtx.clearRect(0, 0, width, height)
      const colW = 12
      for (let x = 0; x < width; x += colW) {
        // Horizontal refraction shift inside each vertical glass rib (authentic fluted acrylic look)
        const srcX = Math.max(0, Math.min(width - colW, x - 3))
        fCtx.save()
        fCtx.filter = 'blur(1.5px)'
        fCtx.drawImage(auroraRaw, srcX, 0, colW + 4, height, x, 0, colW, height)
        fCtx.restore()

        // Acrylic / frosted glass vertical slat shading (bright left rib edge + dark gap line)
        const ribGrad = fCtx.createLinearGradient(x, 0, x + colW, 0)
        ribGrad.addColorStop(0, 'rgba(255, 255, 255, 0.13)')
        ribGrad.addColorStop(0.22, 'rgba(255, 255, 255, 0.03)')
        ribGrad.addColorStop(0.76, 'rgba(0, 0, 0, 0.08)')
        ribGrad.addColorStop(0.94, 'rgba(0, 0, 0, 0.42)')
        ribGrad.addColorStop(1, 'rgba(0, 0, 0, 0.55)')
        fCtx.fillStyle = ribGrad
        fCtx.fillRect(x, 0, colW, height)
      }

      // Soft radial vignette mask so fluted acrylic grid melts seamlessly into pitch-black background
      fCtx.save()
      fCtx.globalCompositeOperation = 'destination-in'
      const maskGrad = fCtx.createRadialGradient(
        width / 2,
        midY,
        40,
        width / 2,
        midY,
        width * 0.46
      )
      maskGrad.addColorStop(0, 'rgba(255,255,255,1)')
      maskGrad.addColorStop(0.68, 'rgba(255,255,255,0.82)')
      maskGrad.addColorStop(1, 'rgba(255,255,255,0)')
      fCtx.fillStyle = maskGrad
      fCtx.fillRect(0, 0, width, height)
      fCtx.restore()

      // --- STEP C: Composite fluted aurora + feathered tapered white fluorescent sine wave bodies ---
      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, width, height)

      // 1. Fluted glass rasterized aurora glow layer
      ctx.drawImage(flutedCanvas, 0, 0, width, height)

      // 2. Feathered, tapered white fluorescent sine waves ON TOP (untouched by raster grid!)
      const makeWhiteFadeGrad = (peakAlpha: number) => {
        const g = ctx.createLinearGradient(marginX, 0, width - marginX, 0)
        g.addColorStop(0, `rgba(255,255,255,0)`)
        g.addColorStop(0.08, `rgba(255,255,255,${peakAlpha * 0.55})`)
        g.addColorStop(0.24, `rgba(255,255,255,${peakAlpha})`)
        g.addColorStop(0.76, `rgba(255,255,255,${peakAlpha})`)
        g.addColorStop(0.92, `rgba(255,255,255,${peakAlpha * 0.55})`)
        g.addColorStop(1, `rgba(255,255,255,0)`)
        return g
      }

      const drawWhiteFeatheredWave = (pts: typeof wave1, intensity: number) => {
        // Wide soft feathered white fluorescent aura
        drawTaperedRibbon(ctx, pts, 14, makeWhiteFadeGrad(0.28 * intensity), 14, 1)
        // Mid feathered white glow
        drawTaperedRibbon(ctx, pts, 6.2, makeWhiteFadeGrad(0.68 * intensity), 5.5, 1)
        // Feathered tapered white core (thick middle, razor-fine tips)
        drawTaperedRibbon(ctx, pts, 3.0, makeWhiteFadeGrad(0.98 * intensity), 1.4, 1)
        // Inner bright filament
        drawTaperedRibbon(ctx, pts, 1.35, makeWhiteFadeGrad(1.0 * intensity), 0.5, 1)
      }

      drawWhiteFeatheredWave(wave2, 0.92)
      drawWhiteFeatheredWave(wave1, 1.0)

      ctx.restore()
      animId = requestAnimationFrame(render)
    }

    animId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(animId)
  }, [])

  return (
    <div className="flex-1 flex flex-col items-center justify-center relative overflow-hidden bg-[#09090b] select-none">
      {/* Positioned slightly above vertical center */}
      <div className="flex flex-col items-center -mt-12 z-10 animate-ag-fade-up">
        <canvas ref={canvasRef} className="mb-5 max-w-[92vw]" />

        <h1 className="text-[28px] font-medium tracking-[0.02em] text-white/95 text-center mb-2">
          {t(locale, 'splashSubtitle')}
        </h1>
        <p className="text-[12.5px] tracking-[0.14em] uppercase text-ag-muted mb-10">
          {locale === 'zh_CN' ? 'Art there, Boost here' : '加速此刻的重要灵感'}
        </p>

        <button
          onClick={onNext}
          className="px-8 py-2.5 rounded-full bg-white text-[#09090b] font-medium text-[14px] tracking-wide hover:bg-white/90 transition-all duration-200 shadow-[0_0_28px_rgba(255,255,255,0.2)] hover:shadow-[0_0_38px_rgba(255,255,255,0.34)] active:scale-[0.98]"
        >
          {t(locale, 'splashAction')}
        </button>
      </div>
    </div>
  )
}
