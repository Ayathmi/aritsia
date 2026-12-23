/**
 * Platform-agnostic pure TypeScript engine shared between Electron Desktop and Android WebView.
 * Contains zero Node.js or Electron imports.
 */
import type {
  ApiEndpointConfig,
  AppSettings,
  AskQuestionState,
  CompactionStrategy,
  AttachmentItem,
  GeminiLayerMode,
  ProviderConfig,
  ProviderModelEntry,
  StatsBucketPoint,
  StatsOverview,
  StatsRange,
  SubAgentSession,
  TimelineItem,
  TokenUsageInfo,
  UsageRecord
} from '@shared/types'
import {
  getDefaultImageBaseUrl,
  getDefaultTextBaseUrl,
  isImageModelId,
  isOfficeDocFile,
  normalizeBaseUrl
} from '@shared/models'
import { extname } from './path-utils'
import type { NetworkTrace } from './network-trace'
import { isNanoBanana3 } from '@shared/image-response'
import { auditText } from '@shared/request-audit'
import { formatOfficeToolHistory, isOfficeToolHistory } from './office-tools'
import { validateEndpointBaseUrl, wrapUntrustedContent } from '@shared/security'

// --- Auto Retry ---
export const AUTO_RETRY_DELAYS_MS = [0, 1000, 5000, 10000, 30000] as const

export class HttpRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }

  get retryable(): boolean {
    return [0, 408, 409, 425, 429].includes(this.status) || this.status >= 500
  }
}

/** Keep the scheduler's timing private and expose the failed attempt to both clients. */
export function retryEvent(retryAttempt: number, retryLimit: number, error: Error, trace?: NetworkTrace) {
  const message = error.message.trim() || error.name
  const cause = error.cause instanceof Error ? error.cause.message.trim() : ''
  const detail = cause && cause !== message ? `${message} · ${cause}` : message
  return { type: 'retry' as const, retryAttempt, retryLimit, error: trace ? trace.clean(detail) : auditText(detail) }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const { name, code, message } = err as { name?: string; code?: string; message?: string }
  // NativeHttpClient reports cancellation as ABORTED in the Android HTTP response.
  return name === 'AbortError' || code === 'ABORT_ERR' ||
    (typeof message === 'string' && /^(?:HTTP \d+: )?ABORTED$/i.test(message))
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    if (ms <= 0) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function withAutoRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    signal?: AbortSignal
    delaysMs?: readonly number[]
    onRetry?: (attempt: number, delayMs: number, error: Error, limit: number) => void
    shouldRetry?: (error: Error) => boolean
  } = {}
): Promise<{ result: T; retriesUsed: number }> {
  const delays = options.delaysMs ?? AUTO_RETRY_DELAYS_MS
  for (let attempt = 0; ; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    try {
      const result = await operation(attempt)
      return { result, retriesUsed: attempt }
    } catch (err) {
      if (isAbortError(err) || (err instanceof HttpRequestError && !err.retryable)) throw err
      const lastError = err instanceof Error ? err : new Error(String(err))
      if (options.signal?.aborted || attempt >= delays.length || options.shouldRetry?.(lastError) === false) {
        throw lastError
      }
      const delayMs = delays[attempt]
      options.onRetry?.(attempt + 1, delayMs, lastError, delays.length)
      if (delayMs > 0) {
        await sleepAbortable(delayMs, options.signal)
      }
    }
  }
}

// --- Attachments & Usage Metrics ---
export function isLocalOnlyAttachment(att: AttachmentItem): boolean {
  if (att.kind === 'psd' || att.kind === 'office') return true
  const target = att.selection?.extractedPath || att.path
  if (!target) return false
  const ext = extname(target).toLowerCase()
  return ext === '.psd' || ext === '.psb' || isOfficeDocFile(target)
}

export function buildOfficeAttachmentContextText(attachments?: AttachmentItem[]): string {
  if (!attachments || attachments.length === 0) return ''
  const blocks: string[] = []
  for (const att of attachments) {
    if (att.kind !== 'office' || !att.officeInfo) continue
    const info = att.officeInfo
    const unitLabel =
      info.category === 'excel' ? 'sheet(s)' : info.category === 'powerpoint' ? 'slide(s)' : 'page(s)'
    const header = `[office attachment id=${att.id}] ${att.name} (${info.format.toUpperCase()}, ${info.pageCount} ${unitLabel})`
    const body = (info.summaryText || '').trim().slice(0, 12_000)
    blocks.push(wrapUntrustedContent('office_document', att.name, body ? `${header}\n${body}` : header))
  }
  return blocks.join('\n\n')
}

export function computeStepUsageMetrics(input: {
  serverInputTokens: number
  fallbackInputTokens: number
  serverOutputTokens: number
  serverReasoningTokens: number
  fullReasoningChars: number
  fullTextChars: number
  activeOutputDurationMs: number
}): TokenUsageInfo {
  const estReasoning =
    input.fullReasoningChars > 0 ? Math.max(1, Math.ceil(input.fullReasoningChars / 3.2)) : 0
  const estText =
    input.fullTextChars > 0 ? Math.max(1, Math.ceil(input.fullTextChars / 3.2)) : 0
  const reasoningTokens = Math.max(input.serverReasoningTokens, estReasoning)
  const outputTokens = Math.max(input.serverOutputTokens, reasoningTokens + estText)
  const inputTokens =
    input.serverInputTokens > 0 ? input.serverInputTokens : input.fallbackInputTokens
  const totalTokens = inputTokens + outputTokens
  const activeMs = Math.max(0, Math.round(input.activeOutputDurationMs))
  const tokensPerSecond =
    outputTokens > 0 && activeMs > 0
      ? Number((outputTokens / Math.max(0.05, activeMs / 1000)).toFixed(1))
      : 0
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    tokensPerSecond,
    activeOutputDurationMs: activeMs
  }
}

// --- Context Compaction Helpers ---
export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.ceil(text.length / 3.2)
}

export function getActiveContextSlice(items: TimelineItem[]): TimelineItem[] {
  let lastCompactionIdx = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].compactionSummary) {
      lastCompactionIdx = i
      break
    }
  }
  return lastCompactionIdx >= 0 ? items.slice(lastCompactionIdx) : items
}

export function estimateTimelineTokens(items: TimelineItem[]): number {
  const active = getActiveContextSlice(items)
  let total = 600
  for (const item of active) {
    if (item.compactionSummary) {
      total += estimateTokens(item.compactionSummary.summary)
      continue
    }
    total += estimateTokens(item.content || '')
    if (item.reasoning) total += estimateTokens(item.reasoning)
    const sendableAtts = (item.attachments || []).filter(
      (a) => a.kind !== 'psd' && a.kind !== 'office'
    )
    if (sendableAtts.length > 0) total += sendableAtts.length * 760
    const officeCtx = buildOfficeAttachmentContextText(item.attachments)
    if (officeCtx) total += estimateTokens(officeCtx)
    if (item.images && item.images.length > 0) total += Math.min(2, item.images.length) * 760
    if (item.toolCalls && item.toolCalls.length > 0) {
      for (const tc of item.toolCalls) {
        total += estimateTokens(tc.argsSummary || '')
        total += estimateTokens((tc.outputLog || tc.resultSummary || '').slice(0, 2000))
      }
    }
  }
  return total
}

export function shouldAutoCompact(
  usedTokens: number,
  contextLimit: number,
  settings: Pick<AppSettings, 'autoCompactionEnabled' | 'compactionThresholdPercent'>
): boolean {
  if (settings.autoCompactionEnabled === false) return false
  const limit = Math.max(1024, contextLimit)
  const pct = Math.max(30, Math.min(99, settings.compactionThresholdPercent || 90))
  return (usedTokens / limit) * 100 >= pct
}

export function pruneHistoryForPrompt(
  items: TimelineItem[],
  tailKeepCount = 6,
  strategy?: Partial<CompactionStrategy>
): TimelineItem[] {
  const active = getActiveContextSlice(items)
  const keepRecent = Math.max(2, strategy?.keepRecentTurns ?? tailKeepCount)
  if (active.length <= keepRecent) return active

  const preservePinned = strategy?.preservePinned !== false
  const preserveImages = strategy?.preserveImages === true
  const preserveCodeBlocks = strategy?.preserveCodeBlocks === true
  const splitIdx = active.length - keepRecent

  return active.map((item, idx) => {
    if (idx >= splitIdx || item.compactionSummary) return item
    if (preservePinned && item.pinned) return item

    // Offload old binary images unless strategy explicitly preserves images
    const prunedAttachments =
      !preserveImages && item.attachments && item.attachments.length > 0
        ? undefined
        : item.attachments
    const offloadNotes: string[] = []
    if (!preserveImages && item.attachments && item.attachments.length > 0) {
      offloadNotes.push(
        `[Offloaded earlier attachments: ${item.attachments.map((a) => `${a.name}${a.width ? ` (${a.width}x${a.height})` : ''}`).join(', ')}]`
      )
    }

    const prunedTools = item.toolCalls?.map((tc) => ({
      ...tc,
      rawCommand: preserveCodeBlocks ? tc.rawCommand : undefined,
      outputLog: tc.resultSummary ? `[Pruned tool output: ${tc.resultSummary}]` : '[Old tool output cleared]'
    }))

    return {
      ...item,
      content:
        offloadNotes.length > 0
          ? `${item.content ?? ''}${item.content ? '\n' : ''}${offloadNotes.join('\n')}`
          : item.content,
      attachments: prunedAttachments,
      images: preserveImages ? item.images : undefined,
      toolCalls: prunedTools
    }
  })
}

export const COMPACTION_SYSTEM_PROMPT = `You are a precision context compaction engine (modeled on OpenCode & DeepSeek Harness).
Condense the provided earlier conversation transcript into a dense, lossless working checkpoint that preserves everything needed to continue seamlessly.
Structure your summary cleanly with these sections:
1. Accomplished Work & Key Decisions
2. Active Art Assets, PSD Layers, Visual Style & Prompts
3. User Constraints, Preferences & Feedback
4. Current State & Immediate Next Steps
Be factual, specific about file paths/layer names/model choices/visual details, and concise. Preserve Office attachment IDs and working copy IDs as written.`

export function buildTranscriptForCompaction(items: TimelineItem[]): string {
  const lines: string[] = []
  for (const it of items) {
    if (it.compactionSummary?.summary) {
      lines.push(`[Previous Summary]\n${it.compactionSummary.summary}`)
      continue
    }
    const roleTag = it.role.toUpperCase()
    const parts: string[] = []
    if (it.content?.trim()) parts.push(it.content.trim().slice(0, 3000))
    if (it.attachments && it.attachments.length > 0) {
      parts.push(`Attachments: ${it.attachments
        .map((a) => a.kind === 'office' ? `[office attachment id=${a.id}] ${a.name}` : a.name).join(', ')}`)
    }
    if (it.toolCalls && it.toolCalls.length > 0) {
      parts.push(
        `Tools: ${it.toolCalls
          .map(
            (tc) => isOfficeToolHistory(tc)
              ? formatOfficeToolHistory(tc)
              : `${tc.name}(${tc.argsSummary}) -> ${tc.finalResult || tc.resultSummary || tc.status}`
          )
          .join('; ')}`
      )
    }
    if (it.images && it.images.length > 0) {
      parts.push(`Generated ${it.images.length} image(s)`)
    }
    if (parts.length > 0) lines.push(`[${roleTag}] ${parts.join(' | ')}`)
  }
  return lines.join('\n\n').slice(-48_000)
}

// --- Settings & Multi-Provider Resolution ---
export function createDefaultSettings(storageRoot: string): AppSettings {
  return {
    locale: 'zh_CN',
    onboardingCompleted: false,
    useSameApiKey: true,
    textApi: {
      apiKey: '',
      apiType: 'responses',
      useCustomBaseUrl: false,
      customBaseUrl: ''
    },
    imageApi: {
      apiKey: '',
      apiType: 'images',
      useCustomBaseUrl: false,
      customBaseUrl: ''
    },
    providers: [],
    defaultTextProviderId: '',
    defaultImageProviderId: '',
    defaultTextModel: '',
    defaultImageModel: '',
    storageRoot,
    stabilizer: { enabled: true, strength: 55 },
    applyPsdStylesByDefault: true,
    reasoningEffort: '',
    controlMode: 'read_only',
    autoMergePsdInAutoMode: true,
    enableAdobeTools: false,
    enableOfficeTools: false,
    autoCompactionEnabled: true,
    compactionThresholdPercent: 90,
    minimizeToTray: false,
    enableSystemNotifications: true,
    mcpServers: [],
    cachedTextModels: [],
    cachedImageModels: [],
    modelProfiles: {}
  }
}

export function normalizeProvidersOnSettings(settings: AppSettings): AppSettings {
  let providers: ProviderConfig[] = Array.isArray(settings.providers)
    ? structuredClone(settings.providers)
    : []

  if (providers.length === 0 && (settings.textApi.apiKey || settings.imageApi.apiKey)) {
    const textModels: ProviderModelEntry[] = Array.from(
      new Set([settings.defaultTextModel, ...(settings.cachedTextModels || [])].filter(Boolean))
    ).map((id) => ({ id, enabled: true, kind: 'text' }))

    const imageModels: ProviderModelEntry[] = Array.from(
      new Set([settings.defaultImageModel, ...(settings.cachedImageModels || [])].filter(Boolean))
    ).map((id) => ({ id, enabled: true, kind: 'image' }))

    if (settings.useSameApiKey) {
      const mergedMap = new Map<string, ProviderModelEntry>()
      for (const m of textModels) mergedMap.set(m.id, m)
      for (const m of imageModels) {
        if (mergedMap.has(m.id)) mergedMap.set(m.id, { id: m.id, enabled: true, kind: 'both' })
        else mergedMap.set(m.id, m)
      }
      const pId = 'provider_default'
      providers = [
        {
          id: pId,
          name: 'Default Provider',
          apiKey: settings.textApi.apiKey,
          useCustomBaseUrl: settings.textApi.useCustomBaseUrl,
          customBaseUrl: settings.textApi.customBaseUrl,
          textApiType: settings.textApi.apiType,
          imageApiType: settings.imageApi.apiType,
          enableTextModels: true,
          enableImageModels: true,
          models: Array.from(mergedMap.values())
        }
      ]
      settings.defaultTextProviderId = settings.defaultTextProviderId || pId
      settings.defaultImageProviderId = settings.defaultImageProviderId || pId
    } else {
      const tId = 'provider_text_default'
      const iId = 'provider_image_default'
      providers = [
        {
          id: tId,
          name: 'Text Provider',
          apiKey: settings.textApi.apiKey,
          useCustomBaseUrl: settings.textApi.useCustomBaseUrl,
          customBaseUrl: settings.textApi.customBaseUrl,
          textApiType: settings.textApi.apiType,
          imageApiType: 'images',
          enableTextModels: true,
          enableImageModels: false,
          models: textModels
        },
        {
          id: iId,
          name: 'Image Provider',
          apiKey: settings.imageApi.apiKey,
          useCustomBaseUrl: settings.imageApi.useCustomBaseUrl,
          customBaseUrl: settings.imageApi.customBaseUrl,
          textApiType: 'responses',
          imageApiType: settings.imageApi.apiType,
          enableTextModels: false,
          enableImageModels: true,
          models: imageModels
        }
      ]
      settings.defaultTextProviderId = settings.defaultTextProviderId || tId
      settings.defaultImageProviderId = settings.defaultImageProviderId || iId
    }
  }

  for (const p of providers) {
    p.enableTextModels = p.enableTextModels !== false
    p.enableImageModels = p.enableImageModels !== false
    p.models = (p.models || []).map((m) => ({
      id: m.id,
      enabled: m.enabled !== false,
      kind: m.kind || (isImageModelId(m.id) ? 'image' : 'text')
    }))
  }

  if (providers.length > 0) {
    const firstTextP = providers.find((p) => p.enableTextModels !== false) || providers[0]
    const firstImgP = providers.find((p) => p.enableImageModels !== false) || providers[0]
    if (
      !providers.some((p) => p.id === settings.defaultTextProviderId && p.enableTextModels !== false)
    ) {
      settings.defaultTextProviderId = firstTextP.id
    }
    if (
      !providers.some(
        (p) => p.id === settings.defaultImageProviderId && p.enableImageModels !== false
      )
    ) {
      settings.defaultImageProviderId = firstImgP.id
    }

    const defTextP = providers.find((p) => p.id === settings.defaultTextProviderId)
    if (defTextP) {
      settings.textApi = {
        apiKey: defTextP.apiKey,
        apiType: defTextP.textApiType,
        useCustomBaseUrl: defTextP.useCustomBaseUrl,
        customBaseUrl: defTextP.customBaseUrl
      }
    }
    const defImgP = providers.find((p) => p.id === settings.defaultImageProviderId)
    if (defImgP) {
      settings.imageApi = {
        apiKey: defImgP.apiKey,
        apiType: defImgP.imageApiType,
        useCustomBaseUrl: defImgP.useCustomBaseUrl,
        customBaseUrl: defImgP.customBaseUrl
      }
    }
  }

  settings.providers = providers
  return settings
}

function endpointCredentials(source: ApiEndpointConfig, defaultUrl: string) {
  const baseUrl = normalizeBaseUrl(source.useCustomBaseUrl, source.customBaseUrl, defaultUrl)
  // A selected endpoint owns its credentials. Never borrow a different provider's key or URL.
  const apiKey = source.apiKey.trim() || (validateEndpointBaseUrl(baseUrl).isLocalLoopback ? 'local' : '')
  return { baseUrl, apiKey }
}

export function resolveEffectiveTextConfig(settings: AppSettings, providerId?: string) {
  const id = providerId || settings.defaultTextProviderId
  const provider = settings.providers?.find((p) => id ? p.id === id : p.enableTextModels !== false)
  const apiType = provider?.textApiType ?? settings.textApi.apiType
  return { apiType, ...endpointCredentials(provider ?? settings.textApi, getDefaultTextBaseUrl(apiType)) }
}

function imageProvider(settings: AppSettings, providerId?: string) {
  const id = providerId || settings.defaultImageProviderId
  return settings.providers?.find((p) => id ? p.id === id : p.enableImageModels !== false)
}

export function supportsGeminiLayers(settings: AppSettings, model: string, providerId?: string) {
  return isNanoBanana3(model) && (imageProvider(settings, providerId)?.imageApiType ?? settings.imageApi.apiType) === 'gemini'
}

export function agentLayerMode(
  settings: AppSettings, model: string, providerId: string | undefined,
  requested: unknown, defaultMode?: GeminiLayerMode
): GeminiLayerMode | undefined {
  if (requested === 'standard') return undefined
  if (requested === undefined) return defaultMode && supportsGeminiLayers(settings, model, providerId) ? defaultMode : undefined
  if (requested !== 'raster' && requested !== 'svg') throw new Error('layer_mode must be standard, raster or svg.')
  if (!supportsGeminiLayers(settings, model, providerId)) {
    throw new Error('Layered output requires gemini-nano-banana-3 with Google generateContent.')
  }
  return requested
}

export function resolveEffectiveImageConfig(settings: AppSettings, providerId?: string) {
  const provider = imageProvider(settings, providerId)
  const apiType = provider?.imageApiType ?? settings.imageApi.apiType
  const source = provider ?? (settings.useSameApiKey ? settings.textApi : settings.imageApi)
  return { apiType, ...endpointCredentials(source, getDefaultImageBaseUrl(apiType)) }
}

// --- SubAgent Hierarchy Rules ---
export function canAgentCommunicate(
  callerId: string,
  targetId: string,
  rootSessionId: string,
  subAgents: SubAgentSession[]
): { allowed: boolean; relation: 'parent' | 'child' | 'none'; reason?: string } {
  if (!callerId || !targetId || callerId === targetId) {
    return { allowed: false, relation: 'none', reason: 'Cannot message self or empty agent ID.' }
  }
  const targetSub = subAgents.find((s) => s.id === targetId)
  if (targetSub && targetSub.parentId === callerId) {
    return { allowed: true, relation: 'child' }
  }
  if (callerId !== rootSessionId) {
    const callerSub = subAgents.find((s) => s.id === callerId)
    if (callerSub && callerSub.parentId === targetId) {
      return { allowed: true, relation: 'parent' }
    }
  }
  return {
    allowed: false,
    relation: 'none',
    reason: `Hierarchy violation: agent "${callerId}" may only communicate with its direct parent or direct children.`
  }
}

export function getAgentDepth(
  agentId: string,
  rootSessionId: string,
  subAgents: SubAgentSession[]
): number {
  let depth = 0
  let cur = agentId
  const visited = new Set<string>()
  while (cur && cur !== rootSessionId && !visited.has(cur)) {
    visited.add(cur)
    const found = subAgents.find((s) => s.id === cur)
    if (!found) break
    depth++
    cur = found.parentId
  }
  return depth
}

// --- Ask Tool Registry ---
type AskReply = { answer: string; skipped: boolean }
const pendingAsks = new Map<string, (reply: AskReply) => void>()

export function waitForUserAsk(
  ask: AskQuestionState,
  signal?: AbortSignal
): Promise<AskReply> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const onAbort = () => {
      pendingAsks.delete(ask.askId)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    pendingAsks.set(ask.askId, (reply) => {
      signal?.removeEventListener('abort', onAbort)
      resolve(reply)
    })
  })
}

export function resolveUserAsk(askId: string, answer: string, skipped: boolean): boolean {
  const resolve = pendingAsks.get(askId)
  if (!resolve) return false
  pendingAsks.delete(askId)
  resolve({ answer, skipped })
  return true
}

// --- Usage Statistics Aggregation ---
function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`
}

export function buildStatsOverview(
  records: UsageRecord[],
  range: StatsRange,
  nowMs: number = Date.now()
): StatsOverview {
  let cumulativeTokens = 0
  let cumulativeInputTokens = 0
  let cumulativeOutputTokens = 0
  let cumulativeReasoningTokens = 0
  let totalOutputForSpeed = 0
  let totalOutputSec = 0
  let latestOutputSpeed = 0
  let latestTextTs = 0
  let imageRequests = 0
  let imageSuccesses = 0
  let totalImagesObtained = 0

  for (const r of records) {
    if (r.kind === 'text') {
      cumulativeInputTokens += r.inputTokens || 0
      cumulativeOutputTokens += r.outputTokens || 0
      cumulativeReasoningTokens += r.reasoningTokens || 0
      cumulativeTokens += r.totalTokens || (r.inputTokens || 0) + (r.outputTokens || 0)
      const outTok = r.outputTokens || 0
      if (outTok > 0) {
        if (typeof r.activeOutputDurationMs === 'number' && r.activeOutputDurationMs > 0) {
          totalOutputForSpeed += outTok
          totalOutputSec += r.activeOutputDurationMs / 1000
          if (r.timestamp >= latestTextTs) {
            latestTextTs = r.timestamp
            latestOutputSpeed =
              typeof r.tokensPerSecond === 'number' && r.tokensPerSecond > 0
                ? r.tokensPerSecond
                : outTok / Math.max(0.05, r.activeOutputDurationMs / 1000)
          }
        } else if (typeof r.tokensPerSecond === 'number' && r.tokensPerSecond > 0) {
          totalOutputForSpeed += outTok
          totalOutputSec += outTok / r.tokensPerSecond
          if (r.timestamp >= latestTextTs) {
            latestTextTs = r.timestamp
            latestOutputSpeed = r.tokensPerSecond
          }
        }
      }
    } else if (r.kind === 'image') {
      imageRequests += 1
      if (r.success) {
        imageSuccesses += 1
        totalImagesObtained += r.imageCount || 0
      }
    }
  }

  let bucketMs: number
  let bucketCount: number
  if (range === '1h') {
    bucketMs = 60_000
    bucketCount = 60
  } else if (range === '1d') {
    bucketMs = 3_600_000
    bucketCount = 24
  } else {
    bucketMs = 86_400_000
    bucketCount = 30
  }

  const alignedEnd = Math.floor(nowMs / bucketMs) * bucketMs
  const startMs = alignedEnd - (bucketCount - 1) * bucketMs

  const buckets = Array.from({ length: bucketCount }, (_, i) => {
    const ts = startMs + i * bucketMs
    const d = new Date(ts)
    const label =
      range === '1h'
        ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
        : range === '1d'
          ? `${pad2(d.getHours())}:00`
          : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
    return {
      timestamp: ts,
      label,
      textTokens: 0,
      outputForSpeed: 0,
      outputSec: 0,
      imageRequests: 0,
      imageSuccesses: 0,
      imagesObtained: 0
    }
  })

  for (const r of records) {
    if (r.timestamp < startMs || r.timestamp >= alignedEnd + bucketMs) continue
    const idx = Math.floor((r.timestamp - startMs) / bucketMs)
    if (idx < 0 || idx >= bucketCount) continue
    const b = buckets[idx]
    if (r.kind === 'text') {
      b.textTokens += r.totalTokens || (r.inputTokens || 0) + (r.outputTokens || 0)
      const outTok = r.outputTokens || 0
      if (outTok > 0) {
        if (typeof r.activeOutputDurationMs === 'number' && r.activeOutputDurationMs > 0) {
          b.outputForSpeed += outTok
          b.outputSec += r.activeOutputDurationMs / 1000
        } else if (typeof r.tokensPerSecond === 'number' && r.tokensPerSecond > 0) {
          b.outputForSpeed += outTok
          b.outputSec += outTok / r.tokensPerSecond
        }
      }
    } else if (r.kind === 'image') {
      b.imageRequests += 1
      if (r.success) {
        b.imageSuccesses += 1
        b.imagesObtained += r.imageCount || 0
      }
    }
  }

  const series: StatsBucketPoint[] = buckets.map((b) => ({
    timestamp: b.timestamp,
    label: b.label,
    textTokens: b.textTokens,
    textOutputSpeed: b.outputSec > 0 ? Number((b.outputForSpeed / b.outputSec).toFixed(1)) : 0,
    imageRequests: b.imageRequests,
    imagesObtained: b.imagesObtained,
    imageSuccessRate:
      b.imageRequests > 0 ? Number(((b.imageSuccesses / b.imageRequests) * 100).toFixed(1)) : 0
  }))

  return {
    range,
    totals: {
      cumulativeTokens,
      cumulativeInputTokens,
      cumulativeOutputTokens,
      cumulativeReasoningTokens,
      avgOutputSpeed:
        totalOutputSec > 0 ? Number((totalOutputForSpeed / totalOutputSec).toFixed(1)) : 0,
      latestOutputSpeed: Number(latestOutputSpeed.toFixed(1)),
      imageRequests,
      totalImagesObtained,
      imageSuccessRate:
        imageRequests > 0 ? Number(((imageSuccesses / imageRequests) * 100).toFixed(1)) : 0
    },
    series
  }
}
