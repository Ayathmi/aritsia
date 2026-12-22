import { dialog, ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import { buildRedactedTraceExport } from '../checkpoint-manager'
import { assertAuthorizedSender } from '../ipc-guard'
import type { IpcServices } from './services'
import { getMainWindow } from './windows'

export function registerCheckpointsHandlers(
  { storage, checkpointManager }: Pick<IpcServices, 'storage' | 'checkpointManager'>
): void {
  ipcMain.handle('checkpoint:list', (ev, sessionId?: string) => {
    assertAuthorizedSender(ev)
    return checkpointManager.list(sessionId)
  })

  ipcMain.handle(
    'checkpoint:exportTrace',
    async (ev, payload: { sessionId: string; format: 'json' | 'html' }) => {
      assertAuthorizedSender(ev)
      const sess = storage.getSession(payload.sessionId)
      if (!sess) return { canceled: true }
      const content = buildRedactedTraceExport({
        sessionTitle: sess.title,
        sessionId: sess.id,
        events: sess.traceEvents || [],
        format: payload.format
      })
      const ext = payload.format === 'html' ? 'html' : 'json'
      const win = getMainWindow()
      const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(storage.getStorageRoot(), `aritsia_trace_${Date.now()}.${ext}`),
        filters: [
          {
            name: payload.format === 'html' ? 'HTML Report (*.html)' : 'JSON Trace (*.json)',
            extensions: [ext]
          }
        ]
      })
      if (saveRes.canceled || !saveRes.filePath) return { canceled: true }
      fs.writeFileSync(saveRes.filePath, content, 'utf-8')
      return { canceled: false, outputPath: saveRes.filePath }
    }
  )
}
