import path from 'path'
import { describe, it, expect } from 'vitest'
import {
  CONTEXT_LENGTH_PRESETS,
  detectModelVendor,
  filterImageModels,
  filterTextModels,
  getDefaultImageBaseUrl,
  getModelContextLimit,
  MAX_OUTPUT_PRESETS,
  normalizeBaseUrl,
  OFFICIAL_BAILIAN_BASE_URL,
  OFFICIAL_OPENAI_BASE_URL,
  OFFICIAL_SCNET_BASE_URL,
  OFFICIAL_VOLCENGINE_BASE_URL,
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
  ADOBE_READ_TOOLS,
  ADOBE_WRITE_TOOLS,
  CONTROL_MODE_ORDER,
  getAllowedToolNames,
  getChatCompletionsTools,
  getResponsesApiTools,
  SAFE_AGENT_TOOL_SPECS
} from '../src/shared/agent-tools'
import { buildPwshPreviewCommand, parseRawArgsToPairs } from '../src/shared/mcp-utils'
import { resolveEffectiveImageConfig } from '../src/main/openai-service'
import { isPathInsideAllowedRoots } from '../src/main/agent-executor'
import type { AppSettings, McpServerConfig, TimelineItem, UsageRecord } from '../src/shared/types'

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
    const baseDir = path.resolve(process.platform === 'win32' ? 'D:\\ArtProject' : '/tmp/ArtProject')
    const charRoot = path.join(baseDir, 'Characters')
    const appDataRoot = path.resolve(
      process.platform === 'win32'
        ? 'C:\\Users\\Demo\\AppData\\LocalLow\\aritsia'
        : '/Users/Demo/Library/Application Support/aritsia'
    )
    const roots = [charRoot, appDataRoot]

    expect(isPathInsideAllowedRoots(path.join(charRoot, 'hero.psd'), roots)).toBe(true)
    expect(isPathInsideAllowedRoots(path.join(charRoot, 'sub', 'armor.png'), roots)).toBe(true)
    // Directory traversal must be blocked
    expect(
      isPathInsideAllowedRoots(path.join(charRoot, '..', '..', 'System', 'secret.ini'), roots)
    ).toBe(false)
    // Prefix spoofing (Characters2 starts with Characters) must be blocked
    expect(isPathInsideAllowedRoots(path.join(baseDir, 'Characters2', 'secret.psd'), roots)).toBe(
      false
    )
    const outsideRoot = path.resolve(process.platform === 'win32' ? 'C:\\Windows\\System32\\cmd.exe' : '/etc/passwd')
    expect(isPathInsideAllowedRoots(outsideRoot, roots)).toBe(false)
  })
})

describe('v1.0.3 multi-provider image APIs, presets, Adobe tools, and MCP pwsh preview', () => {
  it('recognizes Volcengine (Seedream/Seedance), Bailian (Wan/HappyHorse), and SCNet image models', () => {
    const models = [
      'gpt-5',
      'gpt-image-1.5',
      'doubao-seedream-4-0-250828',
      'doubao-seedance-1-0-lite',
      'wanx2.1-t2i-turbo',
      'wan2.6-image',
      'happyhorse-v1',
      'Qwen-Image',
      'FLUX.1-dev'
    ]
    const imgs = filterImageModels(models)
    expect(imgs).toContain('gpt-image-1.5')
    expect(imgs).toContain('doubao-seedream-4-0-250828')
    expect(imgs).toContain('doubao-seedance-1-0-lite')
    expect(imgs).toContain('wanx2.1-t2i-turbo')
    expect(imgs).toContain('wan2.6-image')
    expect(imgs).toContain('happyhorse-v1')
    expect(imgs).toContain('Qwen-Image')
    expect(imgs).toContain('FLUX.1-dev')
    expect(filterTextModels(models)).toEqual(['gpt-5'])

    expect(detectModelVendor('doubao-seedream-4-0')).toBe('doubao')
    expect(detectModelVendor('wan2.6-image')).toBe('bailian')
    expect(detectModelVendor('happyhorse-pro')).toBe('bailian')
  })

  it('resolves official provider URLs and syncs Text Base URL when useSameApiKey is enabled', () => {
    expect(getDefaultImageBaseUrl('images')).toBe(OFFICIAL_OPENAI_BASE_URL)
    expect(getDefaultImageBaseUrl('volcengine')).toBe(OFFICIAL_VOLCENGINE_BASE_URL)
    expect(getDefaultImageBaseUrl('bailian')).toBe(OFFICIAL_BAILIAN_BASE_URL)
    expect(getDefaultImageBaseUrl('scnet')).toBe(OFFICIAL_SCNET_BASE_URL)

    const baseSettings = {
      useSameApiKey: true,
      textApi: {
        apiKey: 'sk-text-key',
        apiType: 'responses',
        useCustomBaseUrl: true,
        customBaseUrl: 'https://proxy.club.dev/v1/'
      },
      imageApi: {
        apiKey: 'sk-img-key',
        apiType: 'volcengine',
        useCustomBaseUrl: false,
        customBaseUrl: ''
      }
    } as unknown as AppSettings

    const synced = resolveEffectiveImageConfig(baseSettings)
    expect(synced.apiKey).toBe('sk-text-key')
    expect(synced.baseUrl).toBe('https://proxy.club.dev/v1')

    const independent = resolveEffectiveImageConfig({
      ...baseSettings,
      useSameApiKey: false
    })
    expect(independent.apiKey).toBe('sk-img-key')
    expect(independent.baseUrl).toBe(OFFICIAL_VOLCENGINE_BASE_URL)
  })

  it('uses updated Context Length and Max Output token presets', () => {
    expect(CONTEXT_LENGTH_PRESETS.map((p) => p.label)).toEqual([
      '128K',
      '256K',
      '272K',
      '500K',
      '1M'
    ])
    expect(MAX_OUTPUT_PRESETS.map((p) => p.label)).toEqual(['16K', '64K', '128K', '256K', '384K'])
  })

  it('gates Adobe read/write tools per control mode and respects enableAdobeTools toggle', () => {
    const fillTools = getAllowedToolNames('fill_prompt', { enableAdobeTools: true })
    for (const r of ADOBE_READ_TOOLS) expect(fillTools).toContain(r)
    for (const w of ADOBE_WRITE_TOOLS) expect(fillTools).not.toContain(w)

    const autoTools = getAllowedToolNames('auto_generate', { enableAdobeTools: true })
    for (const r of ADOBE_READ_TOOLS) expect(autoTools).toContain(r)
    for (const w of ADOBE_WRITE_TOOLS) expect(autoTools).toContain(w)

    const disabledAdobe = getAllowedToolNames('accelerate', { enableAdobeTools: false })
    for (const r of ADOBE_READ_TOOLS) expect(disabledAdobe).not.toContain(r)
    for (const w of ADOBE_WRITE_TOOLS) expect(disabledAdobe).not.toContain(w)
  })

  it('parses CLI args into option+value pairs and builds live pwsh command preview with MCPB placeholders', () => {
    const pairs = parseRawArgsToPairs(['-y', '--port', '3000', '--dir=C:\\My Art', '${__dirname}/index.js'])
    expect(pairs.map((p) => [p.option, p.value])).toEqual([
      ['-y', ''],
      ['--port', '3000'],
      ['--dir', 'C:\\My Art'],
      ['', '${__dirname}/index.js']
    ])

    const server: McpServerConfig = {
      id: 'mcp_1',
      name: 'demo',
      enabled: true,
      source: 'mcpb',
      bundleDir: 'D:\\Aritsia\\mcp\\demo',
      command: 'node',
      args: [
        { id: '1', option: '--config', value: '${__dirname}/cfg.json' },
        { id: '2', option: '--token', value: '${user_config.api_token}' }
      ],
      env: [{ id: 'e1', key: 'API_KEY', value: "sec'ret" }],
      userConfigValues: { api_token: 'tok 123' }
    }

    const preview = buildPwshPreviewCommand(server)
    expect(preview).toContain("$env:API_KEY = 'sec''ret'")
    expect(preview).toContain("& node --config D:\\Aritsia\\mcp\\demo/cfg.json --token 'tok 123'")
  })
})
