import { ipcMain } from 'electron'
import type { AppSettings } from '@shared/types'
import type { IpcServices } from './services'

type SettingsServices = Pick<
  IpcServices,
  | 'storage'
  | 'usageStore'
  | 'mcpManager'
  | 'historyStore'
  | 'checkpointManager'
  | 'taskQueue'
>

export function registerSettingsHandlers(services: SettingsServices): void {
  const {
    storage,
    usageStore,
    mcpManager,
    historyStore,
    checkpointManager,
    taskQueue
  } = services

  ipcMain.handle('settings:get', () => storage.getSettings())

  ipcMain.handle('settings:update', (event, patch: Partial<AppSettings>, options?: { verifySecrets?: boolean }) => {
    try {
      const updated = storage.updateSettings(patch, options)
      if (patch.mcpServers !== undefined) {
        void mcpManager.syncServers(updated.mcpServers || [])
      }
      if (typeof patch.maxConcurrentTasks === 'number') {
        taskQueue.setMaxConcurrency(patch.maxConcurrentTasks)
      }
      return updated
    } finally {
      event.sender.send('security:secretStatusChanged')
    }
  })

  ipcMain.handle('settings:migrateStorage', async (_ev, newRoot: string) => {
    const updated = storage.migrateStorageRoot(newRoot)
    usageStore.reload()
    historyStore.setStorageRoot(storage.getStorageRoot())
    checkpointManager.setStorageRoot(storage.getStorageRoot())
    return updated
  })
}
