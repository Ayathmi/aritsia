/// <reference types="vite/client" />
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { PdfScreenshotCapture, PdfScreenshotImage, PdfScreenshotOptions } from '@shared/pdf-screenshots'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const MAX_PAGES = 12
const MAX_PDF_BYTES = 32 * 1024 * 1024
const MAX_PAGE_EDGE = 1600
const MAX_STITCH_PIXELS = 12_000_000

function encode(canvas: HTMLCanvasElement): PdfScreenshotImage {
  return {
    base64: canvas.toDataURL('image/png').slice('data:image/png;base64,'.length),
    width: canvas.width,
    height: canvas.height
  }
}

function stitch(canvases: HTMLCanvasElement[]): PdfScreenshotImage {
  const rawWidth = Math.max(...canvases.map((canvas) => canvas.width))
  const rawHeight = canvases.reduce((sum, canvas) => sum + canvas.height, 0)
  const scale = Math.min(1, 12000 / rawHeight, Math.sqrt(MAX_STITCH_PIXELS / (rawWidth * rawHeight)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(rawWidth * scale))
  canvas.height = Math.max(1, Math.ceil(rawHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  let y = 0
  for (const page of canvases) {
    ctx.drawImage(page, 0, y * scale, page.width * scale, page.height * scale)
    y += page.height
  }
  return encode(canvas)
}

export async function capturePdfScreenshots(
  url: string,
  options: Pick<PdfScreenshotOptions, 'pageIndexes' | 'longScreenshot' | 'scale'>
): Promise<PdfScreenshotCapture> {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Unable to open PDF')
  if (Number(response.headers.get('Content-Length')) > MAX_PDF_BYTES) throw new Error('PDF exceeds 32 MB')
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength > MAX_PDF_BYTES) throw new Error('PDF exceeds 32 MB')

  const loading = getDocument({ data: new Uint8Array(bytes), enableXfa: false })
  const canvases: HTMLCanvasElement[] = []
  const pages: PdfScreenshotCapture['pages'] = []
  try {
    const pdf = await loading.promise
    const pageNumbers = options.pageIndexes?.length
      ? [...new Set(options.pageIndexes)].filter((page) => Number.isInteger(page) && page >= 1 && page <= pdf.numPages)
      : Array.from({ length: Math.min(pdf.numPages, MAX_PAGES) }, (_, index) => index + 1)
    if (!pageNumbers.length) throw new Error('Select at least one valid PDF page')
    const requestedScale = options.scale ?? 1.5
    const scale = Number.isFinite(requestedScale) ? Math.max(0.5, Math.min(2, requestedScale)) : 1.5
    for (const pageNumber of pageNumbers.slice(0, MAX_PAGES)) {
      const page = await pdf.getPage(pageNumber)
      const size = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(scale, MAX_PAGE_EDGE / Math.max(size.width, size.height)) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Canvas unavailable')
      try {
        await page.render({ canvas, canvasContext: ctx, viewport, background: '#fff' }).promise
        pages.push({ index: pageNumber - 1, ...encode(canvas) })
        if (options.longScreenshot) canvases.push(canvas)
        else canvas.width = canvas.height = 0
      } finally {
        page.cleanup()
      }
    }
    return { pages, long: canvases.length ? stitch(canvases) : null }
  } finally {
    for (const canvas of canvases) canvas.width = canvas.height = 0
    await loading.destroy()
  }
}
