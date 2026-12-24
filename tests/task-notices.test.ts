import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Tray } from 'electron'
import { createTaskNotifier } from '../src/main/task-notifications'
import { createTasks } from '../src/core/android/tasks'
import { createHost } from '../src/core/android/host'
import { noticeText, notifyImage, TurnNotices, type TaskNotice } from '../src/core/task-notices'
import type { AgentTask } from '../src/shared/agent-task'
import type { TextStreamEvent } from '../src/shared/types'

vi.mock('electron', () => ({ app: {}, Notification: {} }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const context = { sessionId: 's1', agentId: 's1', itemId: 'i1', requestId: 'r1' }
const approval: TextStreamEvent = {
  ...context, agentId: 'child', type: 'ask_prompt',
  ask: { askId: 'ask', kind: 'confirmation', createdAt: 20, status: 'pending',
    question: '确认操作 · adobe_run_jsx\nprivate-script-body', options: ['yes', 'no'] }
}
const update = (status: AgentTask['status'], images = 7): TextStreamEvent => ({
  ...context, type: 'task_update',
  task: {
    id: 'task', workspaceId: 'ws', sessionId: 's1', agentId: 's1', userItemId: 'u1',
    title: 'Sprites', status, operations: [], calls: 8, images, plan: { targetImages: 12 },
    model: 'model', imageModel: 'image', mode: 'auto_generate', limits: {}, tokens: 0,
    estimatedUSD: 0, createdAt: 1, updatedAt: 1
  }
})

describe('task notification summaries', () => {
  it('removes credentials, paths, markdown blocks, hidden reasoning and URLs before truncation', () => {
    const safe = noticeText([
      'Complete', 'sk-abcd012345678901', 'api_key=private', 'Bearer tokenvalue',
      'https://example.com/secret', 'C:\\Users\\Owner\\Projects\\private.psd',
      '/data/data/myapp/file.docx', '<think>hidden</think>', '\x60\x60\x60js\nsnippet\x60\x60\x60'
    ].join('\n'))
    expect(safe).toContain('Complete')
    expect(safe).not.toMatch(/abcd|private|tokenvalue|example\.com|Projects|myapp|hidden|snippet|\n/)
    expect(Array.from(noticeText('😀'.repeat(200)))).toHaveLength(180)
  })

  it('reports quiet, rate-limited progress, emits one approval per ID and suppresses false completion', () => {
    vi.useFakeTimers()
    const notices: TaskNotice[] = []
    const task = new TurnNotices((notice) => notices.push(notice), true, 's1', null, 'model')
    task.observe(update('running'))
    vi.advanceTimersByTime(60_000)
    task.observe(update('running', 8))
    task.observe(update('running', 9))
    task.observe(approval)
    task.observe(approval)
    task.observe(update('waiting', 9))
    task.finish('Need user response')
    task.finish('Duplicate')
    expect(notices.map((n) => n.kind)).toEqual(['progress', 'approval', 'paused'])
    expect(notices[0].body).toContain('8/12 张图')
    expect(notices[1]).toMatchObject({ sessionId: 's1', agentId: 'child', onlyWhenBackground: false })
    expect(notices[1].body).toContain('adobe_run_jsx')
    expect(notices[1].body).not.toContain('private')
    expect(notices[2].title).toContain('等待批准')
  })

  it('distinguishes a stopped request from a failed or finished task', () => {
    const notify = vi.fn()
    const run = () => new TurnNotices(notify, false, 's1', null, 'model')
    run().finish('', 'ABORTED')
    expect(notify).not.toHaveBeenCalled()
    run().finish('', 'HTTP 403')
    run().finish('Finished.')
    expect(notify.mock.calls.map(([n]) => n.kind)).toEqual(['failed', 'completed'])
  })

  it('uses the task center wording in summaries for paused tasks', () => {
    const sent: TaskNotice[] = []
    const run = new TurnNotices(n => sent.push(n), true, 's1', null, 'model')
    const event = update('paused')
    event.task!.reason = 'image_budget'
    run.observe(event)
    run.finish('')
    expect(sent[0].body).toContain('超出生图额度')
  })

  it('targets the pending child even if the model continuation fails', () => {
    const sent: TaskNotice[] = []
    const run = new TurnNotices(n => sent.push(n), true, 's1', null, 'model')
    const event = update('waiting')
    event.task!.operations = [{
      id: 'op', name: 'adobe_run_jsx', label: 'script', fingerprint: 'abc', startedAt: 0,
      state: 'waiting', agentId: 'child', pending: { ask: approval.ask!, args: 'private', mode: 'auto_generate' }
    }]
    run.observe(event)
    run.finish('', 'HTTP 503')
    expect(sent[0]).toMatchObject({ kind: 'paused', agentId: 'child' })
    expect(sent[0].body).toContain('adobe_run_jsx')
    expect(sent[0].body).not.toContain('private')
  })

  it('keeps Windows balloon clicks attached to the visible task while replacing queued progress', () => {
    vi.useFakeTimers()
    const tray = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, displayBalloon: vi.fn(), removeBalloon: vi.fn()
    })
    const opened = vi.fn()
    const notify = createTaskNotifier(() => tray as unknown as Tray, () => true, () => false, opened, true)
    const item: TaskNotice = { sessionId: 'a', agentId: 'child', kind: 'approval', title: 'Aritsia', body: 'Confirm', onlyWhenBackground: false }
    notify(item)
    notify({ ...item, sessionId: 'b', kind: 'progress' })
    notify({ ...item, sessionId: 'b', kind: 'completed', body: 'done' })
    expect(tray.displayBalloon).toHaveBeenCalledOnce()
    tray.emit('balloon-click')
    expect(opened).toHaveBeenNthCalledWith(1, item)
    vi.advanceTimersByTime(200)
    expect(tray.displayBalloon.mock.calls[1][0].content).toBe('done')
    tray.emit('balloon-click')
    expect(opened.mock.calls[1][0].sessionId).toBe('b')
  })

  it('coalesces batch events and reports cumulative failures', () => {
    const sent: TaskNotice[] = []
    for (let i = 1; i <= 12; ++i) {
      notifyImage((n) => sent.push(n), true, {
        ...context, workspaceId: 'work', purpose: 'batch',
        params: { model: 'test', prompt: 'art', size: 'auto', quality: 'auto', background: 'auto', n: 1, attachments: [] },
        batch: { index: i, total: 12, failed: i > 1 ? 1 : 0 }
      }, 1)
    }
    expect(sent.map((n) => n.kind)).toEqual(['progress', 'failed'])
    expect(sent[1].body).toContain('12/12 项 · 失败 1')
  })

  it('retains an Android notification tap received before React mounts exactly once', () => {
    vi.stubGlobal('window', {})
    const host = createHost()
    const event = { kind: 'agent', sessionId: 's1', agentId: 'child' }
    window.__aritsiaNativeEvent!('native:navigate', JSON.stringify(event))
    const open = vi.fn()
    host.window.onTrayNavigate(open)()
    host.window.onTrayNavigate(open)()
    expect(open).toHaveBeenCalledExactlyOnceWith(event)
  })

  it('routes a spawned Android child approval through the parent to the native deep link', async () => {
    const events: { method: string; data: Record<string, unknown> }[] = []
    vi.stubGlobal('window', {
      AritsiaNative: {
        invoke(id: string, method: string, json: string) {
          events.push({ method, data: JSON.parse(json) })
          window.__aritsiaNativeResolve!(id, true, 'true')
        }
      }
    })
    const tasks = createTasks(() => true)
    const notice = new TurnNotices(tasks.notifyAndroid, true, 's1', null, 'model')
    const turn = tasks.start('r1', 'Running', 'model', 's1', undefined, notice)
    const unlink = tasks.followParent('child-request', 'r1')
    tasks.emitText({ ...approval, requestId: 'child-request' })
    unlink()
    await vi.waitFor(() => expect(events.some((e) => e.method === 'service.setRunningTasks')).toBe(true))
    turn.finish()
    await vi.waitFor(() => expect(events.at(-1)?.data.count).toBe(0))
    expect(events.find((e) => e.method === 'notify.show')?.data)
      .toMatchObject({ kind: 'approval', sessionId: 's1', agentId: 'child' })
    expect(JSON.stringify(events)).not.toContain('private-script-body')
  })
})
