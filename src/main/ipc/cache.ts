import { ipcMain } from 'electron'
import { assertAuthorizedSender } from '../ipc-guard'
import type { IpcServices } from './services'

export function registerCacheHandlers(
  { storage, cacheManager }: Pick<IpcServices, 'storage' | 'cacheManager'>
): void {
  ipcMain.handle('cache:getStats', (ev) => {
    assertAuthorizedSender(ev)
    return cacheManager.getStats()
  })

  ipcMain.handle('cache:clear', (ev, includeBackups = false) => {
    assertAuthorizedSender(ev)
    return cacheManager.clear(Boolean(includeBackups))
  })

  ipcMain.handle('cache:prune', (ev, maxCacheMb?: number) => {
    assertAuthorizedSender(ev)
    const limit = typeof maxCacheMb === 'number' ? maxCacheMb : storage.getSettings().maxCacheMb || 1024
    return cacheManager.pruneToQuota(limit, false)
  })
}
