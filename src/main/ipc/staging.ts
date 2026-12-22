import { ipcMain } from 'electron'
import path from 'path'
import { assertAuthorizedSender } from '../ipc-guard'
import type { IpcServices } from './services'

export function registerStagingHandlers(
  { audit, stagingManager }: Pick<IpcServices, 'audit' | 'stagingManager'>
): void {
  ipcMain.handle('staging:list', (ev, sessionId?: string) => {
    assertAuthorizedSender(ev)
    return stagingManager.list(sessionId)
  })

  ipcMain.handle('staging:commit', (ev, id: string) => {
    assertAuthorizedSender(ev)
    const res = stagingManager.commit(id)
    if (res.ok && res.targetPath) {
      audit.append({
        category: 'tool_call',
        action: 'staging_commit',
        target: res.targetPath,
        summary: `Committed staged write to ${path.basename(res.targetPath)}`,
        outcome: 'confirmed'
      })
    }
    return res
  })

  ipcMain.handle('staging:discard', (ev, id: string) => {
    assertAuthorizedSender(ev)
    return stagingManager.discard(id)
  })

  ipcMain.handle('staging:discardAll', (ev, sessionId?: string) => {
    assertAuthorizedSender(ev)
    return stagingManager.discardAll(sessionId)
  })
}
