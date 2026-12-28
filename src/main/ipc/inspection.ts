import { ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AttachmentItem, ImageInspectResult, OfficeDocInfo, PsdInspectResult } from '@shared/types'
import { guessOfficeMimeType, isMarkdownFile, isOfficeDocFile } from '@shared/models'
import { checkMarkdownSize, makeMarkdownAttachment } from '../../core/markdown-file'
import type { IpcServices } from './services'

export function registerInspectionHandlers(
  { storage, python }: Pick<IpcServices, 'storage' | 'python'>
): void {
  ipcMain.handle(
    'art:inspectFile',
    async (_ev, filePath: string): Promise<AttachmentItem> => {
      const absPath = path.resolve(filePath)
      const ext = path.extname(absPath).toLowerCase()
      const name = path.basename(absPath)
      const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

      if (isMarkdownFile(absPath)) {
        const { locale } = storage.getSettings()
        const stat = await fs.promises.stat(absPath)
        if (!stat.isFile()) throw new Error(locale === 'zh_CN' ? '请选择 Markdown 文件' : 'Select a Markdown file.')
        checkMarkdownSize(stat.size, locale)
        return makeMarkdownAttachment(id, name, absPath, await fs.promises.readFile(absPath), locale)
      }

      if (ext === '.psd' || ext === '.psb') {
        const psdInfo = await python.call<PsdInspectResult>('inspect_psd', {
          psd_path: absPath,
          thumb_dir: storage.getCacheDir(),
          lazy_preview: ext === '.psb'
        })
        return {
          id,
          kind: 'psd',
          name,
          path: psdInfo.previewPath || absPath,
          sourcePath: absPath,
          mimeType: 'image/vnd.adobe.photoshop',
          width: psdInfo.width,
          height: psdInfo.height,
          psdInfo,
          selectedLayerIds: [],
          psdApplyStyles: storage.getSettings().applyPsdStylesByDefault
        }
      }

      if (ext === '.pdf') {
        const stat = fs.existsSync(absPath) ? fs.statSync(absPath) : null
        const officeInfo: OfficeDocInfo = {
          path: absPath,
          name,
          format: 'pdf',
          category: 'pdf',
          legacy: false,
          pageCount: 1,
          summaryText: `PDF Document (${name}, ${stat ? Math.round(stat.size / 1024) : 0} KB) — Open in Document Studio to view pages, extract text, or capture screenshots.`,
          previewPath: null
        }
        return {
          id,
          kind: 'office',
          name,
          path: absPath,
          sourcePath: absPath,
          mimeType: 'application/pdf',
          officeInfo
        }
      }

      if (isOfficeDocFile(absPath)) {
        const officeInfo = await python.call<OfficeDocInfo>('inspect_office_doc', {
          file_path: absPath,
          thumb_dir: storage.getCacheDir(),
          render_preview: true
        })
        return {
          id,
          kind: 'office',
          name,
          path: officeInfo.previewPath || absPath,
          sourcePath: absPath,
          mimeType: guessOfficeMimeType(absPath),
          officeInfo
        }
      }

      const imgInfo = await python.call<ImageInspectResult>('inspect_image', {
        file_path: absPath
      })
      const mimeMap: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.bmp': 'image/bmp'
      }

      return {
        id,
        kind: 'image',
        name,
        path: absPath,
        sourcePath: absPath,
        mimeType: mimeMap[ext] || 'image/png',
        width: imgInfo.width,
        height: imgInfo.height,
        hasAlpha: imgInfo.hasAlpha,
        hasTransparentPixels: imgInfo.hasTransparentPixels,
        is8BitPng: imgInfo.is8BitPng,
        isAnimatedGif: imgInfo.isAnimated,
        frameCount: imgInfo.frameCount
      }
    }
  )
}
