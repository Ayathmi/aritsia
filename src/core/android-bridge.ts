/**
 * Complete Android implementation of `window.aritsia` (AritsiaBridge).
 * Installed automatically in `src/renderer/main.tsx` when running inside the Android WebView shell.
 */
import { generateChatTitle } from './chat-title'
import { workspaceInstructions } from '@shared/agent-instructions'
import type { AritsiaBridge } from '../shared/bridge-types'
import { AndroidAuditStore } from './android-audit'
import { AndroidSecretStore } from './android-secrets'
import type {
  AppSettings,
  AuditLogEntry,
  AskQuestionState,
  AttachmentItem,
  ControlMode,
  GeneratedImageItem,
  GenerationRecord,
  GifDisassembleResult,
  ImageGenEvent,
  ImageInspectResult,
  NetworkAuditEntry,
  OfficeDocInfo,
  OfficeRenderResult,
  PsdInspectResult,
  PythonRuntimeStatus,
  SecretProtectionStatus,
  Session,
  SubAgentMode,
  SubAgentSession,
  TextStreamEvent,
  TimelineItem,
  TokenUsageInfo,
  TraceEvent,
  UsageRecord,
  Workspace,
  WorkspaceFileEntry
} from '@shared/types'
import {
  getModelContextLimit,
  guessOfficeMimeType,
  isOfficeDocFile,
  type ModelVendor
} from '@shared/models'
import { insertCompactionCheckpoint } from '@shared/timelineQueue'
import { getAllowedToolNames, isOfficeAgentTool, isOfficeWriteTool, parseToolArguments } from '@shared/agent-tools'
import { evaluateToolAuthorization } from '@shared/capability-policy'
import { redactSensitiveText, validateEndpointBaseUrl } from '@shared/security'
import { importSafeConfigTemplate, stripSecretsForExport } from '@shared/safe-config'
import { executeOfficeAgentTool, isOfficeContentReadTool, officeMaxPages } from './office-tools'
import { describeGeneratedImage, executeGeneratedImageTool, resolveImageEditReferences, type GeneratedImageContext } from './generated-image-tools'
import { renderPdfOfficeScreenshotsAndroid } from './android-pdf-screenshots'
import {
  buildStatsOverview,
  canAgentCommunicate,
  createDefaultSettings,
  estimateTimelineTokens,
  getActiveContextSlice,
  getAgentDepth,
  isAbortError,
  isLocalOnlyAttachment,
  normalizeProvidersOnSettings,
  resolveEffectiveImageConfig,
  resolveEffectiveTextConfig,
  resolveUserAsk,
  shouldAutoCompact,
  waitForUserAsk
} from './pure-engine'
import {
  basename,
  extname,
  guessImageMimeType,
  isPosixToolPathAllowed,
  joinPath,
  sanitizeFsName
} from './path-utils'
import {
  ensureNativeCallbacksRegistered,
  invokeNative,
  onNativeEvent,
  type NativeHttpResponse,
  type NativeEnvInfo
} from './native-protocol'
import {
  fetchModelsNative,
  runContextCompactionNative,
  runImageGenerationNativeWithRetry as runNativeImageRequest,
  runTextStreamNativeWithRetry as runNativeTextRequest
} from './android-openai'

const VENDOR_LOGO_URLS: Partial<Record<ModelVendor, string>> = {
  deepseek: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/deepseek-color.svg',
  glm: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/zhipu-color.svg',
  kimi: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/kimi-color.svg',
  minimax: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/minimax-color.svg',
  qwen: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/qwen-color.svg',
  chatgpt: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/openai.svg',
  anthropic: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/claude-color.svg',
  gemini: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/gemini-color.svg',
  step: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/stepfun-color.svg',
  doubao: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/doubao-color.svg',
  bailian: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/alibabacloud-color.svg'
}

export function createAndroidAritsiaBridge(): AritsiaBridge {
  ensureNativeCallbacksRegistered()

  let envPromise: Promise<NativeEnvInfo> | null = null
  const getEnv = (): Promise<NativeEnvInfo> => {
    if (!envPromise) {
      envPromise = invokeNative<NativeEnvInfo>('env.getInfo')
    }
    return envPromise
  }

  // In-memory hydrated caches backed by Kotlin native filesDir
  let settingsCache: AppSettings | null = null
  let workspacesCache: Workspace[] | null = null
  let sessionsCache: Map<string, Session> | null = null
  let usageCache: UsageRecord[] | null = null
  let historyCache: GenerationRecord[] | null = null
  const secretStore = new AndroidSecretStore()
  const audit = new AndroidAuditStore(async () => (await getEnv()).storageRoot)
  let initialSettings: Promise<AppSettings> | null = null
  let initialWorkspaces: Promise<Workspace[]> | null = null
  let lastSettingsWrite: Promise<unknown> = Promise.resolve()

  const logAudit = (event: Omit<AuditLogEntry, 'id' | 'timestamp' | 'prevHash' | 'hash'>) =>
    audit.append(event, settingsCache?.redactPathsInLogs).catch(() => {})

  const auditRequest = async <T>(
    request: () => Promise<T>,
    endpoint: string,
    entry: Omit<NetworkAuditEntry, 'id' | 'timestamp' | 'originalPsdUploaded' | 'endpointHost' | 'status'>
  ): Promise<T> => {
    let endpointHost = ''
    let status: NetworkAuditEntry['status'] = 'error'
    try { endpointHost = new URL(endpoint).host } catch { /* skip invalid destinations */ }
    try {
      const result = await request()
      status = 'ok'
      return result
    } finally {
      if (endpointHost) await audit.recordNetwork({ ...entry, endpointHost, status }).catch(() => {})
    }
  }

  const estimateTextBytes = (value: string) => new TextEncoder().encode(value).byteLength

  const estimateAttachmentBytes = async (attachments: AttachmentItem[]): Promise<number> => {
    const sizes = await Promise.all(attachments.map(async (attachment) => {
      const path = attachment.selection?.submissionMode === 'inpaint_mask'
        ? attachment.path
        : attachment.selection?.extractedPath || attachment.path
      if (!path) return 0
      return invokeNative<number>('fs.fileSize', { path }).catch(() => 0)
    }))
    return sizes.reduce((sum, size) => sum + size, 0)
  }

  const runTextStreamNativeWithRetry: typeof runNativeTextRequest = async (request) => {
    const config = resolveEffectiveTextConfig(request.settings, request.providerId)
    const provider = request.settings.providers.find((item) =>
      item.id === (request.providerId || request.settings.defaultTextProviderId))
    const attachments = request.history.flatMap((item) => item.attachments || [])
    const images = attachments.filter((attachment) => !isLocalOnlyAttachment(attachment))
    return auditRequest(() => runNativeTextRequest(request), config.apiKey ? config.baseUrl : '', {
      kind: 'text',
      providerName: provider?.name || 'Default',
      model: request.model,
      attachmentKinds: [...new Set(images.map((attachment) => attachment.kind))],
      estimatedBytes: request.history.reduce((bytes, item) => bytes + estimateTextBytes(item.content || ''), 0) +
        await estimateAttachmentBytes(images)
    })
  }

  const runImageGenerationNativeWithRetry: typeof runNativeImageRequest = async (request) => {
    const config = resolveEffectiveImageConfig(request.settings, request.providerId)
    const provider = request.settings.providers.find((item) =>
      item.id === (request.providerId || request.settings.defaultImageProviderId))
    const attachments = (request.params.attachments || []).filter((attachment) => !isLocalOnlyAttachment(attachment))
    return auditRequest(() => runNativeImageRequest(request), config.apiKey ? config.baseUrl : '', {
      kind: 'image',
      providerName: provider?.name || 'Default',
      model: request.params.model,
      attachmentKinds: attachments.map((attachment) => attachment.kind),
      estimatedBytes: estimateTextBytes(request.params.prompt) + await estimateAttachmentBytes(attachments)
    })
  }

  const exportJson = async (stem: string, content: string) => {
    const fileName = `${stem}_${crypto.randomUUID()}.json`
    const tmpPath = joinPath((await getEnv()).cacheDir, fileName)
    await invokeNative('fs.writeText', { path: tmpPath, content })
    try {
      return await invokeNative<{ canceled: boolean; outputPath?: string }>('dialog.saveFile', {
        sourcePath: tmpPath,
        suggestedName: `${stem}_${new Date().toISOString().slice(0, 10)}.json`,
        mimeType: 'application/json'
      })
    } finally {
      await invokeNative('fs.delete', { path: tmpPath }).catch(() => {})
    }
  }

  const loadHistory = async (): Promise<GenerationRecord[]> => {
    if (historyCache) return structuredClone(historyCache)
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'generation-history.json')
    })
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          historyCache = parsed
          return structuredClone(parsed)
        }
      } catch {
        // ignore
      }
    }
    historyCache = []
    return []
  }

  const saveHistory = async (list: GenerationRecord[]): Promise<void> => {
    historyCache = list.slice(0, 1000)
    const env = await getEnv()
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'generation-history.json'),
      content: JSON.stringify(historyCache, null, 2)
    })
  }

  const activeAbortControllers = new Map<string, AbortController>()
  const subAgentControllers = new Map<string, AbortController>()
  const textListeners = new Set<(ev: TextStreamEvent) => void>()
  const imageListeners = new Set<(ev: ImageGenEvent) => void>()
  const openedJsonListeners = new Set<(paths: string[]) => void>()
  let pendingOpenedJson: string[] = []
  const receiveOpenedJson = async () => {
    const paths = await invokeNative<string[]>('intent.takeOpenedJson').catch(() => [])
    pendingOpenedJson.push(...paths)
    if (pendingOpenedJson.length > 0 && openedJsonListeners.size > 0) {
      const batch = pendingOpenedJson
      pendingOpenedJson = []
      for (const listener of openedJsonListeners) listener(batch)
    }
  }
  onNativeEvent('native:openedJsonReady', () => void receiveOpenedJson())

  let runningTaskCount = 0
  const syncForegroundService = (title?: string, detail?: string) => {
    void invokeNative('service.setRunningTasks', {
      count: runningTaskCount,
      title: title || 'Aritsia',
      detail: detail || ''
    }).catch(() => {})
  }

  const emitText = (ev: TextStreamEvent) => {
    for (const cb of Array.from(textListeners)) {
      try {
        cb(ev)
      } catch (e) {
        console.error('[AndroidBridge] text listener error:', e)
      }
    }
  }

  const emitImage = (ev: ImageGenEvent) => {
    for (const cb of Array.from(imageListeners)) {
      try {
        cb(ev)
      } catch (e) {
        console.error('[AndroidBridge] image listener error:', e)
      }
    }
  }

  const notifyAndroid = (
    title: string,
    body: string,
    onlyWhenBackground: boolean,
    sessionId?: string,
    agentId?: string | null
  ) => {
    if (settingsCache?.enableSystemNotifications === false) return
    void invokeNative('notify.show', {
      title,
      body,
      onlyWhenBackground,
      sessionId: sessionId || '',
      agentId: agentId || ''
    }).catch(() => {})
  }

  // --- Persistence Helpers ---
  const readSettings = async (): Promise<AppSettings> => {
    const env = await getEnv()
    const cfgPath = joinPath(env.storageRoot, 'config.json')
    const defaults = createDefaultSettings(env.storageRoot)
    const raw = await invokeNative<string | null>('fs.readText', { path: cfgPath })
    if (!raw) {
      await invokeNative('fs.writeText', {
        path: cfgPath,
        content: JSON.stringify(defaults, null, 2)
      })
      return defaults
    }
    try {
      const parsed = JSON.parse(raw) as Partial<AppSettings>
      const merged: AppSettings = {
        ...defaults,
        ...parsed,
        textApi: { ...defaults.textApi, ...(parsed.textApi || {}) },
        imageApi: { ...defaults.imageApi, ...(parsed.imageApi || {}) },
        stabilizer: { ...defaults.stabilizer, ...(parsed.stabilizer || {}) },
        modelProfiles: { ...(parsed.modelProfiles || {}) },
        providers: Array.isArray(parsed.providers) ? parsed.providers : [],
        mcpServers: [],
        enableAdobeTools: false,
        storageRoot: env.storageRoot
      }
      const hydrated = await secretStore.hydrate(merged)
      if (merged.resetControlModeOnRestart !== false && merged.controlMode === 'unrestricted') {
        hydrated.settings.controlMode = 'read_only'
      }
      const normalized = normalizeProvidersOnSettings(hydrated.settings)
      if (hydrated.needsMigration) {
        try {
          const protectedSettings = await secretStore.protect(normalized, false)
          await invokeNative('fs.writeText', {
            path: cfgPath,
            content: JSON.stringify(protectedSettings.settings, null, 2)
          })
          await protectedSettings.committed()
        } catch {
          // Preserve the previous configuration if migrating legacy keys fails.
        }
      }
      return normalized
    } catch {
      return defaults
    }
  }

  const loadSettings = async (): Promise<AppSettings> => {
    if (!settingsCache) {
      initialSettings ??= readSettings().then((settings) => {
        settingsCache = settings
        return settings
      }).finally(() => { initialSettings = null })
      await initialSettings
    }
    return structuredClone(settingsCache!)
  }

  const writeSettings = async (
    patch: Partial<AppSettings>,
    options?: { verifySecrets?: boolean; clearProviderId?: string }
  ): Promise<AppSettings> => {
    const cur = await loadSettings()
    const env = await getEnv()
    const next: AppSettings = {
      ...cur,
      ...patch,
      textApi: { ...cur.textApi, ...(patch.textApi || {}) },
      imageApi: { ...cur.imageApi, ...(patch.imageApi || {}) },
      stabilizer: { ...cur.stabilizer, ...(patch.stabilizer || {}) },
      modelProfiles: patch.modelProfiles !== undefined ? patch.modelProfiles : cur.modelProfiles,
      providers: patch.providers !== undefined ? patch.providers : cur.providers,
      mcpServers: [],
      enableAdobeTools: false,
      storageRoot: env.storageRoot
    }
    if (patch.providers === undefined && (patch.textApi || patch.imageApi)) {
      if (next.providers.length === 0) {
        normalizeProvidersOnSettings(next)
      } else {
        const defText = next.providers.find((p) => p.id === next.defaultTextProviderId)
        if (defText && patch.textApi) {
          defText.apiKey = next.textApi.apiKey
          defText.textApiType = next.textApi.apiType
          defText.useCustomBaseUrl = next.textApi.useCustomBaseUrl
          defText.customBaseUrl = next.textApi.customBaseUrl
        }
        const defImg = next.providers.find((p) => p.id === next.defaultImageProviderId)
        if (defImg && patch.imageApi) {
          defImg.apiKey = next.useSameApiKey ? next.textApi.apiKey : next.imageApi.apiKey
          defImg.imageApiType = next.imageApi.apiType
          defImg.useCustomBaseUrl = next.useSameApiKey
            ? next.textApi.useCustomBaseUrl
            : next.imageApi.useCustomBaseUrl
          defImg.customBaseUrl = next.useSameApiKey
            ? next.textApi.customBaseUrl
            : next.imageApi.customBaseUrl
        }
      }
    }
    const normalized = normalizeProvidersOnSettings(next)
    const clearedSlots = new Set<string>()
    if (options?.clearProviderId) {
      clearedSlots.add(`provider:${options.clearProviderId}`)
      if (normalized.defaultTextProviderId === options.clearProviderId) clearedSlots.add('text')
      if (normalized.defaultImageProviderId === options.clearProviderId) clearedSlots.add('image')
    }
    const protectedSettings = await secretStore.protect(normalized, Boolean(options?.verifySecrets), clearedSlots)
      .catch(async (error) => {
        await logAudit({ category: 'secret_access', action: 'protect_api_key', outcome: 'error', summary: 'API key protection failed' })
        throw error
      })
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'config.json'),
      content: JSON.stringify(protectedSettings.settings, null, 2)
    })
    settingsCache = normalized
    await protectedSettings.committed()
    if (options?.verifySecrets) {
      await logAudit({ category: 'secret_access', action: 'protect_api_key', outcome: 'confirmed', summary: 'Saved API key settings' })
    }
    if (cur.controlMode !== normalized.controlMode) {
      await logAudit({ category: 'mode_change', action: 'change_control_mode', outcome: 'confirmed', summary: `${cur.controlMode} → ${normalized.controlMode}` })
    }
    return structuredClone(settingsCache)
  }

  const saveSettings = (
    patch: Partial<AppSettings>,
    options?: { verifySecrets?: boolean; clearProviderId?: string }
  ): Promise<AppSettings> => {
    const write = lastSettingsWrite.then(() => writeSettings(patch, options))
    lastSettingsWrite = write.catch(() => {})
    return write
  }

  const ensureWorkspaceDirectories = async (folders: string[]): Promise<void> => {
    await Promise.all([...new Set(folders)].map((path) => invokeNative('workspace.ensureDirectory', { path })))
  }

  const readWorkspaces = async (): Promise<Workspace[]> => {
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'workspaces.json')
    })
    if (raw) {
      try {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) return arr
      } catch {
        // ignore
      }
    }
    // Create a clean default local Art Studio workspace on first launch on Android
    const defaultDir = joinPath(env.storageRoot, 'workspaces', 'default')
    await ensureWorkspaceDirectories([defaultDir])
    const now = Date.now()
    const initial: Workspace = {
      id: `ws_default_${now}`,
      name: 'Android Art Studio',
      folders: [defaultDir],
      primaryFolder: defaultDir,
      createdAt: now,
      updatedAt: now
    }
    const workspaces = [initial]
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'workspaces.json'),
      content: JSON.stringify(workspaces, null, 2)
    })
    return workspaces
  }

  const loadWorkspaces = async (): Promise<Workspace[]> => {
    if (workspacesCache) return structuredClone(workspacesCache)
    initialWorkspaces ??= readWorkspaces()
      .then((workspaces) => {
        workspacesCache = workspaces
        return workspaces
      })
      .finally(() => { initialWorkspaces = null })
    return structuredClone(await initialWorkspaces)
  }

  const persistWorkspaces = async () => {
    const env = await getEnv()
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'workspaces.json'),
      content: JSON.stringify(workspacesCache || [], null, 2)
    })
  }

  const loadSessions = async (): Promise<Map<string, Session>> => {
    if (sessionsCache) return sessionsCache
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'sessions-index.json')
    })
    const map = new Map<string, Session>()
    if (raw) {
      try {
        const ids = JSON.parse(raw) as string[]
        if (Array.isArray(ids)) {
          for (const id of ids) {
            const sRaw = await invokeNative<string | null>('fs.readText', {
              path: joinPath(env.storageRoot, 'sessions', `${id}.json`)
            })
            if (sRaw) {
              try {
                const sess = JSON.parse(sRaw) as Session
                if (sess?.id) map.set(sess.id, sess)
              } catch {
                // skip corrupted
              }
            }
          }
        }
      } catch {
        // ignore
      }
    }
    sessionsCache = map
    return map
  }

  const persistSession = async (session: Session): Promise<Session> => {
    const map = await loadSessions()
    const env = await getEnv()
    const next: Session = { ...session, updatedAt: Date.now() }
    map.set(next.id, next)
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'sessions', `${next.id}.json`),
      content: JSON.stringify(next)
    })
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'sessions-index.json'),
      content: JSON.stringify(Array.from(map.keys()))
    })
    return structuredClone(next)
  }

  const loadUsage = async (): Promise<UsageRecord[]> => {
    if (usageCache) return usageCache
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'usage.jsonl')
    })
    const list: UsageRecord[] = []
    if (raw) {
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          list.push(JSON.parse(trimmed) as UsageRecord)
        } catch {
          // ignore
        }
      }
    }
    usageCache = list
    return list
  }

  const recordUsage = async (
    entry: Omit<UsageRecord, 'id' | 'timestamp'> & { timestamp?: number }
  ) => {
    const list = await loadUsage()
    const env = await getEnv()
    const full: UsageRecord = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: entry.timestamp ?? Date.now(),
      ...entry
    }
    list.push(full)
    await invokeNative('fs.appendText', {
      path: joinPath(env.storageRoot, 'usage.jsonl'),
      content: JSON.stringify(full) + '\n'
    })
  }

  // --- Python Chaquopy Wrapper ---
  const callPython = async <T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> => {
    const resp = await invokeNative<{ ok: boolean; result?: T; error?: string }>('python.call', {
      method,
      params
    })
    if (!resp.ok) {
      throw new Error(resp.error || `Python method '${method}' failed`)
    }
    return resp.result as T
  }

  // --- Trace & SubAgent Helpers ---
  const appendTraceEvent = async (rootSessionId: string, ev: TraceEvent) => {
    const map = await loadSessions()
    const sess = map.get(rootSessionId)
    if (sess) {
      const updated: Session = {
        ...sess,
        traceEvents: [...(sess.traceEvents || []), ev]
      }
      await persistSession(updated)
    }
    emitText({
      requestId: `trace_${Date.now()}`,
      sessionId: rootSessionId,
      itemId: '',
      type: 'trace_event',
      traceEvent: ev
    })
  }

  const stopSubAgentInternal = async (
    rootSessionId: string,
    targetAgentId: string,
    stoppedBy: string,
    reason?: string
  ): Promise<{ ok: boolean; error?: string; subAgent?: SubAgentSession }> => {
    const map = await loadSessions()
    const root = map.get(rootSessionId)
    if (!root) return { ok: false, error: 'Root session not found' }
    const subs = root.subAgents || []
    const target = subs.find((s) => s.id === targetAgentId)
    if (!target) return { ok: false, error: `SubAgent not found: ${targetAgentId}` }

    // Recursively stop running direct children first
    for (const child of subs.filter((s) => s.parentId === targetAgentId)) {
      if (subAgentControllers.has(child.id) || child.status === 'running') {
        await stopSubAgentInternal(rootSessionId, child.id, targetAgentId, 'Parent SubAgent stopped')
      }
    }

    const ctrl = subAgentControllers.get(targetAgentId)
    if (ctrl) {
      ctrl.abort()
      subAgentControllers.delete(targetAgentId)
    }

    const now = Date.now()
    const freshRoot = (await loadSessions()).get(rootSessionId) || root
    const freshSubs = (freshRoot.subAgents || []).map((s) =>
      s.id === targetAgentId
        ? {
            ...s,
            status: 'stopped' as const,
            updatedAt: now,
            items: s.items.map((it) => ({ ...it, isStreaming: false, isReasoningActive: false }))
          }
        : s
    )
    const stoppedSub = freshSubs.find((s) => s.id === targetAgentId)!

    const noticeText = reason
      ? `[SubAgent Stopped] "${target.title}" (${target.id}) was stopped by ${stoppedBy}. Reason: ${reason}`
      : `[SubAgent Stopped] "${target.title}" (${target.id}) was manually stopped.`
    const notifyItem: TimelineItem = {
      id: `msg_sys_stop_${now}_${Math.random().toString(36).slice(2, 5)}`,
      role: 'system',
      mode: 'text',
      createdAt: now,
      content: noticeText
    }

    let nextRootItems = freshRoot.items
    let nextSubs = freshSubs
    if (target.parentId === rootSessionId) {
      nextRootItems = [...freshRoot.items, notifyItem]
    } else {
      nextSubs = freshSubs.map((s) =>
        s.id === target.parentId ? { ...s, items: [...s.items, notifyItem], updatedAt: now } : s
      )
    }

    await persistSession({ ...freshRoot, items: nextRootItems, subAgents: nextSubs })

    emitText({
      requestId: `sub_stop_${now}`,
      sessionId: rootSessionId,
      agentId: targetAgentId,
      itemId: '',
      type: 'subagent_updated',
      subAgent: stoppedSub
    })

    if (target.parentId !== rootSessionId) {
      const parentSub = nextSubs.find((s) => s.id === target.parentId)
      if (parentSub) {
        emitText({
          requestId: `sub_pnotify_${now}`,
          sessionId: rootSessionId,
          agentId: parentSub.id,
          itemId: '',
          type: 'subagent_updated',
          subAgent: parentSub
        })
      }
    }

    await appendTraceEvent(rootSessionId, {
      id: `tr_stop_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'point',
      agentId: targetAgentId,
      pointType: 'agent_stop',
      timestamp: now,
      label: `Stopped: ${target.title}`,
      detail: reason || 'Manually stopped'
    })
    await appendTraceEvent(rootSessionId, {
      id: `tr_stop_edge_${now}_${Math.random().toString(36).slice(2, 5)}`,
      kind: 'edge',
      fromAgentId: targetAgentId,
      toAgentId: target.parentId,
      edgeType: 'stop_notify',
      timestamp: now,
      label: 'Stop notified → parent',
      detail: noticeText
    })

    return { ok: true, subAgent: stoppedSub }
  }

  // --- Safe Agent Tool Execution on Android ---
  const executeAndroidAgentTool = async (
    callId: string,
    toolName: string,
    rawArgs: string,
    ctx: {
      requestId: string
      workspaceId: string
      sessionId: string
      agentId: string
      itemId: string
      controlMode: ControlMode
      textProviderId?: string
      textModel: string
      imageProviderId?: string
      imageModel: string
      imageDefaults: {
        size: string
        quality: 'auto' | 'low' | 'medium' | 'high'
        background: 'auto' | 'transparent' | 'opaque'
        n: number
      }
      settings: AppSettings
      history: TimelineItem[]
      officeAttachmentHistory?: TimelineItem[]
      generatedImages: Map<string, GeneratedImageItem>
      primaryPsdPath?: string
      currentGoal: import('@shared/types').IterationGoal | null
      generatedDir: string
      signal: AbortSignal
      generatedCountThisTurn: number
      protectedToolCallsThisTurn?: number
      officeContentRead?: boolean
    }
  ): Promise<{ ok: boolean; summary: string; payload: Record<string, unknown> }> => {
    const allowed = getAllowedToolNames(ctx.controlMode, {
      enableAdobeTools: false,
      enableOfficeTools: ctx.settings.enableOfficeTools === true,
      allowSubAgents: true
    })
    if (!allowed.includes(toolName)) {
      await logAudit({ category: 'tool_call', action: toolName, outcome: 'blocked', summary: `Blocked in ${ctx.controlMode}` })
      return {
        ok: false,
        summary: `Blocked: ${toolName}`,
        payload: { ok: false, error: `Tool "${toolName}" is not permitted in mode "${ctx.controlMode}".` }
      }
    }

    const args = parseToolArguments(rawArgs)
    if (!args) {
      return {
        ok: false,
        summary: 'Invalid tool arguments JSON',
        payload: { ok: false, error: 'Invalid JSON arguments' }
      }
    }

    const argsSummary = Object.entries(args)
      .slice(0, 3)
      .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
      .join(', ')
    const rawCommand = `${toolName}(${JSON.stringify(args, null, 2)})`
    const startedAt = Date.now()

    emitText({
      requestId: ctx.requestId,
      sessionId: ctx.sessionId,
      agentId: ctx.agentId,
      itemId: ctx.itemId,
      type: 'tool_start',
      toolCall: {
        id: callId,
        name: toolName,
        argsSummary,
        rawCommand,
        status: 'running',
        startedAt
      }
    })

    const env = await getEnv()
    const wss = await loadWorkspaces()
    const ws = wss.find((w) => w.id === ctx.workspaceId)
    const imageContext: GeneratedImageContext = {
      workspaceRoot: ws?.primaryFolder,
      history: ctx.officeAttachmentHistory || ctx.history,
      generatedImages: ctx.generatedImages,
      callPython
    }
    const allowedRoots = [
      ...(ws?.folders || []),
      ctx.generatedDir,
      env.storageRoot,
      env.cacheDir,
      env.psdLayerCacheDir
    ]

    try {
      let ok = true
      let summary = 'done'
      let payload: Record<string, unknown> = { ok: true }
      let previewImages: string[] | undefined

      const officeTool = isOfficeAgentTool(toolName)
      const savesGeneratedImage = toolName === 'copy_generated_image_to_workspace'
      if (officeTool || savesGeneratedImage || (toolName === 'generate_image' && args.workspace_image_files !== undefined)) {
        const decision = evaluateToolAuthorization({
          toolName,
          controlMode: ctx.controlMode,
          allowedBuiltInTools: allowed,
          isMcpTool: false,
          taintedByUntrustedData: ctx.officeContentRead || imageContext.history.some(
            (item) => item.attachments?.some((attachment) => attachment.kind === 'office')
          ),
          dryRunHighRiskTools: ctx.settings.dryRunHighRiskTools,
          twoPhaseWorkspaceWrites: ctx.settings.twoPhaseWorkspaceWrites,
          budgetLimits: ws?.budgetLimits || ctx.settings.budgetLimits,
          toolCallsThisTurn: ctx.protectedToolCallsThisTurn || 0,
          generatedImagesThisTurn: ctx.generatedCountThisTurn
        })
        if (!decision.allowed) throw new Error(decision.reason || 'Tool operation is not permitted.')
        ctx.protectedToolCallsThisTurn = (ctx.protectedToolCallsThisTurn || 0) + 1
        if (decision.requiresConfirmation) {
          const zh = ctx.settings.locale === 'zh_CN'
          const approve = zh ? '允许本次执行' : 'Approve once'
          const operation = officeTool
            ? zh ? '确认办公文档操作' : 'Confirm Office document operation'
            : zh ? '确认图像操作' : 'Confirm image operation'
          const ask: AskQuestionState = {
            kind: 'confirmation',
            askId: `ask_tool_${ctx.sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            question: `${operation}\n${rawCommand}`,
            options: [approve, zh ? '拒绝执行' : 'Deny'],
            status: 'pending',
            createdAt: Date.now()
          }
          const askEvent = {
            requestId: ctx.requestId,
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
            itemId: ctx.itemId
          }
          emitText({ ...askEvent, type: 'ask_prompt', ask })
          notifyAndroid(
            zh ? 'Aritsia 需要安全操作确认' : 'Aritsia Security Confirmation',
            toolName, false, ctx.sessionId, ctx.agentId
          )
          const reply = await waitForUserAsk(ask, ctx.signal)
          emitText({
            ...askEvent,
            type: 'ask_resolved',
            ask: {
              ...ask,
              status: reply.skipped ? 'skipped' : 'answered',
              answer: reply.skipped ? undefined : reply.answer,
              answeredAt: Date.now()
            }
          })
          if (reply.skipped || reply.answer !== approve) throw new Error('Tool operation was declined.')
        }
      }

      if (toolName === 'list_workspace_files') {
        const allFiles: WorkspaceFileEntry[] = []
        const requestedDir = typeof args.directory === 'string' ? args.directory.trim() : ''
        if (requestedDir) {
          const candidateDir = requestedDir.startsWith('/')
            ? requestedDir
            : joinPath(ws?.primaryFolder || env.storageRoot, requestedDir)
          if (!isPosixToolPathAllowed(candidateDir, allowedRoots, ctx.controlMode)) {
            throw new Error('Access denied: directory is outside active workspace sandbox.')
          }
          const list = await invokeNative<WorkspaceFileEntry[]>('fs.listArtFiles', {
            rootDir: candidateDir,
            maxFiles: 200
          })
          allFiles.push(...(list || []))
        } else {
          for (const folder of ws?.folders || []) {
            const list = await invokeNative<WorkspaceFileEntry[]>('fs.listArtFiles', {
              rootDir: folder,
              maxFiles: 200
            })
            allFiles.push(...(list || []))
          }
        }
        const q = String(args.query || '').trim().toLowerCase()
        const matched = (q
          ? allFiles.filter(
              (f) => f.name.toLowerCase().includes(q) || f.relativePath.toLowerCase().includes(q)
            )
          : allFiles
        ).slice(0, 60)
        summary = `${matched.length} files`
        payload = {
          ok: true,
          totalMatched: matched.length,
          files: matched.map((file) => {
            if (!isOfficeDocFile(file.name)) return file
            const { path, rootFolder: _rootFolder, ...info } = file
            const primary = ws?.primaryFolder?.replace(/\/$/, '')
            return primary && path.startsWith(`${primary}/`)
              ? { ...info, workspace_file: path.slice(primary.length + 1) }
              : info
          })
        }
      } else if (toolName === 'inspect_art_file') {
        const requested = String(args.file_path || '').trim()
        if (!requested) throw new Error('file_path is required')
        const candidate = requested.startsWith('/')
          ? requested
          : joinPath(ws?.primaryFolder || env.storageRoot, requested)
        if (!isPosixToolPathAllowed(candidate, allowedRoots, ctx.controlMode)) {
          throw new Error('Access denied: file is outside active workspace sandbox.')
        }
        const ext = extname(candidate).toLowerCase()
        if (ext === '.psd') {
          const psd = await callPython<PsdInspectResult>('inspect_psd', {
            psd_path: candidate,
            thumb_dir: env.cacheDir
          })
          summary = `PSD ${psd.width}×${psd.height} (${psd.layerCount} layers)`
          payload = { ok: true, format: 'PSD', ...psd }
        } else if (isOfficeDocFile(candidate)) {
          throw new Error('Use inspect_office_doc for Office and PDF documents when Office tools are enabled.')
        } else {
          const img = await callPython<ImageInspectResult>('inspect_image', { file_path: candidate })
          summary = `${img.format} ${img.width}×${img.height}`
          payload = { ok: true, ...img }
        }
      } else if (toolName === 'list_generated_images' || savesGeneratedImage) {
        if (savesGeneratedImage && imageContext.workspaceRoot) await ensureWorkspaceDirectories([imageContext.workspaceRoot])
        const result = await executeGeneratedImageTool(toolName, args, imageContext)
        summary = result.summary
        payload = result.payload
      } else if (officeTool) {
        const workspaceRoot = ws?.primaryFolder
        const writesOfficeDocument = isOfficeWriteTool(toolName)
        // v1.0.11 stored some Android workspace paths before creating the directories.
        const needsWorkspaceDirectory = writesOfficeDocument ||
          args.workspace_file !== undefined || args.working_copy_id !== undefined
        if (workspaceRoot && needsWorkspaceDirectory) {
          await ensureWorkspaceDirectories([workspaceRoot])
        }
        if (isOfficeContentReadTool(toolName)) ctx.officeContentRead = true
        const rendered = await executeOfficeAgentTool(toolName, args, {
          ...imageContext,
          outputDir: joinPath(env.cacheDir, 'office_renders', `${Date.now()}_${Math.random().toString(36).slice(2)}`),
          saveToDeviceDefault: ctx.controlMode !== 'auto_generate',
          saveToDevice: async (sourcePath, suggestedName) => {
            const result = await invokeNative<{ canceled: boolean }>('dialog.saveFile', {
              sourcePath, suggestedName, mimeType: guessOfficeMimeType(sourcePath)
            })
            return !result.canceled
          },
          renderPdf: renderPdfOfficeScreenshotsAndroid
        })
        summary = rendered.summary
        payload = rendered.payload
        previewImages = rendered.previewImages
      } else if (toolName === 'prepare_image_prompt') {
        const prompt = String(args.prompt || '').trim()
        if (!prompt) throw new Error('prompt cannot be empty')
        emitText({
          requestId: ctx.requestId,
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          itemId: ctx.itemId,
          type: 'fill_image_prompt',
          filledPrompt: {
            prompt,
            size: typeof args.size === 'string' ? args.size : undefined,
            quality: args.quality as 'auto' | 'low' | 'medium' | 'high' | undefined,
            background: args.background as 'auto' | 'transparent' | 'opaque' | undefined,
            n: typeof args.n === 'number' ? Math.max(1, Math.min(10, Math.round(args.n))) : undefined
          }
        })
        summary = 'Prompt filled'
        payload = { ok: true, filled: true }
      } else if (toolName === 'set_iteration_goal') {
        const title = String(args.title || '').trim() || 'Iterative Art Goal'
        const criteria = Array.isArray(args.criteria)
          ? args.criteria.map((c) => String(c).trim()).filter(Boolean)
          : []
        const nextGoal = {
          title,
          criteria,
          status: 'active' as const,
          currentRound: ctx.currentGoal?.currentRound || 0,
          updatedAt: Date.now()
        }
        ctx.currentGoal = nextGoal
        emitText({
          requestId: ctx.requestId,
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          itemId: ctx.itemId,
          type: 'goal_updated',
          goal: nextGoal
        })
        summary = title
        payload = { ok: true, goal: nextGoal }
      } else if (toolName === 'generate_image') {
        const prompt = String(args.prompt || '').trim()
        if (!prompt) throw new Error('prompt cannot be empty')
        if (ctx.controlMode === 'accelerate' && ctx.generatedCountThisTurn >= 1) {
          summary = 'Awaiting user review'
          payload = {
            ok: false,
            error: 'Already generated one round this turn. Present the result to the user for review.'
          }
          ok = false
        } else {
          // Collect latest sendable (non-PSD) attachments
          const explicitReferences = await resolveImageEditReferences(args, imageContext)
          let refAtts: AttachmentItem[] = []
          const useSource = args.use_source_images ?? args.use_latest_attachments ?? !explicitReferences.length
          if (useSource) {
            for (let i = ctx.history.length - 1; i >= 0; i--) {
              const it = ctx.history[i]
              if (it.role === 'user' && it.attachments && it.attachments.length > 0) {
                const sendable = it.attachments.filter((a) => !isLocalOnlyAttachment(a))
                if (sendable.length > 0) {
                  refAtts = sendable
                  break
                }
              }
            }
          }
          const imgParams = {
            model: ctx.imageModel || ctx.settings.defaultImageModel,
            prompt,
            size: typeof args.size === 'string' && args.size ? args.size : ctx.imageDefaults.size,
            quality:
              (args.quality as 'auto' | 'low' | 'medium' | 'high' | undefined) ||
              ctx.imageDefaults.quality,
            background:
              (args.background as 'auto' | 'transparent' | 'opaque' | undefined) ||
              ctx.imageDefaults.background,
            n:
              typeof args.n === 'number'
                ? Math.max(1, Math.min(10, Math.round(args.n)))
                : ctx.imageDefaults.n,
            attachments: [...refAtts, ...explicitReferences]
          }
          const images = await runImageGenerationNativeWithRetry({
            requestId: `${ctx.requestId}_img_${Date.now()}`,
            sessionId: ctx.sessionId,
            itemId: `msg_img_${Date.now()}`,
            settings: ctx.settings,
            providerId: ctx.imageProviderId,
            params: imgParams,
            generatedDir: ctx.generatedDir,
            signal: ctx.signal,
            emit: (imgEv) => {
              if (imgEv.type === 'partial_image' && imgEv.imagePath) {
                emitText({
                  requestId: ctx.requestId,
                  sessionId: ctx.sessionId,
                  agentId: ctx.agentId,
                  itemId: ctx.itemId,
                  type: 'partial_image',
                  imagePath: imgEv.imagePath,
                  partialIndex: imgEv.partialIndex
                })
              } else {
                emitImage(imgEv)
              }
            }
          })
          for (const img of images) {
            try {
              const meta = await callPython<ImageInspectResult>('inspect_image', {
                file_path: img.path
              })
              img.width = meta.width
              img.height = meta.height
            } catch {
              // optional
            }
            ctx.generatedImages.set(img.id, img)
          }
          ctx.generatedCountThisTurn += 1
          const nextRound = ctx.currentGoal ? ctx.currentGoal.currentRound + 1 : undefined
          if (ctx.currentGoal && nextRound) {
            ctx.currentGoal = {
              ...ctx.currentGoal,
              currentRound: nextRound,
              status: 'awaiting_review',
              updatedAt: Date.now()
            }
            emitText({
              requestId: ctx.requestId,
              sessionId: ctx.sessionId,
              agentId: ctx.agentId,
              itemId: ctx.itemId,
              type: 'goal_updated',
              goal: ctx.currentGoal
            })
          }
          emitText({
            requestId: ctx.requestId,
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
            itemId: ctx.itemId,
            type: 'agent_image_generated',
            generatedResult: {
              itemId: `msg_img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              model: imgParams.model,
              images,
              params: imgParams,
              iterationRound: nextRound
            }
          })
          await recordUsage({
            kind: 'image',
            workspaceId: ctx.workspaceId,
            sessionId: ctx.sessionId,
            model: imgParams.model,
            success: true,
            imageCount: images.length
          })
          previewImages = images.map((im) => im.path)
          summary = `Generated ${images.length} image(s)`
          payload = { ok: true, count: images.length, images: images.map(describeGeneratedImage) }
        }
      } else if (toolName === 'ask_user') {
        const question = String(args.question || '').trim()
        if (!question) throw new Error('question is required')
        const options = Array.isArray(args.options)
          ? args.options.map((o) => String(o).trim()).filter(Boolean)
          : []
        const askId = `ask_${ctx.sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
        const askObj: AskQuestionState = {
          askId,
          question,
          options,
          status: 'pending',
          createdAt: Date.now()
        }
        emitText({
          requestId: ctx.requestId,
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          itemId: ctx.itemId,
          type: 'ask_prompt',
          ask: askObj
        })
        await appendTraceEvent(ctx.sessionId, {
          id: `tr_ask_${Date.now()}`,
          kind: 'point',
          agentId: ctx.agentId,
          pointType: 'ask_prompt',
          timestamp: Date.now(),
          label: 'Ask User',
          detail: question
        })
        notifyAndroid(
          ctx.settings.locale === 'zh_CN' ? 'Aritsia 需要你的回答' : 'Aritsia has a question',
          question.slice(0, 120),
          false,
          ctx.sessionId,
          ctx.agentId === ctx.sessionId ? null : ctx.agentId
        )
        const reply = await waitForUserAsk(askObj, ctx.signal)
        const resolvedAsk: AskQuestionState = {
          ...askObj,
          status: reply.skipped ? 'skipped' : 'answered',
          answer: reply.skipped ? undefined : reply.answer,
          answeredAt: Date.now()
        }
        emitText({
          requestId: ctx.requestId,
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          itemId: ctx.itemId,
          type: 'ask_resolved',
          ask: resolvedAsk
        })
        await appendTraceEvent(ctx.sessionId, {
          id: `tr_askr_${Date.now()}`,
          kind: 'point',
          agentId: ctx.agentId,
          pointType: 'ask_reply',
          timestamp: Date.now(),
          label: reply.skipped ? 'Ask Skipped' : 'Ask Answered',
          detail: reply.skipped ? 'User skipped' : reply.answer
        })
        summary = reply.skipped ? 'Skipped by user' : `Answered: ${reply.answer.slice(0, 60)}`
        payload = { ok: true, skipped: reply.skipped, answer: reply.answer }
      } else if (toolName === 'spawn_subagent') {
        const title = String(args.title || 'SubAgent').trim()
        const role = String(args.role || 'Specialist').trim()
        const mode: SubAgentMode = args.mode === 'continuable' ? 'continuable' : 'instant'
        const taskPrompt = String(args.task || '').trim()
        if (!taskPrompt) throw new Error('task is required')

        const map = await loadSessions()
        const root = map.get(ctx.sessionId)
        if (!root) throw new Error('Root session not found')
        const depth = getAgentDepth(ctx.agentId, ctx.sessionId, root.subAgents || [])
        if (depth >= 4) throw new Error('Maximum SubAgent nesting depth (4) reached.')

        const now = Date.now()
        const subId = `sub_${now}_${Math.random().toString(36).slice(2, 6)}`
        const userItem: TimelineItem = {
          id: `msg_su_${now}`,
          role: 'user',
          mode: 'text',
          createdAt: now,
          content: taskPrompt
        }
        const assistantItemId = `msg_sa_${now + 1}`
        const assistantPlaceholder: TimelineItem = {
          id: assistantItemId,
          role: 'assistant',
          mode: 'text',
          createdAt: now + 1,
          model: ctx.textModel,
          content: '',
          reasoning: '',
          blocks: [],
          isStreaming: true
        }
        const sub: SubAgentSession = {
          id: subId,
          rootSessionId: ctx.sessionId,
          parentId: ctx.agentId,
          workspaceId: ctx.workspaceId,
          title,
          role,
          mode,
          status: 'running',
          activationCount: 1,
          selectedTextProviderId: ctx.textProviderId,
          selectedTextModel: ctx.textModel,
          selectedImageProviderId: ctx.imageProviderId,
          selectedImageModel: ctx.imageModel,
          contextUsedTokens: 0,
          createdAt: now,
          updatedAt: now,
          items: [userItem, assistantPlaceholder]
        }

        await persistSession({ ...root, subAgents: [...(root.subAgents || []), sub] })
        emitText({
          requestId: `sub_create_${now}`,
          sessionId: ctx.sessionId,
          agentId: subId,
          itemId: '',
          type: 'subagent_updated',
          subAgent: sub
        })
        await appendTraceEvent(ctx.sessionId, {
          id: `tr_edge_${now}`,
          kind: 'edge',
          fromAgentId: ctx.agentId,
          toAgentId: subId,
          edgeType: 'spawn',
          timestamp: now,
          label: `Spawn ${title} (${mode})`,
          detail: taskPrompt
        })

        const subCtrl = new AbortController()
        subAgentControllers.set(subId, subCtrl)
        const onParentAbort = () => subCtrl.abort()
        ctx.signal.addEventListener('abort', onParentAbort, { once: true })

        try {
          const childHistory = [userItem]
          const childToolCtx = {
            ...ctx,
            agentId: subId,
            itemId: assistantItemId,
            history: childHistory,
            officeAttachmentHistory: childHistory,
            generatedImages: new Map<string, GeneratedImageItem>(),
            signal: subCtrl.signal,
            generatedCountThisTurn: 0,
            protectedToolCallsThisTurn: 0,
            officeContentRead: false
          }
          const outcome = await runTextStreamNativeWithRetry({
            requestId: `subreq_${now}`,
            sessionId: ctx.sessionId,
            agentId: subId,
            itemId: assistantItemId,
            settings: ctx.settings,
            providerId: ctx.textProviderId,
            model: ctx.textModel,
            controlMode: ctx.controlMode,
            allowSubAgents: depth + 1 < 4,
            maxToolCalls: (ws?.budgetLimits || ctx.settings.budgetLimits)?.maxToolCallsPerTask,
            systemPromptOverride: `You are SubAgent "${title}" (${role}). Complete your parent agent's task clearly and concisely.`,
            history: childHistory,
            generatedDir: ctx.generatedDir,
            generatedImages: childToolCtx.generatedImages,
            signal: subCtrl.signal,
            emit: (ev) => emitText({ ...ev, agentId: subId }),
            onTrace: (tr) => void appendTraceEvent(ctx.sessionId, tr),
            executeTool: (cId, tName, rArgs) => executeAndroidAgentTool(cId, tName, rArgs, childToolCtx)
          })

          const freshRoot = (await loadSessions()).get(ctx.sessionId)
          if (freshRoot) {
            const doneSub: SubAgentSession = {
              ...sub,
              status: 'completed',
              contextUsedTokens: outcome.usage.totalTokens,
              updatedAt: Date.now(),
              items: [
                userItem,
                {
                  ...assistantPlaceholder,
                  content: outcome.text,
                  reasoning: outcome.reasoning,
                  images: [...childToolCtx.generatedImages.values()],
                  isStreaming: false,
                  usage: outcome.usage
                }
              ]
            }
            await persistSession({
              ...freshRoot,
              subAgents: (freshRoot.subAgents || []).map((x) => (x.id === subId ? doneSub : x))
            })
            emitText({
              requestId: `sub_done_${Date.now()}`,
              sessionId: ctx.sessionId,
              agentId: subId,
              itemId: assistantItemId,
              type: 'done',
              usage: outcome.usage,
              tokensPerSecond: outcome.usage.tokensPerSecond
            })
          }
          await appendTraceEvent(ctx.sessionId, {
            id: `tr_ret_${Date.now()}`,
            kind: 'edge',
            fromAgentId: subId,
            toAgentId: ctx.agentId,
            edgeType: 'result_return',
            timestamp: Date.now(),
            label: `${title} → Result`,
            detail: outcome.text.slice(0, 4000)
          })
          summary = `SubAgent "${title}" completed`
          payload = { ok: true, subagent_id: subId, mode, reply: outcome.text }
        } finally {
          subAgentControllers.delete(subId)
          ctx.signal.removeEventListener('abort', onParentAbort)
        }
      } else if (toolName === 'message_subagent') {
        const targetId = String(args.target_agent_id || '').trim()
        const msgText = String(args.message || '').trim()
        const root = (await loadSessions()).get(ctx.sessionId)
        if (!root) throw new Error('Root session not found')
        const check = canAgentCommunicate(ctx.agentId, targetId, ctx.sessionId, root.subAgents || [])
        if (!check.allowed) throw new Error(check.reason || 'Hierarchy violation')

        await appendTraceEvent(ctx.sessionId, {
          id: `tr_msg_${Date.now()}`,
          kind: 'edge',
          fromAgentId: ctx.agentId,
          toAgentId: targetId,
          edgeType: 'message',
          timestamp: Date.now(),
          label: `Message (${check.relation})`,
          detail: msgText
        })
        summary = `Messaged ${targetId}`
        payload = { ok: true, delivered: true, relation: check.relation }
      } else if (toolName === 'stop_subagent') {
        const targetId = String(args.target_agent_id || '').trim()
        const reason = String(args.reason || '').trim() || undefined
        const root = (await loadSessions()).get(ctx.sessionId)
        if (!root) throw new Error('Root session not found')
        const check = canAgentCommunicate(ctx.agentId, targetId, ctx.sessionId, root.subAgents || [])
        if (!check.allowed || check.relation !== 'child') {
          throw new Error('Can only stop direct child SubAgents.')
        }
        const stopped = await stopSubAgentInternal(ctx.sessionId, targetId, ctx.agentId, reason)
        summary = stopped.ok ? `Stopped ${targetId}` : stopped.error || 'Stop failed'
        payload = { ok: stopped.ok, error: stopped.error }
      }

      const endedAt = Date.now()
      const exitCode = ok ? 0 : 1
      const finalResult = ok ? `运行成功 (退出码 0)` : `运行失败 (退出码 1): ${summary}`
      const outputLog = JSON.stringify(payload, null, 2).slice(0, 12_000)

      await appendTraceEvent(ctx.sessionId, {
        id: `tr_tl_${endedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'span',
        agentId: ctx.agentId,
        phase: 'tool',
        startAt: startedAt,
        endAt: Math.max(startedAt + 40, endedAt),
        label: toolName,
        detail: outputLog,
        rawCommand,
        outputLog,
        exitCode,
        finalResult,
        previewImages
      })

      emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        itemId: ctx.itemId,
        type: 'tool_done',
        toolCall: {
          id: callId,
          name: toolName,
          argsSummary,
          rawCommand,
          outputLog,
          exitCode,
          finalResult,
          previewImages,
          startedAt,
          endedAt,
          status: ok ? 'completed' : 'error',
          resultSummary: summary,
          error: ok ? undefined : summary
        }
      })
      await logAudit({ category: 'tool_call', action: toolName, outcome: ok ? 'allowed' : 'error', summary: ok ? 'Tool completed' : 'Tool failed' })
      return { ok, summary, payload }
    } catch (err) {
      const endedAt = Date.now()
      const errMsg = err instanceof Error ? err.message : String(err)
      const denied = errMsg.startsWith('Access denied:')
      await logAudit({
        category: denied ? 'out_of_workspace_blocked' : 'tool_call',
        action: toolName,
        outcome: denied ? 'blocked' : 'error',
        summary: denied ? 'Access outside the workspace was blocked' : 'Tool failed'
      })
      await appendTraceEvent(ctx.sessionId, {
        id: `tr_tlerr_${endedAt}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'span',
        agentId: ctx.agentId,
        phase: 'tool',
        startAt: startedAt,
        endAt: Math.max(startedAt + 40, endedAt),
        label: `${toolName} (error)`,
        detail: errMsg,
        rawCommand,
        outputLog: errMsg,
        exitCode: 1,
        finalResult: `运行失败 (退出码 1): ${errMsg}`
      })
      emitText({
        requestId: ctx.requestId,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        itemId: ctx.itemId,
        type: 'tool_done',
        toolCall: {
          id: callId,
          name: toolName,
          argsSummary,
          rawCommand,
          outputLog: errMsg,
          exitCode: 1,
          finalResult: `运行失败 (退出码 1): ${errMsg}`,
          startedAt,
          endedAt,
          status: 'error',
          error: errMsg
        }
      })
      return { ok: false, summary: errMsg, payload: { ok: false, error: errMsg } }
    }
  }

  return {
    platform: 'android',
    getPathForFile: (_file: File): string => '',
    toFileUrl: (absPath: string): string => {
      if (!absPath) return ''
      if (absPath.startsWith('http://') || absPath.startsWith('https://') || absPath.startsWith('data:')) {
        return absPath
      }
      return `https://appassets.androidplatform.net/local-file?path=${encodeURIComponent(absPath)}`
    },

    window: {
      minimize: async () => {},
      maximizeToggle: async () => true,
      isMaximized: async () => true,
      close: async () => {},
      onMaximizedChanged: () => () => {},
      onTrayNavigate: (cb) =>
        onNativeEvent<
          { kind: 'settings' } | { kind: 'agent'; sessionId: string; agentId: string | null }
        >('native:navigate', cb),
      onSharedFiles: (cb) => onNativeEvent<string[]>('native:sharedFiles', cb),
      onOpenJson: (cb) => {
        openedJsonListeners.add(cb)
        void receiveOpenedJson()
        return () => openedJsonListeners.delete(cb)
      }
    },

    python: {
      status: async (): Promise<PythonRuntimeStatus> => {
        try {
          return await invokeNative<PythonRuntimeStatus>('python.status')
        } catch (err) {
          return {
            ready: false,
            pythonPath: 'Chaquopy (Android)',
            error: err instanceof Error ? err.message : String(err)
          }
        }
      }
    },

    settings: {
      get: loadSettings,
      update: saveSettings,
      migrateStorage: async () => loadSettings()
    },

    dialog: {
      pickImages: () => invokeNative<string[]>('dialog.pickImages'),
      pickFolders: async () => {
        const res = await invokeNative<string[]>('dialog.pickFolder')
        return Array.isArray(res) ? res : []
      },
      pickArtFiles: async () => {
        const res = await invokeNative<string[]>('dialog.pickFiles', {
          multi: true,
          mimeTypes: [
            'image/*',
            'application/octet-stream',
            'image/vnd.adobe.photoshop',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation'
          ]
        })
        return Array.isArray(res) ? res : []
      },
      pickPsdFile: async () => {
        const res = await invokeNative<string[]>('dialog.pickFiles', {
          multi: false,
          mimeTypes: ['application/octet-stream', 'image/vnd.adobe.photoshop', '*/*']
        })
        return Array.isArray(res) && res[0] ? res[0] : null
      },
      pickMcpbFile: async () => null
    },

    logo: {
      getVendorUrl: async (vendor: ModelVendor): Promise<string | null> => {
        const url = VENDOR_LOGO_URLS[vendor]
        if (!url) return null
        try {
          const env = await getEnv()
          const target = joinPath(env.cacheDir, 'logos', `${vendor}.svg`)
          const exists = await invokeNative<boolean>('fs.exists', { path: target })
          if (exists) return target
          const dl = await invokeNative<{ path: string }>('http.downloadFile', {
            requestId: `logo_${vendor}`,
            url,
            destPath: target
          })
          return dl.path || null
        } catch {
          return null
        }
      }
    },

    mcp: {
      importMcpb: async () => {
        throw new Error('Local .mcpb stdio packages are desktop-only')
      },
      listStates: async () => [],
      testServer: async (cfg) => ({
        serverId: cfg.id,
        connected: false,
        tools: [],
        error: 'Local stdio MCP is desktop-only'
      }),
      syncServers: async () => [],
      detectShells: async () => ['sh']
    },

    agent: {
      answerAsk: async (payload) => resolveUserAsk(payload.askId, payload.answer, payload.skipped),
      stopSubAgent: async (payload) =>
        stopSubAgentInternal(payload.sessionId, payload.targetAgentId, 'user', payload.reason),
      compactContext: async (payload) => {
        const settings = await loadSettings()
        const startAt = Date.now()
        const outcome = await runContextCompactionNative({
          settings,
          providerId: payload.providerId,
          model: payload.model,
          items: payload.items
        })
        const endAt = Date.now()
        if (outcome) {
          await appendTraceEvent(payload.sessionId, {
            id: `tr_cmp_${endAt}_${Math.random().toString(36).slice(2, 5)}`,
            kind: 'span',
            agentId: payload.agentId || payload.sessionId,
            phase: 'compacting',
            startAt,
            endAt: Math.max(startAt + 50, endAt),
            label: `Compact (${outcome.compactedCount} msgs)`,
            detail: outcome.summary
          })
        }
        return outcome
      }
    },

    shell: {
      revealPath: async (targetPath: string) => {
        if (!targetPath) return
        await invokeNative('shell.shareFile', {
          filePath: targetPath,
          mimeType: isOfficeDocFile(targetPath)
            ? guessOfficeMimeType(targetPath)
            : guessImageMimeType(targetPath)
        })
      }
    },

    workspace: {
      list: loadWorkspaces,
      create: async (input) => {
        const list = await loadWorkspaces()
        const env = await getEnv()
        const now = Date.now()
        const id = `ws_${now}_${Math.random().toString(36).slice(2, 6)}`
        const fallbackDir = joinPath(env.storageRoot, 'workspaces', id)
        const primary = input.primaryFolder || input.folders?.[0] || fallbackDir
        const folders = input.folders && input.folders.length > 0 ? input.folders : [primary]
        await ensureWorkspaceDirectories([primary, ...folders])
        const ws: Workspace = {
          id,
          name: (input.name || basename(primary) || 'Workspace').trim(),
          folders,
          primaryFolder: primary,
          createdAt: now,
          updatedAt: now
        }
        workspacesCache = [ws, ...list]
        await persistWorkspaces()
        return structuredClone(ws)
      },
      update: async (id, patch) => {
        const list = await loadWorkspaces()
        const idx = list.findIndex((w) => w.id === id)
        if (idx < 0) throw new Error(`Workspace not found: ${id}`)
        const updated: Workspace = { ...list[idx], ...patch, updatedAt: Date.now() }
        if (patch.primaryFolder !== undefined || patch.folders !== undefined) {
          await ensureWorkspaceDirectories([updated.primaryFolder, ...updated.folders])
        }
        list[idx] = updated
        workspacesCache = list
        await persistWorkspaces()
        return structuredClone(updated)
      },
      delete: async (id) => {
        const list = await loadWorkspaces()
        workspacesCache = list.filter((w) => w.id !== id)
        await persistWorkspaces()
        return true
      },
      scanFiles: async (workspaceId) => {
        const list = await loadWorkspaces()
        const ws = list.find((w) => w.id === workspaceId)
        if (!ws) return []
        const out: WorkspaceFileEntry[] = []
        for (const folder of ws.folders) {
          const entries = await invokeNative<WorkspaceFileEntry[]>('fs.listArtFiles', {
            rootDir: folder,
            maxFiles: 300
          })
          out.push(...(entries || []))
        }
        return out
      }
    },

    session: {
      list: async () => {
        const map = await loadSessions()
        return Array.from(map.values())
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((s) => structuredClone(s))
      },
      create: async (input) => {
        const settings = await loadSettings()
        const now = Date.now()
        const id = `sess_${now}_${Math.random().toString(36).slice(2, 6)}`
        const title =
          input.title ||
          (settings.locale === 'zh_CN' ? '新建对话' : 'New Chat')
        const sess: Session = {
          id,
          workspaceId: input.workspaceId,
          kind: input.kind,
          title,
          folderName: sanitizeFsName(title, id),
          status: 'active',
          stage: 'b',
          started: false,
          unreadDone: false,
          hasError: false,
          selectedTextProviderId: settings.defaultTextProviderId,
          selectedTextModel: settings.defaultTextModel,
          selectedImageProviderId: settings.defaultImageProviderId,
          selectedImageModel: settings.defaultImageModel,
          selectedReasoningEffort: settings.reasoningEffort ?? '',
          controlMode: settings.controlMode || 'read_only',
          subAgents: [],
          traceEvents: [],
          contextUsedTokens: 0,
          createdAt: now,
          updatedAt: now,
          items: []
        }
        return persistSession(sess)
      },
      save: persistSession,
      delete: async (id) => {
        const map = await loadSessions()
        const env = await getEnv()
        map.delete(id)
        await invokeNative('fs.delete', {
          path: joinPath(env.storageRoot, 'sessions', `${id}.json`)
        })
        await invokeNative('fs.writeText', {
          path: joinPath(env.storageRoot, 'sessions-index.json'),
          content: JSON.stringify(Array.from(map.keys()))
        })
        return true
      }
    },

    openai: {
      generateTitle: async (input) => {
        const settings = await loadSettings()
        const endpoint = resolveEffectiveTextConfig(settings, input.providerId)
        const provider = settings.providers.find((p) => p.id === (input.providerId || settings.defaultTextProviderId))
        return auditRequest(() => generateChatTitle(endpoint, input, async ({ url, headers, body }) => {
          const response = await invokeNative<NativeHttpResponse>('http.request', {
            requestId: crypto.randomUUID(), method: 'POST', url, headers, body, timeoutMs: 30000
          })
          if (!response.ok) throw new Error(`Title request failed (HTTP ${response.status})`)
          return JSON.parse(response.text)
        }), endpoint.baseUrl, {
          kind: 'text', providerName: provider?.name || 'Default', model: input.model,
          attachmentKinds: [], estimatedBytes: estimateTextBytes(input.prompt.slice(0, 2400))
        })
      },
      fetchModels: (config, fallback) => {
        const endpoint = config.useCustomBaseUrl ? config.customBaseUrl : fallback || 'https://api.openai.com'
        return auditRequest(() => fetchModelsNative(config, fallback), endpoint, {
          kind: 'models', providerName: '', model: '', attachmentKinds: [], estimatedBytes: 0
        })
      },

      checkProviderHealth: async (config, fallbackBaseUrl, expectedModel) => {
        const started = Date.now()
        const targetUrl =
          config.useCustomBaseUrl && config.customBaseUrl.trim()
            ? config.customBaseUrl.trim()
            : fallbackBaseUrl || 'https://api.openai.com/v1'
        const urlCheck = validateEndpointBaseUrl(targetUrl)
        if (!urlCheck.ok) {
          return {
            ok: false,
            httpStatus: 0,
            status: 'invalid_format' as const,
            latencyMs: Date.now() - started,
            modelCount: 0,
            isLocalLoopback: false,
            message: urlCheck.error || 'Invalid Base URL'
          }
        }
        if (!config.apiKey.trim() && !urlCheck.isLocalLoopback) {
          return {
            ok: false,
            httpStatus: 400,
            status: 'invalid_format' as const,
            latencyMs: Date.now() - started,
            modelCount: 0,
            isLocalLoopback: false,
            message: 'API Key is empty'
          }
        }
        try {
          const fetched = await auditRequest(() => fetchModelsNative(config, fallbackBaseUrl), targetUrl, {
            kind: 'probe', providerName: '', model: expectedModel || '', attachmentKinds: [], estimatedBytes: 0
          })
          const latencyMs = Date.now() - started
          if (
            expectedModel &&
            fetched.all.length > 0 &&
            !fetched.all.some((m) => m.toLowerCase() === expectedModel.toLowerCase())
          ) {
            return {
              ok: false,
              httpStatus: 404,
              status: 'model_mismatch' as const,
              latencyMs,
              modelCount: fetched.all.length,
              isLocalLoopback: urlCheck.isLocalLoopback,
              message: `Model "${expectedModel}" not found`
            }
          }
          return {
            ok: true,
            httpStatus: 200,
            status: 'ok' as const,
            latencyMs,
            modelCount: fetched.all.length,
            isLocalLoopback: urlCheck.isLocalLoopback,
            message: 'OK'
          }
        } catch (err) {
          const msg = redactSensitiveText(err instanceof Error ? err.message : String(err))
          const codeMatch = /\bHTTP\s*(\d{3})\b|\b(400|401|402|403|404|422|429|500|502|503|504)\b/i.exec(msg)
          const parsedCode = codeMatch ? Number(codeMatch[1] || codeMatch[2]) : 0
          const status = /\b401\b|\b403\b|unauthoriz|invalid.*key/i.test(msg)
            ? ('invalid_key' as const)
            : /\b402\b|\b429\b|quota|balance|insufficient/i.test(msg)
              ? ('insufficient_quota' as const)
              : ('network_error' as const)
          return {
            ok: false,
            httpStatus: parsedCode || (status === 'invalid_key' ? 401 : status === 'insufficient_quota' ? 429 : 0),
            status,
            latencyMs: Date.now() - started,
            modelCount: 0,
            isLocalLoopback: urlCheck.isLocalLoopback,
            message: msg
          }
        }
      },

      sendText: async (payload) => {
        const settings = await loadSettings()
        const workspace = (await loadWorkspaces()).find((item) => item.id === payload.workspaceId)
        const env = await getEnv()
        const generatedDir = joinPath(env.generatedDir, sanitizeFsName(payload.workspaceId, 'ws'))
        const activeAgentId = payload.agentId || payload.sessionId
        const isSubTurn = Boolean(payload.agentId && payload.agentId !== payload.sessionId)

        const controller = new AbortController()
        activeAbortControllers.set(payload.requestId, controller)
        if (isSubTurn) subAgentControllers.set(activeAgentId, controller)

        runningTaskCount++
        syncForegroundService(
          settings.locale === 'zh_CN' ? 'Aritsia 正在运行' : 'Aritsia Running',
          payload.model
        )

        const startedAt = Date.now()
        const controlMode: ControlMode = payload.controlMode || settings.controlMode || 'read_only'
        const lastUser = [...payload.history].reverse().find((it) => it.role === 'user')
        const userAttNote =
          lastUser?.attachments && lastUser.attachments.length > 0
            ? `\n[Attachments: ${lastUser.attachments.map((a) => a.name).join(', ')}]`
            : ''
        await appendTraceEvent(payload.sessionId, {
          id: `tr_usr_${startedAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'point',
          agentId: activeAgentId,
          pointType: 'user_input',
          timestamp: startedAt,
          label: 'User Input',
          detail: `${(lastUser?.content || '').slice(0, 8000)}${userAttNote}`.trim()
        })

        try {
          let effectiveHistory = payload.history
          const ctxLimit = getModelContextLimit(payload.model, settings.modelProfiles)
          if (shouldAutoCompact(estimateTimelineTokens(effectiveHistory), ctxLimit, settings)) {
            const cmpStart = Date.now()
            const cmpOutcome = await runContextCompactionNative({
              settings,
              providerId: payload.providerId,
              model: payload.model,
              items: effectiveHistory,
              requestId: payload.requestId
            })
            if (cmpOutcome) {
              const cmpEnd = Date.now()
              const cmpItemId = `msg_cmp_${cmpEnd}`
              const cmpItem: TimelineItem = {
                id: cmpItemId,
                role: 'system',
                mode: 'text',
                createdAt: cmpEnd,
                content: cmpOutcome.summary,
                compactionSummary: cmpOutcome
              }
              effectiveHistory = getActiveContextSlice(insertCompactionCheckpoint(effectiveHistory, cmpItem))
              emitText({
                requestId: payload.requestId,
                sessionId: payload.sessionId,
                agentId: activeAgentId,
                itemId: payload.itemId,
                type: 'compaction_done',
                compaction: { itemId: cmpItemId, ...cmpOutcome }
              })
              await appendTraceEvent(payload.sessionId, {
                id: `tr_acmp_${cmpEnd}`,
                kind: 'span',
                agentId: activeAgentId,
                phase: 'compacting',
                startAt: cmpStart,
                endAt: Math.max(cmpStart + 50, cmpEnd),
                label: `Auto-Compact (${cmpOutcome.compactedCount} msgs)`,
                detail: cmpOutcome.summary
              })
            }
          }

          const toolCtx = {
            requestId: payload.requestId,
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            agentId: activeAgentId,
            itemId: payload.itemId,
            controlMode,
            textProviderId: payload.providerId,
            textModel: payload.model,
            imageProviderId: payload.imageProviderId,
            imageModel: payload.imageModel || settings.defaultImageModel,
            imageDefaults: payload.imageDefaults || {
              size: 'auto',
              quality: 'auto' as const,
              background: 'auto' as const,
              n: 1
            },
            settings,
            history: effectiveHistory,
            officeAttachmentHistory: payload.history,
            generatedImages: new Map<string, GeneratedImageItem>(),
            primaryPsdPath: payload.primaryPsdPath,
            currentGoal: payload.activeGoal ?? null,
            generatedDir,
            signal: controller.signal,
            generatedCountThisTurn: 0
          }

          const outcome = await runTextStreamNativeWithRetry({
            systemPromptOverride: workspaceInstructions(workspace),
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            agentId: activeAgentId,
            itemId: payload.itemId,
            settings,
            providerId: payload.providerId,
            model: payload.model,
            reasoningEffort: payload.reasoningEffort,
            controlMode,
            allowSubAgents: true,
            maxToolCalls: (workspace?.budgetLimits || settings.budgetLimits)?.maxToolCallsPerTask,
            activeGoal: payload.activeGoal ?? null,
            history: effectiveHistory,
            generatedDir,
            generatedImages: toolCtx.generatedImages,
            signal: controller.signal,
            emit: (ev) => emitText({ ...ev, agentId: ev.agentId ?? activeAgentId }),
            onTrace: (tr) => void appendTraceEvent(payload.sessionId, tr),
            executeTool:
              controlMode === 'read_only'
                ? undefined
                : (cId, name, rawArgs) => executeAndroidAgentTool(cId, name, rawArgs, toolCtx)
          })

          await recordUsage({
            kind: 'text',
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            model: payload.model,
            success: true,
            inputTokens: outcome.usage.inputTokens,
            outputTokens: outcome.usage.outputTokens,
            reasoningTokens: outcome.usage.reasoningTokens,
            totalTokens: outcome.usage.totalTokens,
            tokensPerSecond: outcome.usage.tokensPerSecond,
            activeOutputDurationMs: outcome.usage.activeOutputDurationMs,
            durationMs: Date.now() - startedAt
          })

          emitText({
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            agentId: activeAgentId,
            itemId: payload.itemId,
            type: 'done',
            responseId: outcome.responseId,
            usage: outcome.usage,
            tokensPerSecond: outcome.usage.tokensPerSecond
          })

          notifyAndroid(
            settings.locale === 'zh_CN' ? 'Aritsia 任务完成' : 'Aritsia Task Completed',
            (outcome.text || payload.model).replace(/\s+/g, ' ').slice(0, 100),
            true,
            payload.sessionId,
            isSubTurn ? activeAgentId : null
          )
          return { ok: true }
        } catch (err) {
          const aborted = controller.signal.aborted || isAbortError(err)
          const errMsg = err instanceof Error ? err.message : String(err)
          const partialUsage = (err as Error & { partialUsage?: TokenUsageInfo })?.partialUsage

          if (aborted) {
            if (partialUsage && (partialUsage.outputTokens > 0 || partialUsage.reasoningTokens > 0)) {
              await recordUsage({
                kind: 'text',
                workspaceId: payload.workspaceId,
                sessionId: payload.sessionId,
                model: payload.model,
                success: false,
                inputTokens: partialUsage.inputTokens,
                outputTokens: partialUsage.outputTokens,
                reasoningTokens: partialUsage.reasoningTokens,
                totalTokens: partialUsage.totalTokens,
                tokensPerSecond: partialUsage.tokensPerSecond,
                activeOutputDurationMs: partialUsage.activeOutputDurationMs,
                durationMs: Date.now() - startedAt,
                error: 'ABORTED'
              })
            }
          } else {
            await recordUsage({
              kind: 'text',
              workspaceId: payload.workspaceId,
              sessionId: payload.sessionId,
              model: payload.model,
              success: false,
              inputTokens: partialUsage?.inputTokens,
              outputTokens: partialUsage?.outputTokens,
              reasoningTokens: partialUsage?.reasoningTokens,
              totalTokens: partialUsage?.totalTokens,
              tokensPerSecond: partialUsage?.tokensPerSecond,
              activeOutputDurationMs: partialUsage?.activeOutputDurationMs,
              durationMs: Date.now() - startedAt,
              error: errMsg
            })
            await appendTraceEvent(payload.sessionId, {
              id: `tr_err_${Date.now()}`,
              kind: 'point',
              agentId: activeAgentId,
              pointType: 'error',
              timestamp: Date.now(),
              label: 'Task Failed',
              detail: errMsg
            })
            notifyAndroid(
              settings.locale === 'zh_CN' ? 'Aritsia 任务失败' : 'Aritsia Task Failed',
              errMsg.slice(0, 140),
              false,
              payload.sessionId,
              isSubTurn ? activeAgentId : null
            )
          }

          emitText({
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            agentId: activeAgentId,
            itemId: payload.itemId,
            type: 'error',
            usage: partialUsage,
            error: aborted ? 'ABORTED' : errMsg
          })
          return { ok: false, error: aborted ? 'ABORTED' : errMsg }
        } finally {
          activeAbortControllers.delete(payload.requestId)
          if (isSubTurn) subAgentControllers.delete(activeAgentId)
          runningTaskCount = Math.max(0, runningTaskCount - 1)
          syncForegroundService()
        }
      },

      generateImage: async (payload) => {
        const settings = await loadSettings()
        const env = await getEnv()
        const generatedDir = joinPath(env.generatedDir, sanitizeFsName(payload.workspaceId, 'ws'))
        const controller = new AbortController()
        activeAbortControllers.set(payload.requestId, controller)
        runningTaskCount++
        syncForegroundService(
          settings.locale === 'zh_CN' ? 'Aritsia 正在生图' : 'Aritsia Generating Image',
          payload.params.model
        )
        const startedAt = Date.now()

        // Item 1: Record direct user-initiated image generation request in trajectory trace
        await appendTraceEvent(payload.sessionId, {
          id: `tr_img_usr_${startedAt}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'point',
          agentId: payload.sessionId,
          pointType: 'user_input',
          timestamp: startedAt,
          label: `Image Prompt (${payload.params.model})`,
          detail: (payload.params.prompt || '').slice(0, 8000)
        })

        try {
          const normalizedAttachments: AttachmentItem[] = []
          for (const att of payload.params.attachments || []) {
            if (isLocalOnlyAttachment(att)) continue
            const targetPath =
              att.selection?.submissionMode === 'inpaint_mask'
                ? att.path
                : att.selection?.extractedPath || att.path
            const ext = extname(targetPath || '').toLowerCase()
            if (targetPath && (ext === '.bmp' || ext === '.gif')) {
              const convOut = joinPath(
                env.cacheDir,
                `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`
              )
              await callPython('convert_to_png', { source_path: targetPath, output_path: convOut })
              normalizedAttachments.push({ ...att, path: convOut })
            } else {
              normalizedAttachments.push(att)
            }
          }

          const images = await runImageGenerationNativeWithRetry({
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            itemId: payload.itemId,
            settings,
            providerId: payload.providerId,
            params: { ...payload.params, attachments: normalizedAttachments },
            generatedDir,
            signal: controller.signal,
            emit: emitImage
          })

          for (const img of images) {
            try {
              const meta = await callPython<ImageInspectResult>('inspect_image', {
                file_path: img.path
              })
              img.width = meta.width
              img.height = meta.height
            } catch {
              // optional
            }
          }

          await recordUsage({
            kind: 'image',
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            model: payload.params.model,
            success: true,
            imageCount: images.length,
            durationMs: Date.now() - startedAt
          })

          emitImage({
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            itemId: payload.itemId,
            type: 'done',
            images
          })

          const doneAt = Date.now()
          await appendTraceEvent(payload.sessionId, {
            id: `tr_img_span_${doneAt}_${Math.random().toString(36).slice(2, 5)}`,
            kind: 'span',
            agentId: payload.sessionId,
            phase: 'tool',
            startAt: startedAt,
            endAt: Math.max(startedAt + 80, doneAt),
            label: `Image Gen (${payload.params.model})`,
            detail: `Prompt: ${payload.params.prompt}\nSize: ${payload.params.size} · Count: ${images.length}`,
            finalResult: `Generated ${images.length} image(s)`,
            previewImages: images.map((i) => i.path)
          })

          notifyAndroid(
            settings.locale === 'zh_CN' ? 'Aritsia 图像生成完成' : 'Aritsia Image Ready',
            `${images.length} image(s) · ${payload.params.model}`,
            true,
            payload.sessionId,
            null
          )
          return { ok: true, images }
        } catch (err) {
          const aborted = controller.signal.aborted || isAbortError(err)
          const errMsg = err instanceof Error ? err.message : String(err)
          if (!aborted) {
            await recordUsage({
              kind: 'image',
              workspaceId: payload.workspaceId,
              sessionId: payload.sessionId,
              model: payload.params.model,
              success: false,
              imageCount: 0,
              durationMs: Date.now() - startedAt,
              error: errMsg
            })
            await appendTraceEvent(payload.sessionId, {
              id: `tr_img_err_${Date.now()}`,
              kind: 'point',
              agentId: payload.sessionId,
              pointType: 'error',
              timestamp: Date.now(),
              label: `Image Gen Failed (${payload.params.model})`,
              detail: errMsg
            })
            notifyAndroid(
              settings.locale === 'zh_CN' ? 'Aritsia 生图失败' : 'Aritsia Image Failed',
              errMsg.slice(0, 140),
              false,
              payload.sessionId,
              null
            )
          }
          emitImage({
            requestId: payload.requestId,
            sessionId: payload.sessionId,
            itemId: payload.itemId,
            type: 'error',
            error: aborted ? 'ABORTED' : errMsg
          })
          return { ok: false, error: aborted ? 'ABORTED' : errMsg }
        } finally {
          activeAbortControllers.delete(payload.requestId)
          runningTaskCount = Math.max(0, runningTaskCount - 1)
          syncForegroundService()
        }
      },

      abort: async (requestId: string) => {
        const ctrl = activeAbortControllers.get(requestId)
        if (ctrl) {
          ctrl.abort()
          activeAbortControllers.delete(requestId)
        }
        await invokeNative('http.abort', { requestId }).catch(() => {})
        return true
      },

      onTextEvent: (cb) => {
        textListeners.add(cb)
        return () => textListeners.delete(cb)
      },

      onImageEvent: (cb) => {
        imageListeners.add(cb)
        return () => imageListeners.delete(cb)
      }
    },

    art: {
      inspectFile: async (filePath: string): Promise<AttachmentItem> => {
        const env = await getEnv()
        const settings = await loadSettings()
        const ext = extname(filePath).toLowerCase()
        const name = basename(filePath)
        const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

        if (ext === '.psd' || ext === '.psb') {
          const psdInfo = await callPython<PsdInspectResult>('inspect_psd', {
            psd_path: filePath,
            thumb_dir: env.cacheDir,
            lazy_preview: ext === '.psb'
          })
          return {
            id,
            kind: 'psd',
            name,
            path: psdInfo.previewPath || filePath,
            sourcePath: filePath,
            mimeType: 'image/vnd.adobe.photoshop',
            width: psdInfo.width,
            height: psdInfo.height,
            psdInfo,
            selectedLayerIds: [],
            psdApplyStyles: settings.applyPsdStylesByDefault
          }
        }

        if (ext === '.pdf') {
          const officeInfo: OfficeDocInfo = {
            path: filePath,
            name,
            format: 'pdf',
            category: 'pdf',
            legacy: false,
            pageCount: 1,
            summaryText: `PDF Document (${name})`,
            previewPath: null
          }
          return {
            id,
            kind: 'office',
            name,
            path: filePath,
            sourcePath: filePath,
            mimeType: 'application/pdf',
            officeInfo
          }
        }

        if (isOfficeDocFile(filePath)) {
          const officeInfo = await callPython<OfficeDocInfo>('inspect_office_doc', {
            file_path: filePath,
            thumb_dir: env.cacheDir,
            render_preview: true
          })
          return {
            id,
            kind: 'office',
            name,
            path: officeInfo.previewPath || filePath,
            sourcePath: filePath,
            mimeType: guessOfficeMimeType(filePath),
            officeInfo
          }
        }

        const imgInfo = await callPython<ImageInspectResult>('inspect_image', {
          file_path: filePath
        })
        return {
          id,
          kind: 'image',
          name,
          path: filePath,
          sourcePath: filePath,
          mimeType: guessImageMimeType(filePath),
          width: imgInfo.width,
          height: imgInfo.height,
          hasAlpha: imgInfo.hasAlpha,
          hasTransparentPixels: imgInfo.hasTransparentPixels,
          is8BitPng: imgInfo.is8BitPng,
          isAnimatedGif: imgInfo.isAnimated,
          frameCount: imgInfo.frameCount
        }
      },

      exportPsdLayers: async (payload): Promise<AttachmentItem[]> => {
        const env = await getEnv()
        const outDir = joinPath(
          env.psdLayerCacheDir,
          sanitizeFsName(payload.sessionId || 'draft', 'draft')
        )
        const exported = await callPython<
          Array<{
            layerId: string
            layerName: string
            isGroup: boolean
            applyStyles: boolean
            outputPath: string
            width: number
            height: number
          }>
        >('export_psd_layers', {
          psd_path: payload.psdPath,
          layer_ids: payload.layerIds,
          output_dir: outDir,
          apply_styles: payload.applyStyles,
          keep_canvas_size: payload.keepCanvasSize
        })
        return exported.map((e) => ({
          id: `att_psd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          kind: 'psd_layer',
          name: `${e.layerName}.png`,
          path: e.outputPath,
          sourcePath: e.outputPath,
          originPsdPath: payload.psdPath,
          mimeType: 'image/png',
          width: e.width,
          height: e.height,
          hasAlpha: true,
          psdLayerId: e.layerId,
          psdLayerName: e.layerName,
          psdApplyStyles: e.applyStyles
        }))
      },

      disassembleGif: async (payload): Promise<GifDisassembleResult> => {
        const env = await getEnv()
        const outDir = joinPath(env.cacheDir, `gif_${Date.now()}`)
        return callPython<GifDisassembleResult>('disassemble_gif', {
          gif_path: payload.gifPath,
          output_dir: outDir
        })
      },

      reassembleGif: async (payload) => {
        const env = await getEnv()
        const fmt = payload.outputFormat === 'webp' ? 'webp' : 'gif'
        const tmpOut = joinPath(env.cacheDir, `edited_${Date.now()}.${fmt}`)
        const res = await callPython<{ outputPath: string; frameCount: number; format?: string }>(
          'reassemble_gif',
          {
            frame_paths: payload.framePaths,
            durations: payload.durations,
            output_path: tmpOut,
            loop: payload.loop ?? 0,
            output_format: fmt,
            disposals: payload.disposals ?? null,
            replace_map: payload.replaceMap ?? null
          }
        )
        const saved = await invokeNative<{ canceled: boolean; outputPath?: string }>(
          'dialog.saveFile',
          {
            sourcePath: res.outputPath,
            suggestedName: basename(tmpOut),
            mimeType: fmt === 'webp' ? 'image/webp' : 'image/gif'
          }
        )
        if (saved.canceled) return null
        return {
          outputPath: saved.outputPath || res.outputPath,
          frameCount: res.frameCount,
          format: res.format || fmt
        }
      },

      analyzeGifContinuity: async (payload) => {
        return callPython('analyze_gif_continuity', {
          frame_paths: payload.framePaths
        })
      },

      extractSelection: async (payload) => {
        const env = await getEnv()
        const outDir = joinPath(env.cacheDir, 'selections', sanitizeFsName(payload.sessionId, 'draft'))
        return callPython('extract_selection', {
          source_image_path: payload.sourceImagePath,
          mask_png_base64: payload.maskPngBase64,
          output_dir: outDir,
          crop_to_selection: payload.cropToSelection,
          feather_px: payload.featherPx ?? 0,
          expand_px: payload.expandPx ?? 0
        })
      },

      prepareOutpaint: async (payload) => {
        const env = await getEnv()
        const outDir = joinPath(env.cacheDir, 'selections', sanitizeFsName(payload.sessionId, 'draft'))
        return callPython('prepare_outpaint_canvas', {
          source_image_path: payload.sourceImagePath,
          pad_left: payload.padLeft,
          pad_top: payload.padTop,
          pad_right: payload.padRight,
          pad_bottom: payload.padBottom,
          output_dir: outDir
        })
      },

      renderPsdLayerThumb: async (payload) => {
        const env = await getEnv()
        return callPython('render_psd_layer_thumb', {
          psd_path: payload.psdPath,
          layer_id: payload.layerId,
          thumb_dir: env.cacheDir,
          max_size: payload.maxSize ?? 320
        })
      },

      listPsdBackups: async (payload) => {
        const env = await getEnv()
        return callPython('list_psd_backups', {
          source_psd_path: payload.sourcePsdPath,
          backup_dir: joinPath(env.cacheDir, 'psd_backups')
        })
      },

      restorePsdBackup: async (payload) => {
        const env = await getEnv()
        return callPython('restore_psd_backup', {
          backup_path: payload.backupPath,
          target_psd_path: payload.targetPsdPath,
          backup_dir: joinPath(env.cacheDir, 'psd_backups')
        })
      },

      mergeToPsd: async (payload) => {
        const env = await getEnv()
        const stem = basename(payload.sourcePsdPath).replace(/\.ps[db]$/i, '') || 'merged'
        const tmpTarget = joinPath(env.cacheDir, `${stem}_aritsia_${Date.now()}.psd`)
        const res = await callPython<{ outputPath: string; layerName: string; backupPath?: string | null; mtimeMs?: number }>(
          'merge_image_into_psd',
          {
            source_psd_path: payload.sourcePsdPath,
            image_path: payload.imagePath,
            target_psd_path: payload.mode === 'overwrite' ? payload.sourcePsdPath : tmpTarget,
            mode: payload.mode,
            layer_name: payload.layerName,
            placement: payload.placement,
            offset_x: payload.offsetX ?? 0,
            offset_y: payload.offsetY ?? 0,
            target_width: payload.targetWidth,
            target_height: payload.targetHeight,
            opacity: payload.opacity ?? 255,
            target_group_id: payload.targetGroupId || null,
            target_layer_id: payload.targetLayerId || null,
            insert_position: payload.insertPosition || 'top',
            blend_mode: payload.blendMode || 'normal',
            clipping: Boolean(payload.clipping),
            name_template: payload.nameTemplate || null,
            role_name: payload.roleName || null,
            part_name: payload.partName || null,
            expected_mtime_ms: payload.expectedMtimeMs ?? null,
            backup_dir: joinPath(env.cacheDir, 'psd_backups'),
            backup_retention: payload.backupRetention ?? 5
          }
        )
        if (payload.mode === 'save_as') {
          const saved = await invokeNative<{ canceled: boolean; outputPath?: string }>(
            'dialog.saveFile',
            {
              sourcePath: res.outputPath,
              suggestedName: `${stem}_aritsia.psd`,
              mimeType: 'image/vnd.adobe.photoshop'
            }
          )
          if (saved.canceled) return { canceled: true }
          return {
            canceled: false,
            outputPath: saved.outputPath || res.outputPath,
            layerName: res.layerName,
            backupPath: res.backupPath,
            mtimeMs: res.mtimeMs
          }
        }
        return {
          canceled: false,
          outputPath: res.outputPath,
          layerName: res.layerName,
          backupPath: res.backupPath,
          mtimeMs: res.mtimeMs
        }
      },

      exportPng: async (payload) => {
        const settings = await loadSettings()
        const saveImage = (sourcePath: string) =>
          invokeNative<{ canceled: boolean; outputPath?: string }>('dialog.saveFile', {
            sourcePath,
            suggestedName: payload.suggestedName || basename(payload.imagePath) || 'aritsia.png',
            mimeType: 'image/png'
          })
        if (!settings.embedAiProvenanceMetadata && !settings.watermarkExportedImages) {
          return saveImage(payload.imagePath)
        }
        const stagedPath = joinPath((await getEnv()).cacheDir, `prov_${crypto.randomUUID()}.png`)
        try {
          await callPython('apply_ai_provenance_png', {
            source_path: payload.imagePath,
            output_path: stagedPath,
            embed_metadata: Boolean(settings.embedAiProvenanceMetadata),
            model: payload.model || 'AI',
            prompt_summary: (payload.prompt || '').slice(0, 240),
            add_watermark: Boolean(settings.watermarkExportedImages),
            watermark_text: 'AI Generated · Aritsia'
          })
          return await saveImage(stagedPath)
        } finally {
          await invokeNative('fs.delete', { path: stagedPath })
        }
      },

      renderOfficeScreenshots: async (payload): Promise<OfficeRenderResult> => {
        const env = await getEnv()
        const outDir = joinPath(
          env.cacheDir,
          'office_renders',
          sanitizeFsName(payload.sessionId || 'draft', 'draft')
        )
        if (payload.filePath.toLowerCase().endsWith('.pdf')) {
          return renderPdfOfficeScreenshotsAndroid(payload.filePath, {
            outputDir: outDir,
            pageIndexes: Array.from({ length: officeMaxPages(payload.maxPages, 30) }, (_, index) => index + 1),
            longScreenshot: payload.includeLongScreenshot ?? true
          })
        }
        return callPython<OfficeRenderResult>('render_office_screenshots', {
          file_path: payload.filePath,
          output_dir: outDir,
          max_pages: payload.maxPages ?? 30,
          include_long_screenshot: payload.includeLongScreenshot ?? true
        })
      },

      shareImage: async ({ path }) => {
        await invokeNative('shell.shareFile', { filePath: path, mimeType: guessImageMimeType(path) })
      },

      copyImageDataUrl: async ({ dataUrl }) => {
        const prefix = 'data:image/png;base64,'
        if (!dataUrl.startsWith(prefix)) throw new Error('Expected a PNG image')
        await invokeNative('shell.copyPng', { base64: dataUrl.slice(prefix.length) })
      },

      exportDataUrlPng: async (payload) => {
        const env = await getEnv()
        const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
        const suggested = payload.suggestedName || `aritsia_doc_${Date.now()}.png`
        const tmpPath = joinPath(env.cacheDir, 'office_captures', `tmp_${Date.now()}.png`)
        await invokeNative('fs.writeBase64', { path: tmpPath, base64: rawB64 })
        const saved = await invokeNative<{ canceled: boolean; outputPath?: string }>(
          'dialog.saveFile',
          {
            sourcePath: tmpPath,
            suggestedName: suggested,
            mimeType: 'image/png'
          }
        )
        return saved
      },

      stageDataUrlPng: async (payload) => {
        const env = await getEnv()
        const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
        const safeSession = sanitizeFsName(payload.sessionId || 'draft', 'draft')
        const safeStem = sanitizeFsName(
          (payload.suggestedName || 'office_capture').replace(/\.png$/i, ''),
          'office_capture'
        )
        const outPath = joinPath(
          env.cacheDir,
          'office_captures',
          safeSession,
          `${safeStem}_${Date.now()}.png`
        )
        await invokeNative('fs.writeBase64', { path: outPath, base64: rawB64 })
        return { path: outPath }
      }
    },

    security: {
      getSecretStatus: async (): Promise<SecretProtectionStatus> => {
        await loadSettings()
        return secretStore.status()
      },
      onSecretStatusChanged: (cb) => secretStore.subscribe(cb),
      deleteProviderSecret: async (providerId: string) => {
        const s = await loadSettings()
        const providers = (s.providers || []).map((p) =>
          p.id === providerId ? { ...p, apiKey: '' } : p
        )
        await saveSettings({ providers }, { clearProviderId: providerId })
        await logAudit({ category: 'secret_access', action: 'delete_provider_secret', target: providerId, outcome: 'confirmed', summary: 'Removed provider credential' })
        return true
      },
      listAuditLogs: (limit) => audit.list(limit),
      verifyAuditChain: () => audit.verify(),
      clearAuditLogs: () => audit.clear(),
      exportAuditReport: async (redactPaths) => {
        const { content, privacyFindings } = await audit.exportReport(redactPaths)
        const result = await exportJson('aritsia_audit', content)
        return { ...result, privacyFindings }
      },
      listNetworkAudit: (limit) => audit.listNetwork(limit),
      clearNetworkAudit: () => audit.clearNetwork(),
      exportSafeConfig: async () => {
        const config = stripSecretsForExport(await loadSettings())
        const result = await exportJson('aritsia_config', JSON.stringify(config, null, 2))
        if (!result.canceled) await logAudit({ category: 'secret_access', action: 'export_safe_config', outcome: 'confirmed', summary: 'Exported configuration without credentials' })
        return result
      },
      readOpenedJson: (path) => invokeNative<string>('intent.readOpenedJson', { path }),
      releaseOpenedJson: async (path) => { await invokeNative('intent.releaseOpenedJson', { path }) },
      importSafeConfig: async (openedPath) => {
        const content = openedPath
          ? await invokeNative<string>('intent.readOpenedJson', { path: openedPath })
          : await invokeNative<string | null>('dialog.pickJson')
        if (content === null) return { canceled: true }
        const existing = await loadSettings()
        const { patch, importedProviders } = importSafeConfigTemplate(JSON.parse(content.replace(/^\uFEFF/, '')), existing)
        const updated = await saveSettings(patch)
        await logAudit({ category: 'secret_access', action: 'import_safe_config', outcome: 'confirmed', summary: `Imported ${importedProviders} provider templates` })
        return { canceled: false, importedProviders, settings: updated }
      }
    },

    history: {
      list: async (filter) => {
        let rows = await loadHistory()
        if (filter?.workspaceId) rows = rows.filter((r) => r.workspaceId === filter.workspaceId)
        if (filter?.sessionId) rows = rows.filter((r) => r.sessionId === filter.sessionId)
        if (filter?.tag) {
          const tg = filter.tag.toLowerCase()
          rows = rows.filter((r) => r.tags.some((t) => t.toLowerCase() === tg))
        }
        if (filter?.query) {
          const q = filter.query.toLowerCase()
          rows = rows.filter(
            (r) =>
              r.prompt.toLowerCase().includes(q) ||
              r.model.toLowerCase().includes(q) ||
              r.tags.some((t) => t.toLowerCase().includes(q))
          )
        }
        return rows.slice(0, filter?.limit ?? 200)
      },
      add: async (rec) => {
        const rows = await loadHistory()
        const item: GenerationRecord = {
          id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          sessionId: rec.sessionId,
          workspaceId: rec.workspaceId,
          providerId: rec.providerId,
          model: rec.model,
          prompt: rec.prompt,
          negativePrompt: rec.negativePrompt,
          size: rec.size,
          quality: rec.quality,
          background: rec.background,
          seed: rec.seed,
          requestId: rec.requestId,
          maskPath: rec.maskPath,
          parentImagePath: rec.parentImagePath,
          referenceImageHashes: rec.referenceImageHashes || [],
          outputPaths: rec.outputPaths || [],
          tags: rec.tags || []
        }
        await saveHistory([item, ...rows])
        return item
      },
      updateTags: async (id, tags) => {
        const rows = await loadHistory()
        const idx = rows.findIndex((r) => r.id === id)
        if (idx < 0) return null
        rows[idx] = { ...rows[idx], tags: Array.from(new Set(tags.filter(Boolean))) }
        await saveHistory(rows)
        return rows[idx]
      },
      delete: async (id) => {
        const rows = await loadHistory()
        await saveHistory(rows.filter((r) => r.id !== id))
        return true
      },
      archiveBatch: async () => ({ targetRoot: '', archived: [] })
    },

    stats: {
      getOverview: async (range) => {
        const records = await loadUsage()
        return buildStatsOverview(records, range)
      }
    }
  }
}

export function installAndroidBridgeIfNeeded(): boolean {
  if (typeof window === 'undefined') return false
  const win = window as Window & { aritsia?: AritsiaBridge }
  if (!win.aritsia && win.AritsiaNative) {
    win.aritsia = createAndroidAritsiaBridge()
    return true
  }
  return false
}
