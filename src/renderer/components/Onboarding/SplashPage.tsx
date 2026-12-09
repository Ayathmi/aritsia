import React, { useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface SplashPageProps {
  onNext: () => void
}

// 5 selectable aurora hues: Red, Blue, Green, Yellow, Purple
const AURORA_HUES: Array<[number, number, number]> = [
  [255, 72, 114],  // Red
  [66, 152, 255],  // Blue
  [52, 228, 156],  // Green
  [255, 212, 78],  // Yellow
  [182, 96, 255]   // Purple
]

function lerpHue(phase: number): [number, number, number] {
  const n = AURORA_HUES.length
  const wrapped = ((phase % n) + n) % n
  const i0 = Math.floor(wrapped)
  const i1 = (i0 + 1) % n
  const f = wrapped - i0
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

    const width = 720
    const height = 320

    // Layer 1 (Bottom): Colorful aurora sine waves buffer
    const layer1Aurora = document.createElement('canvas')
    layer1Aurora.width = width
    layer1Aurora.height = height
    const l1Ctx = layer1Aurora.getContext('2d')!

    // Pre-blurred frosted copy of Layer 1 for wide-feather acrylic diffusion through Layer 2
    const layer1Frosted = document.createElement('canvas')
    layer1Frosted.width = width
    layer1Frosted.height = height
    const frostCtx = layer1Frosted.getContext('2d')!

    // Layer 2 (Middle): Wide-spaced, large-feather fluted glass raster operating ONLY on Layer 1 below it
    const layer2Raster = document.createElement('canvas')
    layer2Raster.width = width
    layer2Raster.height = height
    const l2Ctx = layer2Raster.getContext('2d')!

    // Pre-bake feathered vertical acrylic louver shading overlay (wider pitch 26px + soft large feather)
    const louverOverlay = document.createElement('canvas')
    louverOverlay.width = width
    louverOverlay.height = height
    const ovCtx = louverOverlay.getContext('2d')!
    const colPitch = 26
    ovCtx.save()
    ovCtx.filter = 'blur(3.2px)'
    for (let x = -colPitch; x < width + colPitch; x += colPitch) {
      const ribGrad = ovCtx.createLinearGradient(x, 0, x + colPitch, 0)
      ribGrad.addColorStop(0.0, 'rgba(0, 0, 0, 0.56)')
      ribGrad.addColorStop(0.16, 'rgba(255, 255, 255, 0.14)')
      ribGrad.addColorStop(0.36, 'rgba(255, 255, 255, 0.04)')
      ribGrad.addColorStop(0.68, 'rgba(0, 0, 0, 0.06)')
      ribGrad.addColorStop(0.88, 'rgba(0, 0, 0, 0.44)')
      ribGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.56)')
      ovCtx.fillStyle = ribGrad
      ovCtx.fillRect(x, 0, colPitch, height)
    }
    ovCtx.restore()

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
        // Exact zero envelope at u=0 & u=1 so both waves share identical left/right Y endpoints
        const env = Math.pow(Math.sin(u * Math.PI), 1.45)
        const y = midY + Math.sin(u * Math.PI * 2 * freq + elapsed + phaseOffset) * amp * env
        pts.push({ x, y, u, env })
      }
      return pts
    }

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
        const nx = -dy / len
        const ny = dx / len
        // Thick in the center, finely tapered to both ends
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
      }

      const elapsed = (now - startTime) * 0.00115
      const midY = height / 2
      const marginX = 76

      const wave1 = computeWavePoints(elapsed, 0, 1.35, 58, marginX, midY)
      const wave2 = computeWavePoints(elapsed * 0.96, Math.PI, 1.35, 58, marginX, midY)

      // Smooth 5-hue aurora cycle for each wave (Red, Blue, Green, Yellow, Purple)
      const hueCycle = (now - startTime) * 0.00022
      const [r1, g1, b1] = lerpHue(hueCycle)
      const [r1b, g1b, b1b] = lerpHue(hueCycle + 1.2)
      const [r2, g2, b2] = lerpHue(hueCycle + 2.5)
      const [r2b, g2b, b2b] = lerpHue(hueCycle + 3.7)

      // =========================================================================
      // LAYER 1 (BOTTOM): Colorful Aurora Sine Waves
      // =========================================================================
      l1Ctx.clearRect(0, 0, width, height)
      l1Ctx.save()
      l1Ctx.globalCompositeOperation = 'lighter'

      const grad1 = l1Ctx.createLinearGradient(marginX, 0, width - marginX, 0)
      grad1.addColorStop(0, `rgba(${r1}, ${g1}, ${b1}, 0)`)
      grad1.addColorStop(0.22, `rgba(${r1}, ${g1}, ${b1}, 0.78)`)
      grad1.addColorStop(0.54, `rgba(${r1b}, ${g1b}, ${b1b}, 0.92)`)
      grad1.addColorStop(0.8, `rgba(${r1}, ${g1}, ${b1}, 0.74)`)
      grad1.addColorStop(1, `rgba(${r1b}, ${g1b}, ${b1b}, 0)`)

      const grad2 = l1Ctx.createLinearGradient(marginX, 0, width - marginX, 0)
      grad2.addColorStop(0, `rgba(${r2}, ${g2}, ${b2}, 0)`)
      grad2.addColorStop(0.2, `rgba(${r2}, ${g2}, ${b2}, 0.75)`)
      grad2.addColorStop(0.5, `rgba(${r2b}, ${g2b}, ${b2b}, 0.88)`)
      grad2.addColorStop(0.78, `rgba(${r2}, ${g2}, ${b2}, 0.72)`)
      grad2.addColorStop(1, `rgba(${r2b}, ${g2b}, ${b2b}, 0)`)

      // Wide ambient aurora veil + vivid mid curtain + luminous colorful sine body
      drawTaperedRibbon(l1Ctx, wave1, 56, grad1, 40, 0.82)
      drawTaperedRibbon(l1Ctx, wave2, 56, grad2, 40, 0.78)
      drawTaperedRibbon(l1Ctx, wave1, 24, grad1, 18, 0.72)
      drawTaperedRibbon(l1Ctx, wave2, 24, grad2, 18, 0.68)
      drawTaperedRibbon(l1Ctx, wave1, 8, grad1, 7, 0.58)
      drawTaperedRibbon(l1Ctx, wave2, 8, grad2, 7, 0.55)
      l1Ctx.restore()

      // =========================================================================
      // LAYER 2 (MIDDLE): Wide-Spaced, Large-Feather Acrylic Fluted Glass Raster
      // Affects ONLY Layer 1 underneath it (refraction + large frosted feathering)
      // =========================================================================
      frostCtx.clearRect(0, 0, width, height)
      frostCtx.save()
      frostCtx.filter = 'blur(10px)'
      frostCtx.drawImage(layer1Aurora, 0, 0)
      frostCtx.restore()

      l2Ctx.clearRect(0, 0, width, height)
      // Cylindrical refraction across wide 26px vertical fluted-glass columns with soft horizontal feather
      for (let x = 0; x < width; x += colPitch) {
        const srcX = Math.max(0, Math.min(width - colPitch, x - 7))
        l2Ctx.save()
        l2Ctx.filter = 'blur(4.5px)'
        l2Ctx.drawImage(layer1Frosted, srcX, 0, colPitch + 10, height, x - 2, 0, colPitch + 4, height)
        l2Ctx.restore()
      }

      // Overlay the large-feather vertical frosted acrylic louver ribs
      l2Ctx.drawImage(louverOverlay, 0, 0)

      // Large feathered elliptical mask so the fluted raster panel blends softly into obsidian black
      l2Ctx.save()
      l2Ctx.globalCompositeOperation = 'destination-in'
      const featherMask = l2Ctx.createRadialGradient(
        width / 2,
        midY,
        28,
        width / 2,
        midY,
        width * 0.48
      )
      featherMask.addColorStop(0.0, 'rgba(255,255,255,1)')
      featherMask.addColorStop(0.55, 'rgba(255,255,255,0.88)')
      featherMask.addColorStop(0.82, 'rgba(255,255,255,0.34)')
      featherMask.addColorStop(1.0, 'rgba(255,255,255,0)')
      l2Ctx.fillStyle = featherMask
      l2Ctx.fillRect(0, 0, width, height)
      l2Ctx.restore()

      // =========================================================================
      // LAYER 3 (TOP): Pure White Fluorescent Feathered Tapered Sine Waves
      // Placed above Layer 2 so the raster affects ONLY the aurora below it
      // =========================================================================
      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, width, height)

      // Composite Bottom (Aurora) diffused through Middle (Fluted Glass Raster)
      ctx.drawImage(layer2Raster, 0, 0, width, height)

      // Draw Top Layer: Feathered, tapered fluorescent sine waves (white in dark mode, deep ink in light mode)
      const isLightMode = document.documentElement.classList.contains('light')
      const topRgb = isLightMode ? '24,28,42' : '255,255,255'
      const makeTopFadeGrad = (peakAlpha: number) => {
        const g = ctx.createLinearGradient(marginX, 0, width - marginX, 0)
        g.addColorStop(0, `rgba(${topRgb},0)`)
        g.addColorStop(0.08, `rgba(${topRgb},${peakAlpha * 0.52})`)
        g.addColorStop(0.24, `rgba(${topRgb},${peakAlpha})`)
        g.addColorStop(0.76, `rgba(${topRgb},${peakAlpha})`)
        g.addColorStop(0.92, `rgba(${topRgb},${peakAlpha * 0.52})`)
        g.addColorStop(1, `rgba(${topRgb},0)`)
        return g
      }

      const drawWhiteFluorescentWave = (pts: typeof wave1, intensity: number) => {
        drawTaperedRibbon(ctx, pts, 16, makeTopFadeGrad(0.26 * intensity), 16, 1)
        drawTaperedRibbon(ctx, pts, 6.8, makeTopFadeGrad(0.65 * intensity), 6, 1)
        drawTaperedRibbon(ctx, pts, 3.1, makeTopFadeGrad(0.96 * intensity), 1.6, 1)
        drawTaperedRibbon(ctx, pts, 1.4, makeTopFadeGrad(1.0 * intensity), 0.5, 1)
      }

      drawWhiteFluorescentWave(wave2, 0.92)
      drawWhiteFluorescentWave(wave1, 1.0)

      ctx.restore()
      animId = requestAnimationFrame(render)
    }

    animId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(animId)
  }, [])

  return (
    <div className="flex-1 flex flex-col items-center justify-center relative overflow-hidden bg-[#09090b] select-none px-4">
      {/* Positioned slightly above vertical center */}
      <div className="flex flex-col items-center -mt-8 sm:-mt-12 z-10 animate-ag-fade-up w-full max-w-[720px]">
        <canvas ref={canvasRef} className="mb-4 w-full max-w-[720px] aspect-[720/320] h-auto" />

        <h1 className="text-[22px] sm:text-[28px] font-medium tracking-[0.02em] text-white/95 text-center mb-2">
          {t(locale, 'splashSubtitle')}
        </h1>
        <p className="text-[11.5px] sm:text-[12.5px] tracking-[0.14em] uppercase text-ag-muted mb-8 sm:mb-10 text-center">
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
