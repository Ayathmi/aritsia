import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentTask } from '../src/shared/agent-task'
import { createDefaultSettings } from '../src/core/pure-engine'
import { TaskCenter } from '../src/renderer/components/Tasks/TaskCenter'

const task: AgentTask = {
  id: 'active', sessionId: 's', workspaceId: 'w', agentId: 's', userItemId: 'request',
  title: 'Cover art', model: 'text', imageModel: 'image', mode: 'auto_generate',
  status: 'waiting', limits: {}, plan: { targetImages: 4 },
  operations: [{
    id: 'copy', agentId: 's', name: 'copy_image', label: 'cover.png', fingerprint: 'copy',
    state: 'waiting', startedAt: 2,
    pending: {
      args: '{}', mode: 'auto_generate',
      ask: { kind: 'confirmation', question: 'Copy cover?', askId: 'ask', options: ['Allow', 'Deny'], status: 'pending', createdAt: 2 }
    }
  }],
  images: 2, calls: 3, tokens: 50, estimatedUSD: 0.02, createdAt: 1, updatedAt: 2
}
const history: AgentTask = { ...task, id: 'done', title: 'Backdrop', status: 'completed', operations: [], updatedAt: 3 }

function render(tasks: AgentTask[], compact = false, plan = false) {
  vi.stubGlobal('window', { aritsia: { platform: compact ? 'android' : 'win32' } })
  const state = {
    settings: { ...createDefaultSettings('/test'), locale: compact ? 'zh_CN' : 'en_US' },
    mainView: plan ? 'task_plan' : 'tasks',
    sessions: [{ id: 's', workspaceId: 'w', agentTasks: tasks }],
    activeSessionId: 's', workspaces: [{ id: 'w', name: 'Art', primaryFolder: '/art' }],
    queuedDecisions: [], activeTextTasks: {}, composerPrompt: 'Draw a new cover'
  }
  selectState.mockImplementation(selector => selector ? selector(state) : state)
  return renderToStaticMarkup(<TaskCenter compact={compact} />)
}

const selectState = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/store/useAppStore', () => ({ useAppStore: selectState }))
afterEach(() => vi.unstubAllGlobals())

it('shows the active task alongside history and keeps approvals and progress available', () => {
  const html = render([history, task])
  expect(html).not.toContain('<dialog')
  expect(html.indexOf('Cover art')).toBeLessThan(html.indexOf('Backdrop'))
  expect(html).toContain('2 / 4')
  expect(html).toContain('Copy cover?')
  expect(html).toContain('Allow')
  expect(html).toContain('Deny')
  expect(html).toContain('Open chat')
  expect(html).toContain('Review and resume')
})

it('opens compact layouts on the list without mounting the approval or action buttons', () => {
  const html = render([task, history], true)
  expect(html).toContain('当前任务')
  expect(html).toContain('历史任务')
  expect(html).toContain('Cover art')
  expect(html).not.toContain('Copy cover?')
  expect(html).not.toContain('调整额度并续作')
})

it('keeps completed tasks accessible without controls for an active run', () => {
  const html = render([history])
  expect(html).toContain('Backdrop')
  expect(html).toContain('Open chat')
  expect(html).not.toContain('Review and resume')
  expect(html).not.toContain('>Stop<')
})

it('uses just the empty state label when the list is empty', () => {
  const html = render([], true)
  expect(html).toContain('暂无任务')
  expect(html).not.toContain('可从对话框')
})

it('opens a full-page authorization form directly from the composer even without prior tasks', () => {
  const html = render([], true, true)
  expect(html).not.toContain('<dialog')
  expect(html).toContain('任务授权')
  expect(html).toContain('Draw a new cover')
  expect(html).toContain('批准并开始')
  expect(html).not.toContain('暂无任务')
})
