import type { OfficeRenderResult } from './types'

export interface PdfScreenshotOptions {
  outputDir: string
  pageIndexes?: number[]
  longScreenshot?: boolean
  scale?: number
}

export interface PdfScreenshotImage {
  base64: string
  width: number
  height: number
}

export interface PdfScreenshotCapture {
  pages: Array<PdfScreenshotImage & { index: number }>
  long: PdfScreenshotImage | null
}

export async function savePdfCapture(
  filePath: string,
  capture: PdfScreenshotCapture,
  write: (name: string, base64: string) => Promise<string>
): Promise<OfficeRenderResult> {
  const name = 'pdf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)
  const pages: OfficeRenderResult['pages'] = []
  for (const page of capture.pages) {
    const label = 'Page ' + (page.index + 1)
    const path = await write(name + '_p' + (page.index + 1) + '.png', page.base64)
    pages.push({ index: page.index, label, path, width: page.width, height: page.height })
  }
  const longScreenshotPath = capture.long ? await write(name + '_long.png', capture.long.base64) : null
  return {
    path: filePath,
    category: 'pdf',
    pages,
    longScreenshotPath,
    longWidth: capture.long?.width ?? 0,
    longHeight: capture.long?.height ?? 0
  }
}
