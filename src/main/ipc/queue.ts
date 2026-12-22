import { ipcMain } from 'electron'
import { assertAuthorizedSender } from '../ipc-guard'
import type { IpcServices } from './services'

export function registerQueueHandlers({ taskQueue }: Pick<IpcServices, 'taskQueue'>): void {
  ipcMain.handle('queue:list', (ev) => {
    assertAuthorizedSender(ev)
    return { paused: taskQueue.isPaused(), tasks: taskQueue.listTasks() }
  })

  ipcMain.handle('queue:pause', (ev) => {
    assertAuthorizedSender(ev)
    taskQueue.pause()
    return true
  })

  ipcMain.handle('queue:resume', (ev) => {
    assertAuthorizedSender(ev)
    taskQueue.resume()
    return true
  })

  ipcMain.handle('queue:cancel', (ev, taskId: string) => {
    assertAuthorizedSender(ev)
    return taskQueue.cancel(taskId)
  })
}
