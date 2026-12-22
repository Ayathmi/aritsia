import { ipcMain } from 'electron'
import type { IpcServices } from './services'

export function registerCancellationHandlers(
  { activeAbortControllers }: Pick<IpcServices, 'activeAbortControllers'>
): void {
  ipcMain.handle('openai:abort', (_ev, requestId: string) => {
    const ctrl = activeAbortControllers.get(requestId)
    if (ctrl) {
      ctrl.abort()
      activeAbortControllers.delete(requestId)
      return true
    }
    return false
  })
}
