import { ipcMain } from 'electron'
import { assertAuthorizedSender } from '../ipc-guard'
import type { IpcServices } from './services'

export function registerHistoryHandlers(
  { storage, historyStore }: Pick<IpcServices, 'storage' | 'historyStore'>
): void {
  ipcMain.handle('history:list', (_ev, filter) => historyStore.list(filter))

  ipcMain.handle('history:add', (_ev, record) => historyStore.add(record))

  ipcMain.handle('history:updateTags', (_ev, id: string, tags: string[]) =>
    historyStore.updateTags(id, tags)
  )

  ipcMain.handle('history:delete', (_ev, id: string) => historyStore.delete(id))

  ipcMain.handle(
    'history:archiveBatch',
    (
      ev,
      payload: {
        workspaceId: string
        project: string
        role: string
        version: string
        template?: string
        items: Array<{
          imagePath: string
          name?: string
          size?: string
          role?: string
          version?: string
        }>
      }
    ) => {
      assertAuthorizedSender(ev)
      const ws = storage.getWorkspace(payload.workspaceId)
      const primaryFolder = ws?.primaryFolder || storage.getStorageRoot()
      return historyStore.archiveBatchAssets({
        workspacePrimaryFolder: primaryFolder,
        project: payload.project,
        role: payload.role,
        version: payload.version,
        template: payload.template,
        items: payload.items
      })
    }
  )
}
