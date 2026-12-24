import type { TaskPlan } from '@shared/agent-task'
import { saveTaskPlan } from '../../core/task-control'
import { taskFor } from '../../core/task-run'
import { ipcMain } from 'electron'
import type { IpcServices } from './services'

export function registerCancellationHandlers(
  { activeAbortControllers }: Pick<IpcServices, 'activeAbortControllers'>
): void {
  ipcMain.handle('openai:pauseTask', (_ev, requestId: string) => {
    const ctrl = activeAbortControllers.get(requestId)
    return !!ctrl && !!taskFor(ctrl.signal)?.pause()
  })
  ipcMain.handle('openai:saveTaskPlan', (_ev, requestId: string, taskId: string, plan: TaskPlan) =>
    saveTaskPlan(activeAbortControllers.get(requestId)?.signal, taskId, plan))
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
