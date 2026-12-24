import { clipboard, dialog, ipcMain, nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'fs'
import path from 'path'
import { assertAuthorizedSender, assertNonEmptyString } from '../ipc-guard'
import type { IpcServices } from './services'
import { getMainWindow } from './windows'

export function registerExportHandlers(
  { storage, python }: Pick<IpcServices, 'storage' | 'python'>
): void {
  ipcMain.handle(
    'art:exportLayeredSvg',
    async (event, payload: { workspaceId: string; svgPath: string }) => {
      assertAuthorizedSender(event)
      const ws = storage.getWorkspace(assertNonEmptyString(payload?.workspaceId, 'workspaceId'))
      const source = assertNonEmptyString(payload?.svgPath, 'svgPath')
      if (!ws) throw new Error('Workspace not found')
      const root = storage.getWorkspaceGeneratedDir(ws)
      const relative = path.relative(root, source)
      if (!/^(?:batch-[a-zA-Z0-9]+[\\/])?gen_[\w-]+\.svg$/.test(relative)) {
        throw new Error('Expected a generated SVG in this workspace')
      }
      const result = await dialog.showSaveDialog(getMainWindow() ?? undefined!, {
        defaultPath: path.join(ws.primaryFolder || storage.getStorageRoot(), path.basename(source)),
        filters: [{ name: 'Layered SVG (*.svg)', extensions: ['svg'] }]
      })
      if (result.canceled || !result.filePath) return { canceled: true }
      // Copy the original bytes, including embedded images and editable text.
      const file = path.join(fs.realpathSync.native(root), relative)
      if (fs.realpathSync.native(file) !== file) throw new Error('Unexpected SVG link')
      await fs.promises.copyFile(file, result.filePath)
      return { canceled: false, outputPath: result.filePath }
    }
  )

  ipcMain.handle(
    'art:exportPng',
    async (
      _ev,
      payload: {
        workspaceId: string
        imagePath: string
        suggestedName?: string
        model?: string
        prompt?: string
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const settings = storage.getSettings()
      const win = getMainWindow()
      const defaultDir = ws?.primaryFolder || storage.getStorageRoot()
      const defaultName = payload.suggestedName || `aritsia_${Date.now()}.png`

      // Explorer defaults to Workspace Primary Folder per spec!
      const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(defaultDir, defaultName),
        filters: [{ name: 'PNG Image (*.png)', extensions: ['png'] }]
      })
      if (saveRes.canceled || !saveRes.filePath) {
        return { canceled: true }
      }

      fs.mkdirSync(path.dirname(saveRes.filePath), { recursive: true })
      if (settings.embedAiProvenanceMetadata || settings.watermarkExportedImages) {
        const stagedPath = path.join(path.dirname(saveRes.filePath), `.aritsia-${randomUUID()}.png`)
        try {
          await python.call('apply_ai_provenance_png', {
            source_path: payload.imagePath,
            output_path: stagedPath,
            embed_metadata: Boolean(settings.embedAiProvenanceMetadata),
            model: payload.model || 'AI',
            prompt_summary: (payload.prompt || '').slice(0, 240),
            add_watermark: Boolean(settings.watermarkExportedImages),
            watermark_text: 'AI Generated · Aritsia'
          })
          fs.renameSync(stagedPath, saveRes.filePath)
        } finally {
          fs.rmSync(stagedPath, { force: true })
        }
      } else {
        fs.copyFileSync(payload.imagePath, saveRes.filePath)
      }
      return { canceled: false, outputPath: saveRes.filePath }
    }
  )

  ipcMain.handle(
    'art:exportDataUrlPng',
    async (
      _ev,
      payload: { workspaceId: string; dataUrl: string; suggestedName?: string }
    ): Promise<{ canceled: boolean; outputPath?: string }> => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const win = getMainWindow()
      const defaultDir = ws?.primaryFolder || storage.getStorageRoot()
      const defaultName = payload.suggestedName || `aritsia_doc_${Date.now()}.png`

      const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(defaultDir, defaultName),
        filters: [{ name: 'PNG Image (*.png)', extensions: ['png'] }]
      })
      if (saveRes.canceled || !saveRes.filePath) {
        return { canceled: true }
      }

      const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
      fs.mkdirSync(path.dirname(saveRes.filePath), { recursive: true })
      fs.writeFileSync(saveRes.filePath, Buffer.from(rawB64, 'base64'))
      return { canceled: false, outputPath: saveRes.filePath }
    }
  )

  ipcMain.handle('art:copyImageDataUrl', (event, payload: { dataUrl: string }) => {
    assertAuthorizedSender(event)
    const dataUrl = assertNonEmptyString(payload?.dataUrl, 'dataUrl', 48 * 1024 * 1024)
    if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('Expected a PNG image')
    const image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) throw new Error('Invalid PNG image')
    clipboard.writeImage(image)
  })

  ipcMain.handle(
    'art:stageDataUrlPng',
    async (
      _ev,
      payload: { sessionId: string; dataUrl: string; suggestedName?: string }
    ): Promise<{ path: string }> => {
      const safeSession = (payload.sessionId || 'draft').replace(/[^a-zA-Z0-9_-]/g, '_')
      const safeName = (payload.suggestedName || `office_capture_${Date.now()}.png`)
        .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_')
        .replace(/\.png$/i, '')
      const outDir = path.join(storage.getCacheDir(), 'office_captures', safeSession)
      fs.mkdirSync(outDir, { recursive: true })
      const outPath = path.join(outDir, `${safeName}_${crypto.randomUUID()}.png`)
      const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
      fs.writeFileSync(outPath, Buffer.from(rawB64, 'base64'))
      return { path: outPath }
    }
  )
}
