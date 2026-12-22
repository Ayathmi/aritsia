import { ipcMain } from 'electron'
import type { IpcServices } from './services'

export function registerRuntimeHandlers({ python }: Pick<IpcServices, 'python'>): void {
  ipcMain.handle('python:status', async () => {
    const current = python.getStatus()
    if (current.ready) return current
    try {
      return await python.start()
    } catch (err) {
      return {
        ready: false,
        pythonPath: current.pythonPath,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })
}
