import { ipcMain } from 'electron'
import type { IpcServices } from './services'

export function registerSelectionHandlers(
  { storage, python }: Pick<IpcServices, 'storage' | 'python'>
): void {
  ipcMain.handle(
    'art:extractSelection',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        sourceImagePath: string
        maskPngBase64: string
        cropToSelection: boolean
        featherPx?: number
        expandPx?: number
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const sess = storage.getSession(payload.sessionId)
      const outDir =
        ws && sess ? storage.getSessionAssetsDir(ws, sess) : storage.getCacheDir()
      return await python.call('extract_selection', {
        source_image_path: payload.sourceImagePath,
        mask_png_base64: payload.maskPngBase64,
        output_dir: outDir,
        crop_to_selection: payload.cropToSelection,
        feather_px: payload.featherPx ?? 0,
        expand_px: payload.expandPx ?? 0
      })
    }
  )

  ipcMain.handle(
    'art:prepareOutpaint',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        sourceImagePath: string
        padLeft: number
        padTop: number
        padRight: number
        padBottom: number
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const sess = storage.getSession(payload.sessionId)
      const outDir =
        ws && sess ? storage.getSessionAssetsDir(ws, sess) : storage.getCacheDir()
      return await python.call('prepare_outpaint_canvas', {
        source_image_path: payload.sourceImagePath,
        pad_left: payload.padLeft,
        pad_top: payload.padTop,
        pad_right: payload.padRight,
        pad_bottom: payload.padBottom,
        output_dir: outDir
      })
    }
  )
}
