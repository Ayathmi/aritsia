import { dialog, ipcMain } from 'electron'
import path from 'path'
import type { AttachmentItem } from '@shared/types'
import { assertAuthorizedSender } from '../ipc-guard'
import type { IpcServices } from './services'
import { getMainWindow } from './windows'

export function registerPsdHandlers(
  { storage, python, audit }: Pick<IpcServices, 'storage' | 'python' | 'audit'>
): void {
  ipcMain.handle(
    'art:exportPsdLayers',
    async (
      _ev,
      payload: {
        workspaceId: string
        sessionId: string
        psdPath: string
        layerIds: string[]
        applyStyles: boolean
        keepCanvasSize: boolean
      }
    ): Promise<AttachmentItem[]> => {
      // Item #5: Store extracted PSD layer/group cache in LocalLow cache dir (NOT workspace folder),
      // and use the cached PNG as the attachment's primary path & sourcePath.
      const outDir = storage.getPsdLayerCacheDir(payload.sessionId)

      const exported = await python.call<
        Array<{
          layerId: string
          layerName: string
          isGroup: boolean
          applyStyles: boolean
          outputPath: string
          width: number
          height: number
        }>
      >('export_psd_layers', {
        psd_path: payload.psdPath,
        layer_ids: payload.layerIds,
        output_dir: outDir,
        apply_styles: payload.applyStyles,
        keep_canvas_size: payload.keepCanvasSize
      })

      return exported.map((e) => ({
        id: `att_psd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'psd_layer',
        name: `${e.layerName}.png`,
        path: e.outputPath,
        sourcePath: e.outputPath,
        originPsdPath: payload.psdPath,
        mimeType: 'image/png',
        width: e.width,
        height: e.height,
        hasAlpha: true,
        psdLayerId: e.layerId,
        psdLayerName: e.layerName,
        psdApplyStyles: e.applyStyles
      }))
    }
  )

  ipcMain.handle(
    'art:renderPsdLayerThumb',
    async (_ev, payload: { psdPath: string; layerId: string; maxSize?: number }) => {
      return await python.call('render_psd_layer_thumb', {
        psd_path: payload.psdPath,
        layer_id: payload.layerId,
        thumb_dir: storage.getCacheDir(),
        max_size: payload.maxSize ?? 320
      })
    }
  )

  ipcMain.handle('art:listPsdBackups', async (_ev, payload: { sourcePsdPath: string }) => {
    const backupDir = path.join(storage.getCacheDir(), 'psd_backups')
    return await python.call('list_psd_backups', {
      source_psd_path: payload.sourcePsdPath,
      backup_dir: backupDir
    })
  })

  ipcMain.handle(
    'art:restorePsdBackup',
    async (ev, payload: { backupPath: string; targetPsdPath: string }) => {
      assertAuthorizedSender(ev)
      const backupDir = path.join(storage.getCacheDir(), 'psd_backups')
      const res = await python.call<Record<string, unknown>>('restore_psd_backup', {
        backup_path: payload.backupPath,
        target_psd_path: payload.targetPsdPath,
        backup_dir: backupDir
      })
      audit.append({
        category: 'rollback',
        action: 'restore_psd_backup',
        target: payload.targetPsdPath,
        summary: `Restored PSD backup ${path.basename(payload.backupPath)} -> ${path.basename(payload.targetPsdPath)}`,
        outcome: 'confirmed'
      })
      return res
    }
  )

  ipcMain.handle(
    'art:mergeToPsd',
    async (
      _ev,
      payload: {
        workspaceId: string
        sourcePsdPath: string
        imagePath: string
        mode: 'save_as' | 'overwrite'
        layerName: string
        placement: 'fit_canvas' | 'selection_bbox' | 'center' | 'original'
        offsetX?: number
        offsetY?: number
        targetWidth?: number
        targetHeight?: number
        opacity?: number
        targetGroupId?: string
        targetLayerId?: string
        insertPosition?: 'top' | 'above_layer' | 'below_layer' | 'replace_layer' | 'clipping_mask'
        blendMode?: string
        clipping?: boolean
        nameTemplate?: string
        roleName?: string
        partName?: string
        expectedMtimeMs?: number
        backupRetention?: number
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const settings = storage.getSettings()
      let targetPsdPath = payload.sourcePsdPath

      if (payload.mode === 'save_as') {
        const win = getMainWindow()
        const srcStem = path.basename(payload.sourcePsdPath, path.extname(payload.sourcePsdPath))
        const defaultDir = ws?.primaryFolder || path.dirname(payload.sourcePsdPath)
        const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
          defaultPath: path.join(defaultDir, `${srcStem}_aritsia.psd`),
          filters: [{ name: 'Photoshop Document (*.psd)', extensions: ['psd'] }]
        })
        if (saveRes.canceled || !saveRes.filePath) {
          return { canceled: true }
        }
        targetPsdPath = saveRes.filePath
      }

      const backupDir = path.join(storage.getCacheDir(), 'psd_backups')
      const result = await python.call<Record<string, unknown>>('merge_image_into_psd', {
        source_psd_path: payload.sourcePsdPath,
        image_path: payload.imagePath,
        target_psd_path: targetPsdPath,
        mode: payload.mode,
        layer_name: payload.layerName,
        placement: payload.placement,
        offset_x: payload.offsetX ?? 0,
        offset_y: payload.offsetY ?? 0,
        target_width: payload.targetWidth ?? null,
        target_height: payload.targetHeight ?? null,
        opacity: payload.opacity ?? 255,
        target_group_id: payload.targetGroupId || null,
        target_layer_id: payload.targetLayerId || null,
        insert_position: payload.insertPosition || 'top',
        blend_mode: payload.blendMode || 'normal',
        clipping: Boolean(payload.clipping),
        name_template: payload.nameTemplate || null,
        role_name: payload.roleName || null,
        part_name: payload.partName || null,
        expected_mtime_ms: payload.expectedMtimeMs ?? null,
        backup_dir: backupDir,
        backup_retention: payload.backupRetention ?? settings.psdBackupRetention ?? 5
      })

      audit.append({
        category: 'psd_write',
        action: `merge_${payload.mode}`,
        target: targetPsdPath,
        summary: `Merged layer "${String(result.layerName || payload.layerName)}" (${payload.insertPosition || 'top'}) into ${path.basename(targetPsdPath)}`,
        outcome: 'allowed'
      })

      return { canceled: false, ...result }
    }
  )
}
