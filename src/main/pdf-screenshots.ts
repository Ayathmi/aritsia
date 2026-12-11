import { BrowserWindow } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { savePdfCapture, type PdfScreenshotCapture, type PdfScreenshotOptions } from '@shared/pdf-screenshots'
import type { OfficeRenderResult } from '@shared/types'

export async function renderPdfOfficeScreenshots(
  filePath: string,
  { outputDir, ...options }: PdfScreenshotOptions
): Promise<OfficeRenderResult> {
  const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed())
  if (!win) throw new Error('The Aritsia window must be open to render PDF pages')
  const url = 'aritsia-file://local?path=' + encodeURIComponent(filePath)
  const script = 'window.__aritsiaCapturePdf(' + JSON.stringify(url) + ',' + JSON.stringify(options) + ')'
  const capture: PdfScreenshotCapture = await win.webContents.executeJavaScript(script)
  await fs.mkdir(outputDir, { recursive: true })
  return savePdfCapture(filePath, capture, async (name, base64) => {
    const target = path.join(outputDir, name)
    await fs.writeFile(target, Buffer.from(base64, 'base64'), { flag: 'wx' })
    return target
  })
}
