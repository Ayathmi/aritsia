import { savePdfCapture, type PdfScreenshotOptions } from '@shared/pdf-screenshots'
import type { OfficeRenderResult } from '@shared/types'
import { invokeNative } from './native-protocol'
import { joinPath } from './path-utils'

export async function renderPdfOfficeScreenshotsAndroid(
  filePath: string,
  { outputDir, ...options }: PdfScreenshotOptions
): Promise<OfficeRenderResult> {
  const { capturePdfScreenshots } = await import('./pdf-screenshots')
  const url = 'https://appassets.androidplatform.net/local-file?path=' + encodeURIComponent(filePath)
  const capture = await capturePdfScreenshots(url, options)
  return savePdfCapture(filePath, capture, async (name, base64) => {
    const target = joinPath(outputDir, name)
    await invokeNative('fs.writeBase64', { path: target, base64 })
    return target
  })
}
