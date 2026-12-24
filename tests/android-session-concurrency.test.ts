import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessions } from '../src/core/android/sessions'
import { createAgentControl } from '../src/core/android/agent-control'
import { createSubAgentTools } from '../src/core/android/subagent-tools'
import { createTasks } from '../src/core/android/tasks'
import type { ToolContext } from '../src/core/android/tool-context'
import { createDefaultSettings } from '../src/core/pure-engine'
import type { Session } from '../src/shared/types'
import type { AgentTask } from '../src/shared/agent-task'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function setup() {
  const files = new Map<string, string>()
  vi.stubGlobal('window', {
    AritsiaNative: {
      invoke(id: string, method: string, raw: string) {
        const { path, content } = JSON.parse(raw)
        queueMicrotask(() => {
          if (method === 'fs.writeText') files.set(path, content)
          const result = method === 'fs.readText' ? files.get(path) ?? null : true
          window.__aritsiaNativeResolve!(id, true, JSON.stringify(result))
        })
      }
    }
  })
  const settings = createDefaultSettings('/app')
  const loadSettings = async () => settings
  const open = () => createSessions(async () => ({
    storageRoot: '/app', cacheDir: '/cache', generatedDir: '/gen', psdLayerCacheDir: '/layers', apiLevel: 35, deviceModel: 'test'
  }), loadSettings)
  const store = open()
  const tasks = createTasks(() => false)
  const agent = createAgentControl(store, tasks, loadSettings)
  const root = await store.session.create({ workspaceId: 'ws', kind: 'chat' })
  const ctx: ToolContext = {
    textModel: 'text', imageModel: 'art', requestId: 'root', sessionId: root.id, agentId: root.id, itemId: 'assistant',
    settings, logAudit: vi.fn(), controlMode: 'auto_generate', workspaceId: 'ws',
    imageDefaults: { size: 'auto', n: 1, background: 'auto', quality: 'auto' },
    history: [], generatedImages: new Map(), generatedDir: '/gen', currentGoal: null,
    signal: new AbortController().signal, generatedCountThisTurn: 0
  }
  return { root, store, open, agent, tasks, ctx }
}

describe('Android session commits', () => {
  it('persists concurrent child creation, trace updates, failure and completion even with a stale renderer save', async () => {
    const { root, store, open, agent, tasks, ctx } = await setup()
    vi.spyOn(Date, 'now').mockReturnValue(5000)
    let ready!: () => void
    const bothStarted = new Promise<void>((resolve) => { ready = resolve })
    let finish!: () => void
    const gate = new Promise<void>((resolve) => { finish = resolve })
    let count = 0
    const children = createSubAgentTools(store, agent, tasks, async (req) => {
      if (++count === 2) ready()
      await gate
      if (req.history[0].content === 'fail') throw new Error('child error')
      return { text: 'done', reasoning: '', inlineImages: [],
        usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, reasoningTokens: 0 } }
    })
    const results = Promise.allSettled(['pass', 'fail'].map(task => children.spawn({ task }, ctx, undefined, vi.fn())))
    await bothStarted
    const [running] = await store.session.list()
    expect(running.subAgents).toHaveLength(2)
    expect(new Set(running.subAgents!.map(s => s.items[1].id)).size).toBe(2)
    finish()
    await Promise.all([
      results,
      store.session.save({ ...root, title: 'Rename', agentTasks: [
        { id: 'task', updatedAt: 5000, status: 'running', calls: 2 } as AgentTask
      ] }),
      ...['a', 'b', 'c'].map(id => agent.appendTraceEvent(root.id, {
        id, kind: 'point', agentId: root.id, pointType: 'user_input', timestamp: 5000, label: id
      }))
    ])
    expect((await results).map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    await store.session.save({ ...running, title: 'Final title' })
    const [reloaded] = await open().session.list()
    expect(reloaded.title).toBe('Final title')
    expect(reloaded.agentTasks).toMatchObject([{ id: 'task', calls: 2 }])
    expect(reloaded.subAgents?.map(s => s.status).sort()).toEqual(['completed', 'error'])
    expect(reloaded.subAgents?.every(s => !s.items.some(i => i.isStreaming))).toBe(true)
    expect(reloaded.subAgents?.find(s => s.status === 'completed')?.items[1].content).toBe('done')
    expect(reloaded.traceEvents?.filter(ev => ev.kind === 'edge' && ev.edgeType === 'spawn')).toHaveLength(2)
    expect(reloaded.traceEvents?.map(ev => ev.id)).toEqual(expect.arrayContaining(['a', 'b', 'c']))
    expect(tasks.subAgentControllers.size).toBe(0)
  })

  it('keeps a stop notice when the last in-flight render snapshot arrives late', async () => {
    const { root, store, open, agent, tasks, ctx } = await setup()
    let created!: (id: string) => void
    const started = new Promise<string>((resolve) => { created = resolve })
    const children = createSubAgentTools(store, agent, tasks, async (req) => {
      created(req.agentId!)
      return await new Promise<never>((_, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason)))
    })
    const completion = children.spawn({ task: 'test' }, ctx, undefined, vi.fn()).catch(e => e.name)
    const id = await started
    const [snapshot] = await store.session.list()
    const stop = await agent.stopSubAgent(root.id, id, 'user')
    expect(stop.ok).toBe(true)
    expect(await completion).toBe('AbortError')
    await store.session.save(snapshot)
    const [saved]: Session[] = await open().session.list()
    expect(saved.items.some(i => i.content.includes('SubAgent Stopped'))).toBe(true)
    expect(saved.subAgents?.[0].status).toBe('stopped')
    expect(saved.subAgents?.[0].items.some(i => i.isStreaming)).toBe(false)
    expect(saved.traceEvents?.some(ev => ev.kind === 'point' && ev.pointType === 'agent_stop')).toBe(true)
  })
})
