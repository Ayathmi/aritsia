import path from 'path'
import { describe, it, expect } from 'vitest'
import {
  autoPopulateModelProfiles,
  CONTEXT_LENGTH_PRESETS,
  detectModelVendor,
  filterImageModels,
  filterTextModels,
  getDefaultImageBaseUrl,
  getModelContextLimit,
  isOfficeDocFile,
  isSupportedArtFile,
  lookupKnownTextModelContextLength,
  MAX_OUTPUT_PRESETS,
  normalizeBaseUrl,
  OFFICIAL_BAILIAN_BASE_URL,
  OFFICIAL_GEMINI_BASE_URL,
  OFFICIAL_OPENAI_BASE_URL,
  OFFICIAL_SCNET_BASE_URL,
  OFFICIAL_VOLCENGINE_BASE_URL,
  resolveModelProfile
} from '../src/shared/models'
import {
  extractGeminiBlockReason,
  extractRawImageCandidates,
  parseBase64ImageData,
  parseImageSseEvent,
  sizeToGeminiImageConfig,
  stripGeminiModelPrefix,
  supportsGptImageStreaming
} from '../src/shared/image-response'
import { recoverInterruptedSession } from '../src/shared/session-recovery'
import {
  createInitialQueueState,
  enqueueImageResult,
  insertCompactionCheckpoint,
  onTextPhaseTransition
} from '../src/shared/timelineQueue'
import {
  ADOBE_READ_TOOLS,
  ADOBE_WRITE_TOOLS,
  CONTROL_MODE_ORDER,
  getAllowedToolNames,
  getChatCompletionsTools,
  getResponsesApiTools,
  OFFICE_READ_TOOLS,
  OFFICE_WRITE_TOOLS,
  SAFE_AGENT_TOOL_SPECS
} from '../src/shared/agent-tools'
import { markdownCodeSource, renderFullMarkdownToHtml } from '../src/shared/markdown'
import {
  buildShellPreviewCommand,
  getDefaultMcpShell,
  parseRawArgsToPairs
} from '../src/shared/mcp-utils'
import {
  AUTO_RETRY_DELAYS_MS,
  buildOfficeAttachmentContextText,
  buildStatsOverview,
  canAgentCommunicate,
  getActiveContextSlice,
  pruneHistoryForPrompt,
  getAgentDepth,
  isLocalOnlyAttachment,
  resolveUserAsk,
  shouldAutoCompact,
  waitForUserAsk,
  withAutoRetry
} from '../src/core/pure-engine'
import {
  resolveEffectiveImageConfig,
  resolveEffectiveTextConfig
} from '../src/main/openai-service'
import { isPathInsideAllowedRoots, isToolPathAllowed } from '../src/main/agent-executor'
import { isPosixToolPathAllowed } from '../src/core/path-utils'
import {
  buildOfficeWorkingCopyContext,
  executeOfficeAgentTool,
  formatOfficeToolHistory,
  normalizeOfficeWorkspaceFile
} from '../src/core/office-tools'
import { estimateTimelineTokens } from '../src/core/context-tokens'
import { loadTokenCounter } from '../src/core/tokenizer'
import { computeStepUsageMetrics } from '../src/core/token-usage'
import { runContextCompaction } from '../src/core/compaction'
import { buildRunningAgentTreeItems } from '../src/main/subagent-manager'
import { buildTraceTimeProjection, mapTimestampToVirtual } from '../src/shared/trace-layout'
import { t } from '../src/shared/i18n'
import type {
  AppSettings,
  McpServerConfig,
  Session,
  SubAgentSession,
  TimelineItem,
  TraceEvent,
  UsageRecord
} from '../src/shared/types'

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

  it.each([
    new DOMException('Cancelled', 'AbortError'),
    Object.assign(new Error('Cancelled'), { code: 'ABORT_ERR' }),
    new Error('HTTP 0: ABORTED')
  ])('does not retry a cancellation from either runtime (%s)', async (error) => {
    let attempts = 0
    await expect(withAutoRetry(async () => {
      attempts++
      throw error
    }, { delaysMs: [0] })).rejects.toBe(error)
    expect(attempts).toBe(1)
  })

  it('retries a transport failure which mentions an aborted connection', async () => {
    const outcome = await withAutoRetry(async (attempt) => {
      if (attempt === 0) throw new Error('Connection aborted by upstream proxy')
      return 'ok'
    }, { delaysMs: [0] })
    expect(outcome).toEqual({ result: 'ok', retriesUsed: 1 })
  })

  it('succeeds on the fourth attempt', async () => {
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

describe('5-tier Agent control modes & workspace sandbox security', () => {
  it('orders control modes ascending from Read-Only to Unrestricted', () => {
    expect(Array.from(CONTROL_MODE_ORDER)).toEqual([
      'read_only',
      'auto_generate',
      'assisted_review',
      'accelerate',
      'unrestricted'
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

    const t4 = getAllowedToolNames('unrestricted', { enableOfficeTools: true })
    expect(t4).toContain('set_iteration_goal')
    expect(t4).toContain('generate_image')
    expect(t4).toContain('inspect_art_file')
    expect(t4).toContain('inspect_office_doc')
    expect(t4).toContain('render_office_screenshots')
    expect(getResponsesApiTools('unrestricted', { enableOfficeTools: true })).toHaveLength(t4.length)
  })

  it('prevents out-of-workspace access below Unrestricted and permits external paths in Unrestricted mode', () => {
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
    const outsideRoot = path.resolve(process.platform === 'win32' ? 'C:\\Users\\Demo\\Desktop\\ref.pptx' : '/tmp/external/ref.pptx')
    expect(isPathInsideAllowedRoots(outsideRoot, roots)).toBe(false)

    // Modes 0..3 strictly enforce workspace sandbox; Mode 4 ('unrestricted') permits external paths
    expect(isToolPathAllowed(outsideRoot, roots, 'fill_prompt')).toBe(false)
    expect(isToolPathAllowed(outsideRoot, roots, 'auto_generate')).toBe(false)
    expect(isToolPathAllowed(outsideRoot, roots, 'accelerate')).toBe(false)
    expect(isToolPathAllowed(outsideRoot, roots, 'unrestricted')).toBe(true)
    expect(isToolPathAllowed('', roots, 'unrestricted')).toBe(false)

    // Android POSIX helper matches exact same behavior
    expect(isPosixToolPathAllowed('/sdcard/Download/deck.pptx', ['/data/user/0/app/ws'], 'accelerate')).toBe(false)
    expect(isPosixToolPathAllowed('/sdcard/Download/deck.pptx', ['/data/user/0/app/ws'], 'unrestricted')).toBe(true)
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

    const preview = buildShellPreviewCommand(server, 'pwsh')
    expect(preview).toContain("$env:API_KEY = 'sec''ret'")
    expect(preview).toContain("& node --config D:\\Aritsia\\mcp\\demo/cfg.json --token 'tok 123'")
  })
})

describe('modify_5: Multi-provider, Multi-shell MCP, Compaction, SubAgents, Ask tool & Copy texts', () => {
  it('resolves multi-provider text & image endpoints independently and honors providerId override', () => {
    const settings = {
      useSameApiKey: false,
      defaultTextProviderId: 'prov_a',
      defaultImageProviderId: 'prov_b',
      providers: [
        {
          id: 'prov_a',
          name: 'OpenAI Primary',
          apiKey: 'sk-a',
          useCustomBaseUrl: false,
          customBaseUrl: '',
          textApiType: 'responses',
          imageApiType: 'images',
          models: [{ id: 'gpt-5', enabled: true, kind: 'text' }]
        },
        {
          id: 'prov_b',
          name: 'Volcengine Art',
          apiKey: 'sk-b',
          useCustomBaseUrl: false,
          customBaseUrl: '',
          textApiType: 'chat_completions',
          imageApiType: 'volcengine',
          models: [
            { id: 'deepseek-r1', enabled: true, kind: 'text' },
            { id: 'doubao-seedream-4-0', enabled: true, kind: 'image' }
          ]
        }
      ],
      textApi: { apiKey: '', apiType: 'responses', useCustomBaseUrl: false, customBaseUrl: '' },
      imageApi: { apiKey: '', apiType: 'images', useCustomBaseUrl: false, customBaseUrl: '' }
    } as unknown as AppSettings

    const defTxt = resolveEffectiveTextConfig(settings)
    expect(defTxt.apiKey).toBe('sk-a')
    expect(defTxt.apiType).toBe('responses')
    expect(defTxt.baseUrl).toBe(OFFICIAL_OPENAI_BASE_URL)

    const overrideTxt = resolveEffectiveTextConfig(settings, 'prov_b')
    expect(overrideTxt.apiKey).toBe('sk-b')
    expect(overrideTxt.apiType).toBe('chat_completions')

    const defImg = resolveEffectiveImageConfig(settings)
    expect(defImg.apiKey).toBe('sk-b')
    expect(defImg.apiType).toBe('volcengine')
    expect(defImg.baseUrl).toBe(OFFICIAL_VOLCENGINE_BASE_URL)
  })

  it('generates MCP startup command previews for pwsh, cmd, and bash and defaults per OS', () => {
    expect(getDefaultMcpShell('win32')).toBe('pwsh')
    expect(getDefaultMcpShell('darwin')).toBe('bash')
    expect(getDefaultMcpShell('linux')).toBe('bash')

    const server: McpServerConfig = {
      id: 'mcp_shell',
      name: 'demo',
      enabled: true,
      source: 'custom',
      command: 'npx',
      args: [{ id: 'a1', option: '--dir', value: '/my assets' }],
      env: [{ id: 'e1', key: 'TOKEN', value: 'abc 123' }],
      terminalShell: 'bash'
    }

    const bashCmd = buildShellPreviewCommand(server, 'pwsh')
    expect(bashCmd).toContain("export TOKEN='abc 123'")
    expect(bashCmd).toContain("npx --dir '/my assets'")

    const cmdPreview = buildShellPreviewCommand({ ...server, terminalShell: 'cmd' }, 'pwsh')
    expect(cmdPreview).toContain('set "TOKEN=abc 123"')
    expect(cmdPreview).toContain('npx --dir "/my assets"')
  })

  it('triggers context compaction at 90% default / custom thresholds and prunes older history cleanly', async () => {
    expect(
      shouldAutoCompact(90_000, 100_000, {
        autoCompactionEnabled: true,
        compactionThresholdPercent: 90
      })
    ).toBe(true)
    expect(
      shouldAutoCompact(89_000, 100_000, {
        autoCompactionEnabled: true,
        compactionThresholdPercent: 90
      })
    ).toBe(false)
    expect(
      shouldAutoCompact(76_000, 100_000, {
        autoCompactionEnabled: true,
        compactionThresholdPercent: 75
      })
    ).toBe(true)
    expect(
      shouldAutoCompact(99_000, 100_000, {
        autoCompactionEnabled: false,
        compactionThresholdPercent: 90
      })
    ).toBe(false)

    const items: TimelineItem[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `m_${idx}`,
      role: idx % 2 === 0 ? 'user' : 'assistant',
      mode: 'text',
      createdAt: 1000 + idx,
      content: `Message ${idx}`,
      toolCalls:
        idx === 1
          ? [
              {
                id: 'tc_old',
                name: 'list_workspace_files',
                argsSummary: '{}',
                status: 'completed',
                resultSummary: '5 files',
                outputLog: 'A'.repeat(2000)
              }
            ]
          : undefined
    }))

    const pruned = pruneHistoryForPrompt(items, 4)
    expect(pruned).toHaveLength(8)
    expect(pruned[1].toolCalls?.[0].outputLog).toContain('Pruned tool output')
    expect(pruned[7].content).toBe('Message 7')

    // Decoupled active context starts from the latest compaction checkpoint
    const withCheckpoint: TimelineItem[] = [
      ...items.slice(0, 4),
      {
        id: 'cmp_1',
        role: 'system',
        mode: 'text',
        createdAt: 5000,
        content: 'Summary checkpoint',
        compactionSummary: {
          beforeItemId: 'm_4',
          compactedCount: 4,
          estimatedSavedTokens: 1200,
          summary: 'Summary checkpoint'
        }
      },
      ...items.slice(4)
    ]
    const activeSlice = getActiveContextSlice(withCheckpoint)
    expect(activeSlice[0].id).toBe('cmp_1')
    const count = await loadTokenCounter('gpt-5')
    const summary = estimateTimelineTokens([activeSlice[0]], count, 'gpt-5')
    expect(summary).toBe(4 + count('[Compacted Earlier Conversation Summary]\nSummary checkpoint'))
    expect(estimateTimelineTokens(activeSlice, count, 'gpt-5')).toBeGreaterThan(summary)
    expect(estimateTimelineTokens(withCheckpoint, count, 'gpt-5')).toBe(estimateTimelineTokens(activeSlice, count, 'gpt-5'))
  })

  it('keeps the recent user turn and concurrent replies after a real checkpoint', async () => {
    const items: TimelineItem[] = Array.from({ length: 6 }, (_, index) => ({
      id: String(index), role: 'user', mode: 'text', createdAt: index, content: 'message ' + index
    }))
    items[0].pinned = true
    const endpoint = { baseUrl: 'https://example.test/v1', apiType: 'responses' as const, apiKey: 'test' }
    const result = await runContextCompaction({ endpoint, items, model: 'model' }, async ({ url, body }) => {
      expect(url).toBe('https://example.test/v1/responses')
      expect(body).toContain('message 1')
      expect(body).not.toContain('message 5')
      return { output: [{ content: [{ text: 'Summary' }] }] }
    })
    expect(result?.summary).toContain('message 0')
    expect(result?.summary).toContain('Summary')
    const newer = [...items, { ...items[5], id: 'reply' }]
    const timeline = insertCompactionCheckpoint(newer, {
      id: 'checkpoint', role: 'system', mode: 'text', createdAt: 7,
      content: result!.summary, compactionSummary: result!
    })
    expect(getActiveContextSlice(timeline).map((item) => item.id))
      .toEqual(['checkpoint', '2', '3', '4', '5', 'reply'])
  })

  it('surfaces compaction failures instead of replacing history with an excerpt', async () => {
    const params = {
      endpoint: { baseUrl: 'https://example.test/v1', apiType: 'chat_completions' as const, apiKey: 'test' },
      model: 'model',
      items: Array.from({ length: 5 }, (_, i): TimelineItem => ({
        id: String(i), role: 'user', mode: 'text', content: 'A long message', createdAt: i
      }))
    }
    await expect(runContextCompaction(params, async () => { throw new Error('network unavailable') }))
      .rejects.toThrow('network unavailable')
    await expect(runContextCompaction(params, async () => ({ choices: [] }))).rejects.toThrow('no summary')
    const result = await runContextCompaction(params, async () => ({ choices: [{ message: { content: 'OK' } }] }))
    expect(result?.summary).toBe('OK')
    expect(getActiveContextSlice(params.items)).toHaveLength(5)
  })

  it('enforces strict SubAgent parent/child hierarchy communication rules', () => {
    const rootId = 'sess_root'
    const subs: SubAgentSession[] = [
      {
        id: 'sub_a',
        rootSessionId: rootId,
        parentId: rootId,
        workspaceId: 'w1',
        title: 'Child A',
        role: 'Colorist',
        mode: 'continuable',
        status: 'idle',
        activationCount: 1,
        selectedTextModel: 'gpt-5',
        selectedImageModel: 'gpt-image-1',
        contextUsedTokens: 0,
        createdAt: 1,
        updatedAt: 1,
        items: []
      },
      {
        id: 'sub_b',
        rootSessionId: rootId,
        parentId: rootId,
        workspaceId: 'w1',
        title: 'Child B',
        role: 'Lineart',
        mode: 'instant',
        status: 'completed',
        activationCount: 1,
        selectedTextModel: 'gpt-5',
        selectedImageModel: 'gpt-image-1',
        contextUsedTokens: 0,
        createdAt: 2,
        updatedAt: 2,
        items: []
      },
      {
        id: 'sub_a1',
        rootSessionId: rootId,
        parentId: 'sub_a',
        workspaceId: 'w1',
        title: 'Grandchild A1',
        role: 'Shader',
        mode: 'instant',
        status: 'idle',
        activationCount: 1,
        selectedTextModel: 'gpt-5',
        selectedImageModel: 'gpt-image-1',
        contextUsedTokens: 0,
        createdAt: 3,
        updatedAt: 3,
        items: []
      }
    ]

    expect(getAgentDepth(rootId, rootId, subs)).toBe(0)
    expect(getAgentDepth('sub_a', rootId, subs)).toBe(1)
    expect(getAgentDepth('sub_a1', rootId, subs)).toBe(2)

    // Allowed: direct parent <-> direct child
    expect(canAgentCommunicate(rootId, 'sub_a', rootId, subs)).toEqual({
      allowed: true,
      relation: 'child'
    })
    expect(canAgentCommunicate('sub_a', rootId, rootId, subs)).toEqual({
      allowed: true,
      relation: 'parent'
    })
    expect(canAgentCommunicate('sub_a', 'sub_a1', rootId, subs)).toEqual({
      allowed: true,
      relation: 'child'
    })
    expect(canAgentCommunicate('sub_a1', 'sub_a', rootId, subs)).toEqual({
      allowed: true,
      relation: 'parent'
    })

    // Strictly forbidden: self, sibling, grandchild, grandparent
    expect(canAgentCommunicate('sub_a', 'sub_a', rootId, subs).allowed).toBe(false)
    expect(canAgentCommunicate('sub_a', 'sub_b', rootId, subs).allowed).toBe(false)
    expect(canAgentCommunicate(rootId, 'sub_a1', rootId, subs).allowed).toBe(false)
    expect(canAgentCommunicate('sub_a1', rootId, rootId, subs).allowed).toBe(false)
  })

  it('gates ask_user and SubAgent tools per control mode and resolves pending Ask promises', async () => {
    expect(getAllowedToolNames('read_only')).toEqual([])
    for (const mode of ['fill_prompt', 'auto_generate', 'assisted_review', 'accelerate', 'unrestricted'] as const) {
      const names = getAllowedToolNames(mode)
      expect(names).toContain('ask_user')
      expect(names).toContain('spawn_subagent')
      expect(names).toContain('message_subagent')
      expect(names).toContain('stop_subagent')
    }

    const askPromise = waitForUserAsk({
      askId: 'ask_test_1',
      question: 'Pick a style?',
      options: ['Anime', 'Oil Painting'],
      status: 'pending',
      createdAt: Date.now()
    })
    expect(resolveUserAsk('ask_test_1', 'Cyberpunk watercolor', false)).toBe(true)
    await expect(askPromise).resolves.toEqual({ answer: 'Cyberpunk watercolor', skipped: false })
  })

  it('uses the current settings, protocol and control mode labels', () => {
    expect(t('zh_CN', 'mode_assisted_review_name')).toBe('帮我审批')
    expect(t('zh_CN', 'mode_accelerate_desc')).toBe('Aritsia 自主规划、连续执行并分阶段汇报')
    expect(t('zh_CN', 'mode_read_only_desc')).toBe('Aritsia将只与您对话')
    expect(t('zh_CN', 'mode_unrestricted_desc')).toBe('Aritsia将可以操作外部数据')
    expect(t('zh_CN', 'settingsTabApi')).toBe('常规')
    expect(t('zh_CN', 'settingsTabModels')).toBe('供应商与模型管理')
    expect(t('zh_CN', 'settingsTabMcp')).toBe('扩展')
    expect(t('zh_CN', 'settingsTabSecurity')).toBe('安全')
    for (const locale of ['zh_CN', 'en_US'] as const) {
      expect(t(locale, 'apiTypeGemini')).toBe('Google generateContent')
      expect(t(locale, 'apiTypeResponses')).toBe('OpenAI Responses API')
      expect(t(locale, 'apiTypeImages')).toBe('OpenAI Images API')
    }
    expect(t('zh_CN', 'storageLocationWarning')).toBe(
      '警告：修改存储位置需要迁移目录数据，需要消耗一定时间并可能引起重启。'
    )
    expect(t('zh_CN', 'contextOccupancyLabel')).toBe('上下文占用')
    expect(t('zh_CN', 'adobeToolsDesc')).toBe('开启后，可以操作 Photoshop、Illustrator、After Effects 和 Premiere Pro。')
    expect(t('zh_CN', 'mcpPwshPreviewLabel')).toBe('启动命令预览')
    expect(t('zh_CN', 'pythonStatusReady')).toBe('Python已就绪')
  })

  it('builds running-agent tree menu for system tray with nested SubAgents and excludes idle sessions', () => {
    const runningSub: SubAgentSession = {
      id: 'sub_1',
      rootSessionId: 'sess_active',
      parentId: 'sess_active',
      workspaceId: 'w1',
      title: 'Color Explorer',
      role: 'Colorist',
      mode: 'continuable',
      status: 'running',
      activationCount: 1,
      selectedTextModel: 'gpt-5',
      selectedImageModel: 'gpt-image-1',
      contextUsedTokens: 0,
      createdAt: 100,
      updatedAt: 100,
      items: []
    }
    const grandChild: SubAgentSession = {
      id: 'sub_1_1',
      rootSessionId: 'sess_active',
      parentId: 'sub_1',
      workspaceId: 'w1',
      title: 'Lighting Check',
      role: 'Inspector',
      mode: 'instant',
      status: 'running',
      activationCount: 1,
      selectedTextModel: 'gpt-5',
      selectedImageModel: 'gpt-image-1',
      contextUsedTokens: 0,
      createdAt: 200,
      updatedAt: 200,
      items: []
    }
    const stoppedSub: SubAgentSession = {
      ...runningSub,
      id: 'sub_stopped',
      title: 'Stopped Child',
      status: 'stopped'
    }

    const sessions: Session[] = [
      {
        id: 'sess_idle',
        workspaceId: 'w1',
        kind: 'chat',
        title: 'Idle Session',
        folderName: 'idle',
        status: 'active',
        stage: 'b',
        started: true,
        unreadDone: false,
        hasError: false,
        selectedTextModel: 'gpt-5',
        selectedImageModel: 'gpt-image-1',
        contextUsedTokens: 0,
        createdAt: 1,
        updatedAt: 1,
        items: [],
        subAgents: [stoppedSub]
      },
      {
        id: 'sess_active',
        workspaceId: 'w1',
        kind: 'chat',
        title: 'Hero Portrait',
        folderName: 'hero',
        status: 'active',
        stage: 'd',
        started: true,
        unreadDone: false,
        hasError: false,
        selectedTextModel: 'gpt-5',
        selectedImageModel: 'gpt-image-1',
        contextUsedTokens: 0,
        createdAt: 2,
        updatedAt: 2,
        items: [],
        subAgents: [runningSub, grandChild, stoppedSub]
      }
    ]

    const entries = buildRunningAgentTreeItems(sessions, new Set(['sess_active', 'sub_1', 'sub_1_1']), 'zh_CN')
    expect(entries.map((e) => [e.sessionId, e.agentId, e.depth])).toEqual([
      ['sess_active', null, 0],
      ['sess_active', 'sub_1', 1],
      ['sess_active', 'sub_1_1', 2]
    ])
    expect(entries[0].label).toContain('Hero Portrait')
    expect(entries[1].label).toContain('└─')
    expect(entries[1].label).toContain('Color Explorer')
    expect(entries[2].label).toContain('Lighting Check')
  })

  it('directly omits inactive idle periods in Trace time projection while keeping timestamps monotonic', () => {
    const events: TraceEvent[] = [
      {
        id: 'p1',
        kind: 'point',
        agentId: 'root',
        pointType: 'user_input',
        timestamp: 1_000,
        label: 'Turn 1'
      },
      {
        id: 's1',
        kind: 'span',
        agentId: 'root',
        phase: 'output',
        startAt: 1_100,
        endAt: 3_000,
        label: 'Output 1',
        detail: 'First reply'
      },
      // 10-minute idle gap (600,000 ms) with zero output, thinking, or tool calls!
      {
        id: 'p2',
        kind: 'point',
        agentId: 'root',
        pointType: 'user_input',
        timestamp: 603_000,
        label: 'Turn 2'
      },
      {
        id: 's2',
        kind: 'span',
        agentId: 'root',
        phase: 'tool',
        startAt: 603_200,
        endAt: 605_000,
        label: 'adobe_screenshot',
        rawCommand: 'adobe_screenshot({})',
        outputLog: 'Captured canvas'
      }
    ]

    const proj = buildTraceTimeProjection(events)
    expect(proj.segments).toHaveLength(2)
    expect(proj.totalOmittedMs).toBeGreaterThan(590_000)
    expect(proj.totalVirtualMs).toBeLessThan(8_000)

    const v1 = mapTimestampToVirtual(1_000, proj)
    const v2 = mapTimestampToVirtual(3_000, proj)
    const v3 = mapTimestampToVirtual(603_000, proj)
    const v4 = mapTimestampToVirtual(605_000, proj)
    expect(v1).toBeLessThan(v2)
    expect(v2).toBeLessThan(v3)
    expect(v3).toBeLessThan(v4)
  })

  it('treats raw PSD attachments as local-only while allowing extracted psd_layer cache PNGs', () => {
    expect(
      isLocalOnlyAttachment({
        id: 'a1',
        kind: 'psd',
        name: 'hero.psd',
        path: '/cache/hero_preview.png',
        sourcePath: '/ws/hero.psd',
        mimeType: 'image/vnd.adobe.photoshop'
      })
    ).toBe(true)

    expect(
      isLocalOnlyAttachment({
        id: 'a2',
        kind: 'psd_layer',
        name: 'Hair.png',
        path: '/locallow/aritsia/cache/psd-layers/s1/hair.png',
        sourcePath: '/locallow/aritsia/cache/psd-layers/s1/hair.png',
        originPsdPath: '/ws/hero.psd',
        mimeType: 'image/png'
      })
    ).toBe(false)
  })

  it('separates generated thinking from the next user turn while retaining output speed', async () => {
    const metrics = computeStepUsageMetrics(undefined, { input: 1000 }, {
      input: () => 800, reasoning: () => 200, visible: () => 100
    }, 5000)
    expect(metrics.reasoningTokens).toBe(200)
    expect(metrics.outputTokens).toBe(300)
    expect(metrics.totalTokens).toBe(1300)
    expect(metrics.tokensPerSecond).toBe(60)
    const count = await loadTokenCounter('gpt-5')
    const item: TimelineItem = {
      id: 't1', role: 'assistant', mode: 'text', createdAt: 1, content: 'Short answer'
    }
    expect(estimateTimelineTokens([{ ...item, reasoning: 'R'.repeat(3200) }], count, 'gpt-5'))
      .toBe(estimateTimelineTokens([item], count, 'gpt-5'))

    // Usage stats average speed strictly = total output / total active output time
    const now = Date.now()
    const stats = buildStatsOverview(
      [
        {
          id: 'r1',
          timestamp: now - 10_000,
          kind: 'text',
          workspaceId: 'w1',
          sessionId: 's1',
          model: 'gpt-5',
          success: true,
          inputTokens: 500,
          outputTokens: 100,
          reasoningTokens: 50,
          totalTokens: 600,
          activeOutputDurationMs: 1_000, // 100 tok/s
          tokensPerSecond: 100
        },
        {
          id: 'r2',
          timestamp: now - 5_000,
          kind: 'text',
          workspaceId: 'w1',
          sessionId: 's1',
          model: 'gpt-5',
          success: true,
          inputTokens: 500,
          outputTokens: 300,
          reasoningTokens: 100,
          totalTokens: 800,
          activeOutputDurationMs: 9_000, // 33.3 tok/s
          tokensPerSecond: 33.3
        }
      ],
      '1h',
      now
    )
    // Weighted total output / active output time = (100 + 300) / (1s + 9s) = 40.0 tok/s (NOT naive mean 66.7)
    expect(stats.totals.avgOutputSpeed).toBe(40)
  })
})

describe('2024+ multi-vendor text model context auto-fill & app interruption recovery', () => {
  it('auto-fills known 2024+ text model context lengths across all supported icon vendors and leaves unknown models blank', () => {
    // OpenAI
    expect(lookupKnownTextModelContextLength('gpt-4o')).toBe(128_000)
    expect(lookupKnownTextModelContextLength('gpt-4.1')).toBe(1_047_576)
    expect(lookupKnownTextModelContextLength('gpt-5')).toBe(400_000)
    expect(lookupKnownTextModelContextLength('gpt-5.4')).toBe(1_050_000)
    expect(lookupKnownTextModelContextLength('o3-mini')).toBe(200_000)
    // Anthropic
    expect(lookupKnownTextModelContextLength('claude-3.5-sonnet')).toBe(200_000)
    expect(lookupKnownTextModelContextLength('claude-sonnet-4-6')).toBe(1_000_000)
    // Google Gemini
    expect(lookupKnownTextModelContextLength('gemini-1.5-pro')).toBe(2_097_152)
    expect(lookupKnownTextModelContextLength('gemini-2.5-pro')).toBe(1_048_576)
    // DeepSeek
    expect(lookupKnownTextModelContextLength('Pro/deepseek-ai/DeepSeek-R1')).toBe(128_000)
    expect(lookupKnownTextModelContextLength('deepseek-v3.2')).toBe(128_000)
    // Zhipu GLM
    expect(lookupKnownTextModelContextLength('glm-4.5-air')).toBe(128_000)
    expect(lookupKnownTextModelContextLength('glm-4.7')).toBe(200_000)
    expect(lookupKnownTextModelContextLength('glm-5')).toBe(200_000)
    expect(lookupKnownTextModelContextLength('glm-4-long')).toBe(1_000_000)
    // Moonshot Kimi
    expect(lookupKnownTextModelContextLength('moonshot-v1-32k')).toBe(32_768)
    expect(lookupKnownTextModelContextLength('kimi-k2')).toBe(128_000)
    expect(lookupKnownTextModelContextLength('kimi-k2.5')).toBe(256_000)
    // MiniMax
    expect(lookupKnownTextModelContextLength('MiniMax-M1')).toBe(1_000_000)
    expect(lookupKnownTextModelContextLength('MiniMax-M2.5')).toBe(204_800)
    // Qwen / Bailian
    expect(lookupKnownTextModelContextLength('qwen2.5-72b-instruct')).toBe(131_072)
    expect(lookupKnownTextModelContextLength('qwen3-coder-plus')).toBe(262_144)
    expect(lookupKnownTextModelContextLength('qwen3.5-plus')).toBe(1_000_000)
    expect(lookupKnownTextModelContextLength('qwen-long')).toBe(10_000_000)
    // StepFun
    expect(lookupKnownTextModelContextLength('step-2-16k')).toBe(16_384)
    expect(lookupKnownTextModelContextLength('step-3')).toBe(65_536)
    expect(lookupKnownTextModelContextLength('step-3.5-flash')).toBe(256_000)
    // Doubao
    expect(lookupKnownTextModelContextLength('doubao-1-5-pro-32k-250115')).toBe(32_768)
    expect(lookupKnownTextModelContextLength('doubao-seed-1-6-250615')).toBe(256_000)
    expect(lookupKnownTextModelContextLength('doubao-seed-2-0-pro')).toBe(256_000)

    // Unrecognized & image models MUST remain undefined (left blank)
    expect(lookupKnownTextModelContextLength('custom-inhouse-model-v9')).toBeUndefined()
    expect(lookupKnownTextModelContextLength('gpt-image-1.5')).toBeUndefined()
    expect(resolveModelProfile('custom-inhouse-model-v9').contextLength).toBeUndefined()

    const populated = autoPopulateModelProfiles(
      ['deepseek-r1', 'custom-inhouse-model-v9', 'gpt-image-1.5'],
      {}
    )
    expect(populated['deepseek-r1']?.contextLength).toBe(128_000)
    expect(populated['custom-inhouse-model-v9']).toBeUndefined()
    expect(populated['gpt-image-1.5']).toBeUndefined()
  })

  it('recovers in-flight thinking, output, tool calls, and subagents as interrupted on app restart', () => {
    const mockSession: Session = {
      id: 'sess_crash',
      workspaceId: 'ws_1',
      kind: 'chat',
      title: 'Crash test',
      folderName: 'crash',
      status: 'active',
      stage: 'd',
      started: true,
      unreadDone: false,
      hasError: false,
      selectedTextModel: 'gpt-5',
      selectedImageModel: 'gpt-image-1',
      contextUsedTokens: 1000,
      createdAt: 1000,
      updatedAt: 2000,
      items: [
        {
          id: 'msg_a1',
          role: 'assistant',
          mode: 'text',
          createdAt: 1500,
          model: 'gpt-5',
          content: 'Partial answer...',
          reasoning: 'Thinking step...',
          isStreaming: true,
          isReasoningActive: true,
          toolCalls: [
            {
              id: 'tc_1',
              name: 'inspect_psd',
              argsSummary: 'hero.psd',
              status: 'running',
              startedAt: 1600
            }
          ],
          blocks: [
            { id: 'b1', type: 'reasoning', text: 'Thinking step...', active: true },
            {
              id: 'b2',
              type: 'tool',
              toolCall: {
                id: 'tc_1',
                name: 'inspect_psd',
                argsSummary: 'hero.psd',
                status: 'running',
                startedAt: 1600
              }
            }
          ]
        }
      ],
      subAgents: [
        {
          id: 'sub_1',
          rootSessionId: 'sess_crash',
          parentId: 'sess_crash',
          workspaceId: 'ws_1',
          title: 'Helper',
          role: 'Artist',
          mode: 'continuable',
          status: 'running',
          activationCount: 1,
          selectedTextModel: 'gpt-5',
          selectedImageModel: 'gpt-image-1',
          contextUsedTokens: 0,
          createdAt: 1700,
          updatedAt: 1800,
          items: [
            {
              id: 'sub_a1',
              role: 'assistant',
              mode: 'text',
              createdAt: 1750,
              content: '',
              isStreaming: true
            }
          ]
        }
      ]
    }

    const { session: recovered, changed } = recoverInterruptedSession(mockSession, 5000)
    expect(changed).toBe(true)
    expect(recovered.items[0].isStreaming).toBe(false)
    expect(recovered.items[0].isReasoningActive).toBe(false)
    expect(recovered.items[0].interrupted).toBe(true)
    expect(recovered.items[0].toolCalls?.[0].status).toBe('error')
    expect(recovered.items[0].toolCalls?.[0].interrupted).toBe(true)
    expect(recovered.items[0].blocks?.[0].type === 'reasoning' && recovered.items[0].blocks?.[0].active).toBe(false)
    expect(recovered.subAgents?.[0].status).toBe('stopped')
    expect(recovered.subAgents?.[0].items[0].interrupted).toBe(true)
    expect(t('zh_CN', 'modelInterruptedWarn')).toBe('模型运行中断，请重试')

    // Running recovery a second time on already-recovered session is a no-op
    const second = recoverInterruptedSession(recovered, 6000)
    expect(second.changed).toBe(false)
  })

  it('recognizes Office documents, guards image uploads, injects LLM text context, and gates Office tools by control tier', () => {
    for (const ext of ['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx']) {
      expect(isOfficeDocFile(`/docs/spec${ext}`)).toBe(true)
      expect(isSupportedArtFile(`/docs/spec${ext}`)).toBe(true)
    }
    expect(isOfficeDocFile('/art/hero.png')).toBe(false)

    const officeAtt = {
      id: 'att_doc_1',
      kind: 'office' as const,
      name: 'character_brief.docx',
      path: '/cache/preview.png',
      sourcePath: '/ws/character_brief.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      officeInfo: {
        path: '/ws/character_brief.docx',
        name: 'character_brief.docx',
        format: 'docx',
        category: 'word' as const,
        legacy: false,
        pageCount: 2,
        summaryText: '# Character Spec\nIce blue armor with crisp silhouette.',
        previewPath: '/cache/preview.png'
      }
    }

    // Raw Office attachments must not be sent as binary image uploads
    expect(isLocalOnlyAttachment(officeAtt)).toBe(true)
    // Text context injection formats summary cleanly for text LLMs
    const ctx = buildOfficeAttachmentContextText([officeAtt])
    expect(ctx).toContain('character_brief.docx')
    expect(ctx).toContain('Ice blue armor')

    expect(ctx).toContain(officeAtt.id)
    expect(ctx).not.toContain(officeAtt.sourcePath)
    expect(getAllowedToolNames('auto_generate')).not.toContain('inspect_office_doc')
    expect(getAllowedToolNames('read_only', { enableOfficeTools: true })).toEqual([])
    const fillTools = getAllowedToolNames('fill_prompt', { enableOfficeTools: true })
    for (const r of OFFICE_READ_TOOLS) expect(fillTools).toContain(r)
    for (const w of OFFICE_WRITE_TOOLS) expect(fillTools).not.toContain(w)

    const autoTools = getAllowedToolNames('auto_generate', { enableOfficeTools: true })
    for (const r of OFFICE_READ_TOOLS) expect(autoTools).toContain(r)
    for (const w of OFFICE_WRITE_TOOLS) expect(autoTools).toContain(w)

    expect(SAFE_AGENT_TOOL_SPECS).not.toHaveProperty('edit_office_doc')
  })

  it('passes Office handles and screenshot metadata upstream without exposing local paths', async () => {
    const source = 'C:\\Private Studio\\Brief.pdf'
    const workspace = 'C:\\Artwork'
    const png = '/cache/office/page.png'
    const copyId = 'a'.repeat(32)
    const history: TimelineItem[] = [{
      id: 'user', role: 'user', mode: 'text', content: '', createdAt: 1,
      attachments: [{ id: 'brief', kind: 'office', name: 'Brief.pdf', path: png, sourcePath: source, mimeType: 'application/pdf' }]
    }]
    const toolContext = {
      workspaceRoot: workspace,
      history,
      outputDir: '/cache/office',
      saveToDevice: async () => true,
      callPython: async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
        if (method === 'inspect_pdf_document') {
          expect(params.file_path).toBe(source)
          return {
            path: source, previewPath: png, name: 'Brief.pdf', format: 'pdf', category: 'pdf',
            pageCount: 1, summaryText: 'Pencil sketch', formFields: ['Notes']
          } as T
        }
        if (method === 'export_office_working_document') {
          return { name: 'Saved.pdf', relativePath: 'Saved.pdf', path: `${workspace}\\Saved.pdf`, format: 'pdf' } as T
        }
        throw new Error(`Unable to process ${String(params.source_path)} in ${workspace}`)
      },
      renderPdf: async () => ({
        path: source, category: 'pdf' as const,
        pages: [{ index: 0, label: 'Page 1', path: png, width: 300, height: 400 }],
        longScreenshotPath: null, longWidth: 0, longHeight: 0
      })
    }
    const inspected = await executeOfficeAgentTool('inspect_office_doc', { attachment_id: 'brief' }, toolContext)
    expect(JSON.stringify(inspected.payload)).toContain('Pencil sketch')
    expect(JSON.stringify(inspected.payload)).not.toContain('Private Studio')
    expect(JSON.stringify(inspected.payload)).not.toContain(png)
    const screenshots = await executeOfficeAgentTool('render_office_screenshots', { attachment_id: 'brief' }, toolContext)
    expect(screenshots.previewImages).toEqual([png])
    expect(JSON.stringify(screenshots.payload)).not.toContain(png)
    const exported = await executeOfficeAgentTool('export_office_document', {
      working_copy_id: copyId, save_to_device: true
    }, toolContext)
    expect(exported.payload).toEqual({
      ok: true, name: 'Saved.pdf', relativePath: 'Saved.pdf', format: 'pdf', savedToDevice: true
    })
    await expect(executeOfficeAgentTool('copy_office_document', { attachment_id: 'brief' }, toolContext))
      .rejects.toThrow('Unable to process [local file] in [local file]')
    await expect(executeOfficeAgentTool('edit_office_document', {
      working_copy_id: source, operations: []
    }, toolContext)).rejects.toThrow(/ID returned/)
    expect(normalizeOfficeWorkspaceFile('Concepts\\Brief.pdf')).toBe('Concepts/Brief.pdf')
    for (const input of [source, '/home/local/Brief.pdf', '..\\Brief.pdf', 'tmp/../Brief.pdf', '//server/Brief.pdf']) {
      expect(() => normalizeOfficeWorkspaceFile(input)).toThrow(/relative/)
    }

    const completedTool = {
      id: 'tool', name: 'copy_office_document', argsSummary: source, status: 'completed' as const, startedAt: 1,
      finalResult: source, previewImages: [png], outputLog: JSON.stringify({ workingCopyId: copyId, path: source })
    }
    expect(formatOfficeToolHistory(completedTool)).toBe(`copy_office_document -> completed (working_copy_id=${copyId})`)
    expect(buildOfficeWorkingCopyContext({
      id: 'assistant', role: 'assistant', mode: 'text', content: '', createdAt: 2, toolCalls: [completedTool]
    })).toBe(`[Office working_copy_id: ${copyId}]`)
  })

  it('exposes Office selectors and resolves image IDs without accepting model-supplied file paths', async () => {
    const imagePath = 'C:\\Private Workspace\\Concept.png'
    const documentPath = 'C:\\Private Workspace\\Deck.pptx'
    const copyId = 'b'.repeat(32)
    const reference = { attachment_id: 'deck' }
    const context = {
      workspaceRoot: 'C:\\Private Workspace',
      outputDir: '/cache',
      history: [{
        id: 'user', role: 'user', mode: 'text', content: 'Use the attached concept', createdAt: 1,
        attachments: [
          { id: 'concept', kind: 'image', name: 'Concept.png', path: imagePath, sourcePath: imagePath, mimeType: 'image/png' },
          { id: 'deck', kind: 'office', name: 'Deck.pptx', path: documentPath, sourcePath: documentPath, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }
        ]
      }] satisfies TimelineItem[],
      saveToDevice: async () => true,
      renderPdf: async () => { throw new Error('Unexpected PDF operation') },
      callPython: async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
        if (method === 'read_office_structure') {
          expect(params.file_path).toBe(documentPath)
          expect(params.selector).toEqual({ slide: 1 })
          return { slides: [{ id: 256 }], next_offset: 1 } as T
        }
        expect(method).toBe('edit_office_working_document')
        expect(params.image_sources).toEqual({ concept: imagePath })
        return { workingCopyId: copyId, name: 'Deck.pptx' } as T
      }
    }
    const responseTools = getResponsesApiTools('auto_generate', { enableOfficeTools: true })
    expect(responseTools.find((tool) => tool.name === 'edit_office_document')).toMatchObject({ strict: false })
    const guide = await executeOfficeAgentTool('get_office_editing_guide', { format: 'pptx' }, context)
    expect(JSON.stringify(guide.payload)).toContain('replace_chart_data')
    expect(guide.payload.attachments).toEqual(expect.stringContaining('concept'))
    expect(guide.payload.attachments).not.toContain('Private Workspace')
    const structure = await executeOfficeAgentTool('read_office_structure', { ...reference, selector: { slide: 1 } }, context)
    expect(structure.payload).toMatchObject({ next_offset: 1, structure: expect.stringContaining('256') })
    const edit = await executeOfficeAgentTool('edit_office_document', {
      working_copy_id: copyId,
      operations: [{ action: 'add_image', image_attachment_id: 'concept' }],
      image_sources: { concept: 'C:\\Other\\Image.png' }
    }, context)
    expect(edit.payload.workingCopyId).toBe(copyId)
    await expect(executeOfficeAgentTool('edit_office_document', {
      working_copy_id: copyId,
      operations: [{ action: 'add_image', image_attachment_id: 'C:\\Other\\Image.png' }]
    }, context)).rejects.toThrow(/supported image attachment/)
  })

  it('copies the original Markdown code by block, including whitespace, literals and unfinished fences', () => {
    const source = '  <p onclick="fn()">&lt; $x$</p>  \r\n\tconst name = "@@ARITSIA_MATH_0@@"\r\n'
    const text = '$x$\r\n\r\n~~~html\r\n' + source + '\r\n~~~\r\n\r\n> ~~~ts\r\n> let b = 2\r\n> ~~~\r\n\r\n~~~js\r\nunfinished'
    expect(markdownCodeSource(text, 0)).toBe(source)
    expect(markdownCodeSource(text, 1)).toBe('let b = 2')
    expect(markdownCodeSource(text, 2)).toBe('unfinished')
    expect(markdownCodeSource(text, 3)).toBeUndefined()
  })

  it('keeps event handler names and source whitespace intact in copyable code', () => {
    const code = '  const onclick = handler\n\tconst path = "' + 'x'.repeat(2048) + '"'
    const html = renderFullMarkdownToHtml('~~~plaintext\n' + code + '\n~~~')
    expect(html).toContain(`>${code.replaceAll('"', '&quot;')}</code>`)
    expect(html).toContain('data-copy-code=""')
  })

  it('renders full GFM Markdown, syntax-highlighted code blocks, KaTeX math, and streaming fences', () => {
    const sample = [
      '## 构图分析',
      '',
      '| 模块 | 分辨率 | 状态 |',
      '| --- | --- | --- |',
      '| 立绘 | 2048×2048 | **完成** |',
      '',
      '内联公式 $E = mc^2$ 与价格 \\$100，以及代码 `$HOME` 不会被公式化。',
      '',
      '$$',
      '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
      '$$',
      '',
      '```ts',
      'const alpha: number = 42',
      '```'
    ].join('\n')

    const html = renderFullMarkdownToHtml(sample, { locale: 'zh_CN', streaming: false })
    expect(html).toContain('<h2>构图分析</h2>')
    expect(html).toContain('class="ag-table-wrap"')
    expect(html).toContain('<table>')
    expect(html).toContain('class="katex"')
    expect(html).toContain('class="ag-math-block"')
    expect(html).toContain('<code>$HOME</code>')
    expect(html).toContain('class="ag-code-block"')
    expect(html).toContain('data-copy-code=')
    expect(html).toContain('hljs-keyword')

    // Streaming partial unclosed code fence should balance cleanly instead of breaking layout
    const streamingHtml = renderFullMarkdownToHtml('```python\ndef hello():\n  return 1', {
      locale: 'en_US',
      streaming: true
    })
    expect(streamingHtml).toContain('class="ag-code-block"')
    expect(streamingHtml).toContain('hljs-keyword')
  })

  it('parses base64 returns, GPT-Image partial SSE streams, and Google Gemini / Nano Banana native payloads', () => {
    expect(getDefaultImageBaseUrl('gemini')).toBe(OFFICIAL_GEMINI_BASE_URL)
    expect(filterImageModels(['gemini-2.5-flash-image', 'nano-banana-pro', 'gemini-2.5-pro'])).toEqual([
      'gemini-2.5-flash-image',
      'nano-banana-pro'
    ])
    expect(detectModelVendor('nano-banana-pro')).toBe('gemini')
    expect(stripGeminiModelPrefix('models/gemini-2.5-flash-image')).toBe('gemini-2.5-flash-image')
    expect(supportsGptImageStreaming('gpt-image-1.5')).toBe(true)
    expect(supportsGptImageStreaming('chatgpt-image-latest')).toBe(true)
    expect(supportsGptImageStreaming('doubao-seedream-4-0')).toBe(false)

    // Base64 magic detection & data URI stripping
    expect(parseBase64ImageData('data:image/jpeg;base64,/9j/4AAQ\nSkZJRg==')).toEqual({
      base64: '/9j/4AAQSkZJRg==',
      mimeType: 'image/jpeg',
      ext: 'jpg'
    })
    expect(parseBase64ImageData('UklGRh4AAABXRUJQ')).toEqual({
      base64: 'UklGRh4AAABXRUJQ',
      mimeType: 'image/webp',
      ext: 'webp'
    })

    // OpenAI / proxy base64 & data URI extraction
    const openAiCands = extractRawImageCandidates({
      data: [
        { b64_json: 'iVBORw0KGgo=', revised_prompt: 'Stylized knight' },
        { url: 'data:image/jpeg;base64,/9j/4AAQ==' }
      ]
    })
    expect(openAiCands).toHaveLength(2)
    expect(openAiCands[0].b64).toBe('iVBORw0KGgo=')
    expect(openAiCands[1].b64).toContain('/9j/4AAQ==')

    // Google Gemini / Nano Banana native generateContent inlineData response
    const geminiCands = extractRawImageCandidates({
      candidates: [
        {
          content: {
            parts: [
              { text: 'Here is your concept art.' },
              { inlineData: { mimeType: 'image/jpeg', data: '/9j/4AAQNanoBanana==' } }
            ]
          }
        }
      ]
    })
    expect(geminiCands).toHaveLength(1)
    expect(geminiCands[0]).toEqual({
      b64: '/9j/4AAQNanoBanana==',
      mimeType: 'image/jpeg',
      revisedPrompt: 'Here is your concept art.'
    })

    // GPT-Image streaming SSE partial & completed events
    const partialEv = parseImageSseEvent({
      type: 'image_generation.partial_image',
      partial_image_index: 0,
      b64_json: 'iVBORpartial==',
      output_format: 'png'
    })
    expect(partialEv).toEqual({
      kind: 'partial',
      b64: 'iVBORpartial==',
      mimeType: 'image/png',
      partialIndex: 1
    })

    const completedEv = parseImageSseEvent({
      type: 'image_edit.completed',
      b64_json: 'iVBORfinal=='
    })
    expect(completedEv.kind).toBe('completed')
    if (completedEv.kind === 'completed') {
      expect(completedEv.candidates[0].b64).toBe('iVBORfinal==')
    }

    // Aspect ratio & Gemini block reason helpers
    expect(sizeToGeminiImageConfig('1536x1024', 'high', 'gemini-3-pro-image-preview')).toEqual({
      aspectRatio: '3:2',
      imageSize: '2K'
    })
    expect(sizeToGeminiImageConfig('1024x1024', 'auto', 'gemini-2.5-flash-image')).toEqual({
      aspectRatio: '1:1'
    })
    expect(
      extractGeminiBlockReason({ promptFeedback: { blockReason: 'SAFETY' } })
    ).toContain('SAFETY')
  })
})
