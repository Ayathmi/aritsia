import { describe, it, expect } from 'vitest'
import {
  detectModelVendor,
  filterImageModels,
  filterTextModels,
  getModelContextLimit,
  normalizeBaseUrl,
  OFFICIAL_OPENAI_BASE_URL,
  resolveModelProfile
} from '../src/shared/models'
import { AUTO_RETRY_DELAYS_MS, withAutoRetry } from '../src/main/retry'
import {
  createInitialQueueState,
  enqueueImageResult,
  onTextPhaseTransition
} from '../src/shared/timelineQueue'
import { buildStatsOverview } from '../src/main/usage-store'
import {
  CONTROL_MODE_ORDER,
  getAllowedToolNames,
  getChatCompletionsTools,
  getResponsesApiTools,
  SAFE_AGENT_TOOL_SPECS
} from '../src/shared/agent-tools'
import { isPathInsideAllowedRoots } from '../src/main/agent-executor'
import type { TimelineItem, UsageRecord } from '../src/shared/types'

describe('OpenAI model filtering & endpoints', () => {
  const sampleModels = [
    'gpt-5',
    'gpt-4.1',
    'gpt-4o',
    'o3-mini',
    'gpt-image-1',
    'gpt-image-1.5',
    'chatgpt-image-latest',
    'text-embedding-3-large',
    'whisper-1'
  ]

  it('filters image models strictly to IDs containing "image"', () => {
    const imgs = filterImageModels(sampleModels)
    expect(imgs).toEqual(['chatgpt-image-latest', 'gpt-image-1', 'gpt-image-1.5'])
    expect(imgs.every((m) => m.toLowerCase().includes('image'))).toBe(true)
  })

  it('filters text models strictly excluding any ID containing "image"', () => {
    const txts = filterTextModels(sampleModels)
    expect(txts).toEqual(['gpt-4.1', 'gpt-4o', 'gpt-5', 'o3-mini'])
    expect(txts.some((m) => m.toLowerCase().includes('image'))).toBe(false)
  })

  it('uses official OpenAI endpoint when custom base URL switch is OFF', () => {
    expect(normalizeBaseUrl(false, 'https://custom.proxy/v1')).toBe(OFFICIAL_OPENAI_BASE_URL)
    expect(normalizeBaseUrl(true, 'https://custom.proxy/v1///')).toBe('https://custom.proxy/v1')
  })

  it('provides accurate context window sizes and respects custom model profiles', () => {
    expect(getModelContextLimit('gpt-4.1')).toBe(1_047_576)
    expect(getModelContextLimit('gpt-5')).toBe(400_000)
    expect(getModelContextLimit('o3')).toBe(200_000)
    expect(getModelContextLimit('gpt-4o')).toBe(128_000)

    const customProfiles = {
      'gpt-5': {
        modelId: 'gpt-5',
        contextLength: 512_000,
        maxOutputTokens: 65_536,
        supportsReasoning: true,
        reasoningLevels: [
          { id: '1', label: 'Fast', apiValue: 'minimal' },
          { id: '2', label: 'Max', apiValue: 'xhigh' }
        ]
      }
    }
    expect(getModelContextLimit('gpt-5', customProfiles)).toBe(512_000)
    const resolved = resolveModelProfile('gpt-5', customProfiles)
    expect(resolved.maxOutputTokens).toBe(65_536)
    expect(resolved.reasoningLevels).toHaveLength(2)
    expect(resolved.reasoningLevels[1].apiValue).toBe('xhigh')
  })

  it('auto-detects all 9 model vendors case-insensitively', () => {
    expect(detectModelVendor('DeepSeek-R1')).toBe('deepseek')
    expect(detectModelVendor('glm-4.5-flash')).toBe('glm')
    expect(detectModelVendor('Kimi-K2')).toBe('kimi')
    expect(detectModelVendor('MiniMax-M1')).toBe('minimax')
    expect(detectModelVendor('Qwen3-Max')).toBe('qwen')
    expect(detectModelVendor('GPT-5-turbo')).toBe('chatgpt')
    expect(detectModelVendor('claude-4-sonnet')).toBe('anthropic')
    expect(detectModelVendor('Gemini-2.5-Pro')).toBe('gemini')
    expect(detectModelVendor('Step-2-16k')).toBe('step')
    expect(detectModelVendor('custom-local-llm')).toBe('unknown')
  })
})

describe('Auto-retry controller (exact 5-step schedule)', () => {
  it('defines exact intervals: immediate, 1s, 5s, 10s, 30s', () => {
    expect(Array.from(AUTO_RETRY_DELAYS_MS)).toEqual([0, 1000, 5000, 10000, 30000])
  })

  it('retries 5 times and succeeds when 4th attempt passes', async () => {
    const recorded: Array<{ attempt: number; delayMs: number }> = []
    let calls = 0
    const { result, retriesUsed } = await withAutoRetry(
      async () => {
        calls++
        if (calls < 4) throw new Error(`fail #${calls}`)
        return 'ok'
      },
      {
        delaysMs: [0, 1, 2, 3, 4],
        onRetry: (attempt, delayMs) => recorded.push({ attempt, delayMs })
      }
    )
    expect(result).toBe('ok')
    expect(retriesUsed).toBe(3)
    expect(recorded).toEqual([
      { attempt: 1, delayMs: 0 },
      { attempt: 2, delayMs: 1 },
      { attempt: 3, delayMs: 2 }
    ])
  })

  it('stops after 5 retries on persistent error', async () => {
    const attempts: number[] = []
    await expect(
      withAutoRetry(
        async () => {
          throw new Error('always fails')
        },
        {
          delaysMs: [0, 1, 1, 1, 1],
          onRetry: (a) => attempts.push(a)
        }
      )
    ).rejects.toThrow('always fails')
    expect(attempts).toEqual([1, 2, 3, 4, 5])
  })
})

describe('Unified timeline insertion ordering', () => {
  const makeImgItem = (id: string): TimelineItem => ({
    id,
    role: 'image_result',
    mode: 'image',
    createdAt: Date.now(),
    content: 'prompt'
  })

  it('inserts immediately when text model is idle', () => {
    const q = createInitialQueueState()
    const res = enqueueImageResult([], q, makeImgItem('img1'))
    expect(res.insertedImmediately).toBe(true)
    expect(res.items.map((x) => x.id)).toEqual(['img1'])
  })

  it('waits until text output completes when text model is outputting', () => {
    const q = { phase: 'outputting' as const, pendingImages: [] }
    const step1 = enqueueImageResult([], q, makeImgItem('img2'))
    expect(step1.insertedImmediately).toBe(false)
    expect(step1.items).toHaveLength(0)
    expect(step1.queue.pendingImages).toHaveLength(1)

    const step2 = onTextPhaseTransition(step1.items, step1.queue, 'idle', 'text_done')
    expect(step2.flushedCount).toBe(1)
    expect(step2.items.map((x) => x.id)).toEqual(['img2'])
  })

  it('inserts immediately after a Reasoning step finishes', () => {
    const q = { phase: 'reasoning' as const, pendingImages: [] }
    const step1 = enqueueImageResult([], q, makeImgItem('img3'))
    expect(step1.insertedImmediately).toBe(false)
    expect(step1.items).toHaveLength(0)

    const step2 = onTextPhaseTransition(step1.items, step1.queue, 'outputting', 'reasoning_done')
    expect(step2.flushedCount).toBe(1)
    expect(step2.items.map((x) => x.id)).toEqual(['img3'])
    expect(step2.queue.phase).toBe('outputting')
  })
})

describe('Usage statistics bucketing & totals', () => {
  const now = new Date('2026-12-05T12:30:00Z').getTime()
  const records: UsageRecord[] = [
    {
      id: '1',
      timestamp: now - 120_000,
      kind: 'text',
      workspaceId: 'w1',
      sessionId: 's1',
      model: 'gpt-5',
      success: true,
      inputTokens: 1000,
      outputTokens: 500,
      reasoningTokens: 200,
      totalTokens: 1500,
      tokensPerSecond: 60
    },
    {
      id: '2',
      timestamp: now - 60_000,
      kind: 'image',
      workspaceId: 'w1',
      sessionId: 's1',
      model: 'gpt-image-1',
      success: true,
      imageCount: 2
    },
    {
      id: '3',
      timestamp: now - 60_000,
      kind: 'image',
      workspaceId: 'w1',
      sessionId: 's1',
      model: 'gpt-image-1',
      success: false,
      imageCount: 0
    }
  ]

  it('produces 60/24/30 buckets for 1h/1d/30d and accurate metrics', () => {
    const h1 = buildStatsOverview(records, '1h', now)
    const d1 = buildStatsOverview(records, '1d', now)
    const d30 = buildStatsOverview(records, '30d', now)

    expect(h1.series).toHaveLength(60)
    expect(d1.series).toHaveLength(24)
    expect(d30.series).toHaveLength(30)

    expect(h1.totals.cumulativeTokens).toBe(1500)
    expect(h1.totals.avgOutputSpeed).toBe(60)
    expect(h1.totals.imageRequests).toBe(2)
    expect(h1.totals.totalImagesObtained).toBe(2)
    expect(h1.totals.imageSuccessRate).toBe(50)
  })
})

describe('4-tier Agent control modes & workspace sandbox security', () => {
  it('orders control modes ascending from Read-Only to Accelerate', () => {
    expect(Array.from(CONTROL_MODE_ORDER)).toEqual([
      'read_only',
      'fill_prompt',
      'auto_generate',
      'accelerate'
    ])
  })

  it('strictly gates tool capabilities per control tier with zero shell/delete tools', () => {
    const allDefinedTools = Object.keys(SAFE_AGENT_TOOL_SPECS)
    expect(allDefinedTools.some((n) => /exec|shell|cmd|bash|delete|remove|rm/i.test(n))).toBe(false)

    expect(getAllowedToolNames('read_only')).toEqual([])
    expect(getResponsesApiTools('read_only')).toHaveLength(0)
    expect(getChatCompletionsTools('read_only')).toHaveLength(0)

    const t1 = getAllowedToolNames('fill_prompt')
    expect(t1).toContain('prepare_image_prompt')
    expect(t1).not.toContain('generate_image')
    expect(t1).not.toContain('set_iteration_goal')

    const t2 = getAllowedToolNames('auto_generate')
    expect(t2).toContain('generate_image')
    expect(t2).not.toContain('set_iteration_goal')

    const t3 = getAllowedToolNames('accelerate')
    expect(t3).toContain('set_iteration_goal')
    expect(t3).toContain('generate_image')
    expect(getResponsesApiTools('accelerate')).toHaveLength(t3.length)
    expect(getChatCompletionsTools('accelerate')).toHaveLength(t3.length)
  })

  it('prevents path traversal and out-of-workspace file access', () => {
    const roots = ['D:\\ArtProject\\Characters', 'C:\\Users\\Demo\\AppData\\LocalLow\\aritsia']
    expect(isPathInsideAllowedRoots('D:\\ArtProject\\Characters\\hero.psd', roots)).toBe(true)
    expect(isPathInsideAllowedRoots('D:\\ArtProject\\Characters\\sub\\armor.png', roots)).toBe(true)
    // Directory traversal must be blocked
    expect(isPathInsideAllowedRoots('D:\\ArtProject\\Characters\\..\\..\\Windows\\win.ini', roots)).toBe(false)
    // Prefix spoofing (Characters2 starts with Characters) must be blocked
    expect(isPathInsideAllowedRoots('D:\\ArtProject\\Characters2\\secret.psd', roots)).toBe(false)
    expect(isPathInsideAllowedRoots('C:\\Windows\\System32\\cmd.exe', roots)).toBe(false)
  })
})
