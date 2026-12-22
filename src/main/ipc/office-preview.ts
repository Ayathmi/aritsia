import { ipcMain } from 'electron'
import path from 'path'
import type { OfficeRenderResult } from '@shared/types'
import { officeMaxPages } from '../../core/office-tools'
import { renderPdfOfficeScreenshots } from '../pdf-screenshots'
import type { IpcServices } from './services'

export function registerOfficePreviewHandlers(
  { storage, python }: Pick<IpcServices, 'storage' | 'python'>
): void {
  ipcMain.handle(
    'art:renderOfficeScreenshots',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        filePath: string
        maxPages?: number
        includeLongScreenshot?: boolean
      }
    ): Promise<OfficeRenderResult> => {
      const safeSession = (payload.sessionId || 'draft').replace(/[^a-z0-9_-]/gi, '_')
      const outDir = path.join(storage.getCacheDir(), 'office_renders', safeSession)
      if (payload.filePath.toLowerCase().endsWith('.pdf')) {
        return renderPdfOfficeScreenshots(payload.filePath, {
          outputDir: outDir,
          pageIndexes: Array.from({ length: officeMaxPages(payload.maxPages, 30) }, (_, index) => index + 1),
          longScreenshot: payload.includeLongScreenshot ?? true
        })
      }
      return await python.call<OfficeRenderResult>('render_office_screenshots', {
        file_path: payload.filePath,
        output_dir: outDir,
        max_pages: payload.maxPages ?? 30,
        include_long_screenshot: payload.includeLongScreenshot ?? true
      })
    }
  )
}
