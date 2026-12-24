import { expect, it, vi } from 'vitest'
import { createTasks } from '../src/core/android/tasks'
import { createDefaultSettings } from '../src/core/pure-engine'
import { shareTask, TaskRun } from '../src/core/task-run'
import { registerCancellationHandlers } from '../src/main/ipc/cancellation'
import { aritsiaApi } from '../src/preload'

vi.mock('electron', () => {
  type Handler = (event: unknown, ...args: unknown[]) => boolean
  const handlers = new Map<string, Handler>()
  return {
    contextBridge: { exposeInMainWorld: vi.fn() },
    ipcMain: { handle: (name: string, handler: Handler) => handlers.set(name, handler) },
    ipcRenderer: { invoke: async (name: string, ...args: unknown[]) => handlers.get(name)!(null, ...args) }
  }
})
vi.mock('../src/core/native-protocol', () => ({ invokeNative: async () => true }))

function desktop() {
  const activeAbortControllers = new Map<string, AbortController>()
  registerCancellationHandlers({ activeAbortControllers })
  const start = (id: string) => {
    const ctrl = new AbortController()
    activeAbortControllers.set(id, ctrl)
    return { signal: ctrl.signal, finish: () => activeAbortControllers.delete(id) }
  }
  return { api: aritsiaApi.openai, start, activeAbortControllers }
}

it.each(['desktop', 'android'])('routes plan saves only to the active root request on %s', async platform => {
  const tasks = platform === 'desktop' ? desktop() : createTasks(() => false)
  const { api, start } = tasks
  const active = start('resumed', 'Task', 'text', 'session', 'agent')
  const child = start('child', 'Child', 'text', 'session', 'other')
  const plan = { maxCalls: 42, targetImages: 12 }
  expect(await api.saveTaskPlan('resumed', 'original', plan)).toBe(false)

  const settings = createDefaultSettings('/local')
  const payload = {
    requestId: 'original', workspaceId: 'ws', sessionId: 'session', itemId: 'item',
    agentId: 'agent', model: 'text', imageModel: 'image',
    history: [{ id: 'msg', createdAt: 1, role: 'user' as const, mode: 'text' as const, content: 'Task' }]
  }
  const prior = new TaskRun(payload, settings, undefined, new AbortController().signal, vi.fn())
  prior.task.status = 'paused'
  const run = new TaskRun({ ...payload, requestId: 'resumed', taskRun: { task: prior.task } },
    settings, undefined, active.signal, vi.fn())
  shareTask(active.signal, child.signal)
  const save = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  run.savePlan = save

  expect(await api.saveTaskPlan('original', 'original', plan)).toBe(false)
  expect(await api.saveTaskPlan('resumed', 'different', plan)).toBe(false)
  expect(await api.saveTaskPlan('child', 'original', plan)).toBe(false)
  expect(await api.saveTaskPlan('resumed', 'original', plan)).toBe(true)
  expect(await api.saveTaskPlan('resumed', 'original', plan)).toBe(false)
  // Cancellation can precede cleanup of the request registry.
  const controller = 'activeAbortControllers' in tasks
    ? tasks.activeAbortControllers.get('resumed') : tasks.subAgentControllers.get('agent')
  controller!.abort()
  expect(await api.saveTaskPlan('resumed', 'original', plan)).toBe(false)
  await api.abort('resumed')
  expect(await api.saveTaskPlan('resumed', 'original', plan)).toBe(false)
  expect(save.mock.calls).toEqual([[plan], [plan]])
  active.finish()
  child.finish()
})
