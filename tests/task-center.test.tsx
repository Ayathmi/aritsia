import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentTask } from '../src/shared/agent-task'
import type { BudgetLimits } from '../src/shared/types'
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

function render(tasks: AgentTask[], compact = false, plan = false, budgetLimits?: BudgetLimits) {
  vi.stubGlobal('window', { aritsia: { platform: compact ? 'android' : 'win32' } })
  const state = {
    settings: { ...createDefaultSettings('/test'), locale: compact ? 'zh_CN' : 'en_US', budgetLimits },
    mainView: plan ? 'task_plan' : 'tasks',
    sessions: [{ id: 's', workspaceId: 'w', agentTasks: tasks }],
    activeSessionId: 's', workspaces: [{ id: 'w', name: 'Art', primaryFolder: '/art' }],
    queuedDecisions: [], activeTextTasks: tasks.some(t => t.status === 'running') ? { s: { requestId: 'run' } } : {},
    composerPrompt: 'Draw a new cover'
  }
  selectState.mockImplementation(selector => selector ? selector(state) : state)
  return renderToStaticMarkup(<TaskCenter compact={compact} />)
}

const selectState = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/store/useAppStore', () => ({ useAppStore: selectState }))
afterEach(() => vi.unstubAllGlobals())

function input(html: string, name: string) {
  return html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0]
}

it('shows the active task alongside history and keeps approvals and progress available', () => {
  const html = render([history, task])
  expect(html).not.toContain('<dialog')
  expect(html.indexOf('Cover art')).toBeLessThan(html.indexOf('Backdrop'))
  expect(html).toContain('2 / 4')
  expect(html).toContain('Copy cover?')
  expect(html).toContain('Allow')
  expect(html).toContain('Deny')
  expect(html).toContain('Open chat')
  expect(html).toContain('Task limits')
  expect(html).toContain('>Continue<')
  expect(html).toContain('>Save<')
  expect(html).not.toContain('Review and resume')
  expect(html).not.toContain('Confirm and resume')
  expect(html.indexOf('</form>')).toBeLessThan(html.indexOf('>Continue<'))
})

it.each(['paused', 'failed'] as const)('edits a %s task without bundling unknown-output confirmations with a save', status => {
  const html = render([{
    ...task, status, plan: { outputFolder: 'covers', allowImageCopies: true, maxCalls: 8 },
    operations: [{ ...task.operations[0], pending: undefined, state: 'unknown' }]
  }])
  expect(html).toContain('value="covers"')
  expect(html).toContain('name="copies"')
  expect(html).toContain('value="8"')
  expect(html).toContain('>Save<')
  expect(html).toContain('>Continue<')
  expect(html).toContain('Missing outputs verified unexecuted')
  expect(html.indexOf('</form>')).toBeLessThan(html.indexOf('Missing outputs verified unexecuted'))
})

it('edits only six quotas for a running task, displaying pending and effective targets separately', () => {
  const html = render([{
    ...task, status: 'running', operations: [],
    limits: { maxImagesPerTask: 6, maxToolCallsPerTask: 10, maxTokensPerTask: 100, maxCostPerSession: 2 },
    pendingLimits: { maxImagesPerTask: 4, maxToolCallsPerTask: 3, maxTokensPerTask: 50, maxCostPerSession: 1 },
    plan: { ...task.plan, outputFolder: 'covers', maxCalls: 3, maxTokens: 50, maxUSD: 1, perImageUSD: 0.1, batchSize: 2 }
  }])
  expect(html).toContain('2 / 6')
  expect(html).toContain('3 / 10')
  expect(html).toContain('50 / 100')
  expect(html).toContain('$0.0200 / $2')
  expect(html).toContain('Applies next step')
  expect(html.match(/type="number"/g)).toHaveLength(6)
  for (const [name, min, value] of [['images', '2', '4'], ['calls', '3', '3'], ['tokens', '50', '50']]) {
    const field = input(html, name)
    expect(field).toContain(`min="${min}"`)
    expect(field).toContain(`value="${value}"`)
  }
  expect(html).toContain('automatic image generation')
  expect(html).not.toMatch(/name="(folder|image|copies|docs|mcp)"/)
  expect(html).toContain('>Save<')
  expect(html).toContain('>Pause<')
  expect(html).not.toContain('>Continue<')
})

it('shows inherited limits as placeholders without converting them into task-specific values', () => {
  const html = render([{ ...task, plan: undefined }], false, false,
    { maxToolCallsPerTask: 10, maxTokensPerTask: 100, maxCostPerSession: 5 })
  for (const [name, limit] of [['calls', '10'], ['tokens', '100'], ['maxUSD', '5']]) {
    const field = input(html, name)
    expect(field).toContain(`placeholder="${limit}"`)
    expect(field).toContain('value=""')
  }
})

it('keeps a previously exceeded token limit valid when saving other settings', () => {
  const html = render([{ ...task, status: 'paused', tokens: 120, plan: { maxTokens: 100 } }])
  expect(input(html, 'tokens')).toContain('min="100"')
  expect(input(html, 'tokens')).toContain('value="100"')
})

it('opens compact layouts on the list without mounting the approval or action buttons', () => {
  const html = render([task, history], true)
  expect(html).toContain('当前任务')
  expect(html).toContain('历史任务')
  expect(html).toContain('Cover art')
  expect(html).not.toContain('Copy cover?')
  expect(html).not.toContain('>继续<')
  expect(html).not.toContain('>保存<')
})

it('keeps completed tasks accessible without controls for an active run', () => {
  const html = render([history])
  expect(html).toContain('Backdrop')
  expect(html).toContain('Open chat')
  expect(html).not.toContain('>Continue<')
  expect(html).not.toContain('>Save<')
  expect(html).not.toContain('<form')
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
  const calls = input(html, 'calls')
  expect(calls).toContain('placeholder="不限"')
  expect(calls).not.toContain('required')
  expect(html).not.toMatch(/max="(5000|10000)"/)
  expect(html).not.toContain('暂无任务')
})
