import { ipcMain } from 'electron'
import type { Session } from '@shared/types'
import { mergeSessionActivity } from '@shared/session-activity'
import type { IpcServices } from './services'

export function registerWorkspaceHandlers({ storage }: Pick<IpcServices, 'storage'>): void {
  ipcMain.handle('workspace:list', () => storage.listWorkspaces())

  ipcMain.handle(
    'workspace:create',
    (_ev, input: { name?: string; folders: string[]; primaryFolder: string }) => {
      return storage.createWorkspace(input)
    }
  )

  ipcMain.handle(
    'workspace:update',
    (_ev, id: string, patch: Partial<Omit<import('@shared/types').Workspace, 'id' | 'createdAt'>>) => {
      return storage.updateWorkspace(id, patch)
    }
  )

  ipcMain.handle('workspace:delete', (_ev, id: string) => {
    storage.deleteWorkspace(id)
    return true
  })

  ipcMain.handle('workspace:scanFiles', (_ev, workspaceId: string) => {
    return storage.scanWorkspaceFiles(workspaceId)
  })

  ipcMain.handle('session:list', () => storage.listSessions())

  ipcMain.handle(
    'session:create',
    (_ev, input: { workspaceId: string; kind: 'flow' | 'chat'; title?: string }) => {
      return storage.createSession(input)
    }
  )

  ipcMain.handle('session:save', (_ev, session: Session) => {
    return storage.saveSession(mergeSessionActivity(storage.getSession(session.id), session))
  })

  ipcMain.handle('session:delete', (_ev, id: string) => {
    storage.deleteSession(id)
    return true
  })
}
