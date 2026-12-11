import { app } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type {
  AppSettings,
  ProviderConfig,
  ProviderModelEntry,
  SecretProtectionStatus,
  Session,
  Workspace,
  WorkspaceFileEntry
} from '@shared/types'
import { isImageModelId, isSupportedArtFile } from '@shared/models'
import { recoverInterruptedSession } from '@shared/session-recovery'
import { SECRET_FAILURE_FILE, SecretStoreManager } from './secret-store'

interface BootstrapConfig {
  storageRoot: string
}

export function sanitizeFsName(name: string, fallback = 'untitled'): string {
  const cleaned = (name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .trim()
  return (cleaned.slice(0, 64) || fallback).trim()
}

export function getDefaultStorageRoot(): string {
  if (process.platform === 'win32') {
    const localLow = path.join(os.homedir(), 'AppData', 'LocalLow')
    if (fs.existsSync(localLow)) {
      return path.join(localLow, 'aritsia')
    }
  }
  // On macOS: ~/Library/Application Support/aritsia; Linux: ~/.config/aritsia; Windows fallback: Roaming\aritsia
  return path.join(app.getPath('appData'), 'aritsia')
}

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
    stabilizer: {
      enabled: true,
      strength: 55
    },
    applyPsdStylesByDefault: true,
    reasoningEffort: '',
    controlMode: 'read_only',
    autoMergePsdInAutoMode: true,
    enableAdobeTools: process.platform !== 'linux',
    enableOfficeTools: false,
    autoCompactionEnabled: true,
    compactionThresholdPercent: 90,
    minimizeToTray: true,
    enableSystemNotifications: true,
    mcpServers: [],
    cachedTextModels: [],
    cachedImageModels: [],
    modelProfiles: {},
    themeMode: 'system',
    resetControlModeOnRestart: true,
    unrestrictedAllowedDirs: [],
    dryRunHighRiskTools: false,
    twoPhaseWorkspaceWrites: false,
    psdBackupRetention: 5,
    maxCacheMb: 1024,
    maxConcurrentTasks: 3,
    budgetLimits: {
      maxToolCallsPerTask: 30,
      maxImagesPerTask: 10
    },
    compactionStrategy: {
      keepRecentTurns: 6,
      preserveImages: true,
      preserveCodeBlocks: true,
      preservePinned: true
    },
    promptTemplates: [],
    embedAiProvenanceMetadata: true,
    watermarkExportedImages: false,
    redactPathsInLogs: false
  }
}

/**
 * Ensures multi-provider array is cleanly populated from legacy textApi/imageApi configs,
 * and keeps legacy textApi/imageApi in sync with the default providers.
 */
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

  // Ensure every provider has valid text/image enable flags (default true) & model kinds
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
    if (!providers.some((p) => p.id === settings.defaultTextProviderId && p.enableTextModels !== false)) {
      settings.defaultTextProviderId = firstTextP.id
    }
    if (!providers.some((p) => p.id === settings.defaultImageProviderId && p.enableImageModels !== false)) {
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

function copyDirRecursiveSync(src: string, dest: string): void {
  if (!fs.existsSync(src)) return
  fs.mkdirSync(dest, { recursive: true })
  const entries = fs.readdirSync(src, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const dstPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, dstPath)
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath)
    }
  }
}

export function rewritePathStringsDeep<T>(obj: T, oldRoot: string, newRoot: string): T {
  const oldNorm = path.resolve(oldRoot)
  const newNorm = path.resolve(newRoot)
  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin'
  const oldCmp = caseInsensitive ? oldNorm.toLowerCase() : oldNorm

  const walk = (val: unknown): unknown => {
    if (typeof val === 'string') {
      const candidate = process.platform === 'win32' ? val.replace(/\//g, path.sep) : val
      const candidateCmp = caseInsensitive ? candidate.toLowerCase() : candidate
      if (candidateCmp.startsWith(oldCmp)) {
        const suffix = candidate.slice(oldNorm.length)
        if (suffix === '' || suffix.startsWith(path.sep) || suffix.startsWith('/')) {
          return newNorm + suffix
        }
      }
      return val
    }
    if (Array.isArray(val)) {
      return val.map(walk)
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = walk(v)
      }
      return out
    }
    return val
  }
  return walk(obj) as T
}

export class StorageManager {
  private bootstrapPath: string
  private storageRoot: string
  private secretStore: SecretStoreManager
  private settings: AppSettings
  private workspaces: Workspace[] = []
  private sessions = new Map<string, Session>()

  constructor() {
    const userDataDir = app.getPath('userData')
    fs.mkdirSync(userDataDir, { recursive: true })
    this.bootstrapPath = path.join(userDataDir, 'bootstrap.json')

    let root = getDefaultStorageRoot()
    if (fs.existsSync(this.bootstrapPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.bootstrapPath, 'utf-8')) as BootstrapConfig
        if (raw.storageRoot && typeof raw.storageRoot === 'string') {
          root = raw.storageRoot
        }
      } catch {
        // fallback to default
      }
    }

    this.storageRoot = path.resolve(root)
    this.ensureDirectories()
    this.saveBootstrap()
    this.secretStore = new SecretStoreManager(() => path.join(this.storageRoot, 'secrets.enc.json'))

    this.settings = this.loadSettingsFromDisk()
    this.workspaces = this.loadWorkspacesFromDisk()
    this.loadAllSessionsFromDisk()
  }

  private ensureDirectories(): void {
    fs.mkdirSync(this.storageRoot, { recursive: true })
    fs.mkdirSync(path.join(this.storageRoot, 'chat'), { recursive: true })
    fs.mkdirSync(path.join(this.storageRoot, 'generated'), { recursive: true })
    fs.mkdirSync(path.join(this.storageRoot, 'cache'), { recursive: true })
  }

  private saveBootstrap(): void {
    fs.writeFileSync(
      this.bootstrapPath,
      JSON.stringify({ storageRoot: this.storageRoot }, null, 2),
      'utf-8'
    )
  }

  public getStorageRoot(): string {
    return this.storageRoot
  }

  public getCacheDir(): string {
    const dir = path.join(this.storageRoot, 'cache')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  /**
   * Dedicated cache directory for extracted PSD layers/groups (stored under LocalLow/AppData cache,
   * NEVER inside user workspace folders).
   */
  public getPsdLayerCacheDir(sessionId?: string): string {
    const baseCache = path.join(getDefaultStorageRoot(), 'cache', 'psd-layers')
    const dir = path.join(baseCache, sanitizeFsName(sessionId || 'draft', 'draft'))
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  public getUsageFilePath(): string {
    return path.join(this.storageRoot, 'usage.jsonl')
  }

  public getWorkspaceChatDir(workspace: Workspace): string {
    const dir = path.join(this.storageRoot, 'chat', sanitizeFsName(workspace.name, workspace.id))
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  public getWorkspaceGeneratedDir(workspace: Workspace): string {
    const dir = path.join(this.storageRoot, 'generated', sanitizeFsName(workspace.name, workspace.id))
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  public getSessionDir(workspace: Workspace, session: Session): string {
    const dir = path.join(this.getWorkspaceChatDir(workspace), sanitizeFsName(session.folderName, session.id))
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  public getSessionAssetsDir(workspace: Workspace, session: Session): string {
    const dir = path.join(this.getSessionDir(workspace, session), 'assets')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  public getAuditLogPath(): string {
    return path.join(this.storageRoot, 'audit.jsonl')
  }

  public getGenerationHistoryPath(): string {
    return path.join(this.storageRoot, 'generation-history.json')
  }

  public getWorkflowTemplatesPath(): string {
    return path.join(this.storageRoot, 'workflows.json')
  }

  public getStagingDir(): string {
    const dir = path.join(this.storageRoot, 'cache', 'staging')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  public getSecretProtectionStatus(): SecretProtectionStatus {
    return this.secretStore.getProtectionStatus()
  }

  public deleteProviderSecret(providerId: string): void {
    this.secretStore.deleteProviderSecret(providerId)
  }

  // --- Settings ---
  private loadSettingsFromDisk(): AppSettings {
    const cfgPath = path.join(this.storageRoot, 'config.json')
    const defaults = createDefaultSettings(this.storageRoot)
    if (!fs.existsSync(cfgPath)) {
      this.writeJsonAtomic(cfgPath, defaults)
      return defaults
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<AppSettings>
      const merged: AppSettings = {
        ...defaults,
        ...parsed,
        textApi: { ...defaults.textApi, ...(parsed.textApi || {}) },
        imageApi: { ...defaults.imageApi, ...(parsed.imageApi || {}) },
        stabilizer: { ...defaults.stabilizer, ...(parsed.stabilizer || {}) },
        compactionStrategy: {
          ...defaults.compactionStrategy!,
          ...(parsed.compactionStrategy || {})
        },
        budgetLimits: {
          ...(defaults.budgetLimits || {}),
          ...(parsed.budgetLimits || {})
        },
        modelProfiles: { ...(parsed.modelProfiles || {}) },
        providers: Array.isArray(parsed.providers) ? parsed.providers : [],
        mcpServers: Array.isArray(parsed.mcpServers) ? parsed.mcpServers : [],
        storageRoot: this.storageRoot
      }

      // S03: Auto-downgrade 'unrestricted' mode back to 'read_only' on restart unless explicitly disabled
      if (merged.resetControlModeOnRestart !== false && merged.controlMode === 'unrestricted') {
        merged.controlMode = 'read_only'
      }

      const { hydrated, migratedLegacyPlaintext } = this.secretStore.hydrateSettingsSecrets(merged)
      const normalized = normalizeProvidersOnSettings(hydrated)

      // S01: Migrate any legacy plaintext API keys out of config.json into secrets.enc.json immediately
      if (migratedLegacyPlaintext) {
        try {
          const diskSafe = this.secretStore.extractAndPersistSecrets(normalized)
          this.writeJsonAtomic(cfgPath, diskSafe)
        } catch {
          this.secretStore.markProtectionFailure()
        }
      }
      return normalized
    } catch {
      return defaults
    }
  }

  public getSettings(): AppSettings {
    return structuredClone(this.settings)
  }

  public updateSettings(patch: Partial<AppSettings>, options?: { verifySecrets?: boolean }): AppSettings {
    const next: AppSettings = {
      ...this.settings,
      ...patch,
      textApi: { ...this.settings.textApi, ...(patch.textApi || {}) },
      imageApi: { ...this.settings.imageApi, ...(patch.imageApi || {}) },
      stabilizer: { ...this.settings.stabilizer, ...(patch.stabilizer || {}) },
      modelProfiles:
        patch.modelProfiles !== undefined ? patch.modelProfiles : this.settings.modelProfiles,
      providers: structuredClone(patch.providers ?? this.settings.providers),
      mcpServers: patch.mcpServers !== undefined ? patch.mcpServers : this.settings.mcpServers,
      storageRoot: this.storageRoot
    }
    // If legacy SetupWizard updated textApi/imageApi without explicitly patching providers, refresh default provider(s)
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
    const verifySecrets = options?.verifySecrets === true && Boolean(
      normalized.textApi.apiKey || normalized.imageApi.apiKey || normalized.providers.some((provider) => provider.apiKey)
    )
    const diskSafe = this.secretStore.extractAndPersistSecrets(normalized, verifySecrets)
    this.writeJsonAtomic(path.join(this.storageRoot, 'config.json'), diskSafe)
    this.settings = normalized
    if (verifySecrets) this.secretStore.clearProtectionFailure()
    return this.getSettings()
  }

  /**
   * Forced migration of all stored chat/, generated/, config, workspaces, usage logs
   * when the user changes the storage directory in Settings.
   */
  public migrateStorageRoot(newRootInput: string): AppSettings {
    const oldRoot = path.resolve(this.storageRoot)
    const newRoot = path.resolve(newRootInput)

    if (oldRoot.toLowerCase() === newRoot.toLowerCase()) {
      return this.getSettings()
    }
    if (newRoot.toLowerCase().startsWith(oldRoot.toLowerCase() + path.sep)) {
      throw new Error('New storage location cannot be inside the current storage directory.')
    }
    if (oldRoot.toLowerCase().startsWith(newRoot.toLowerCase() + path.sep)) {
      throw new Error('New storage location cannot be a parent of the current storage directory.')
    }

    // Protect any legacy keys before switching roots or copying any data.
    const diskSafe = this.secretStore.extractAndPersistSecrets(this.settings)
    fs.mkdirSync(newRoot, { recursive: true })

    // Copy all managed items from oldRoot -> newRoot
    const managedItems = [
      'chat',
      'generated',
      'cache',
      'config.json',
      'secrets.enc.json',
      SECRET_FAILURE_FILE,
      'workspaces.json',
      'usage.jsonl',
      'audit.jsonl',
      'generation-history.json',
      'checkpoints.json',
      'workflows.json'
    ]
    for (const item of managedItems) {
      if (item === 'config.json') continue
      const src = path.join(oldRoot, item)
      const dst = path.join(newRoot, item)
      if (!fs.existsSync(src)) continue
      const stat = fs.statSync(src)
      if (stat.isDirectory()) {
        copyDirRecursiveSync(src, dst)
      } else {
        fs.copyFileSync(src, dst)
      }
    }

    this.writeJsonAtomic(path.join(newRoot, 'config.json'), { ...diskSafe, storageRoot: newRoot })

    // Rewrite absolute stored paths inside all sessions in memory and persist to newRoot
    this.storageRoot = newRoot
    this.ensureDirectories()
    this.settings.storageRoot = newRoot
    this.saveBootstrap()

    for (const [sid, session] of this.sessions.entries()) {
      const rewritten = rewritePathStringsDeep(session, oldRoot, newRoot)
      this.sessions.set(sid, rewritten)
      const ws = this.workspaces.find((w) => w.id === rewritten.workspaceId)
      if (ws) {
        this.saveSessionToDisk(ws, rewritten)
      }
    }

    // Remove migrated files from oldRoot after successful copy & pointer switch
    for (const item of managedItems) {
      const oldPath = path.join(oldRoot, item)
      try {
        if (fs.existsSync(oldPath)) {
          fs.rmSync(oldPath, { recursive: true, force: true })
        }
      } catch {
        // Non-fatal if an Explorer handle locks old folder
      }
    }
    try {
      if (fs.existsSync(oldRoot) && fs.readdirSync(oldRoot).length === 0) {
        fs.rmdirSync(oldRoot)
      }
    } catch {
      // ignore
    }

    return this.getSettings()
  }

  // --- Workspaces ---
  private loadWorkspacesFromDisk(): Workspace[] {
    const p = path.join(this.storageRoot, 'workspaces.json')
    if (!fs.existsSync(p)) return []
    try {
      const data = JSON.parse(fs.readFileSync(p, 'utf-8'))
      return Array.isArray(data) ? data : []
    } catch {
      return []
    }
  }

  private saveWorkspacesToDisk(): void {
    this.writeJsonAtomic(path.join(this.storageRoot, 'workspaces.json'), this.workspaces)
  }

  public listWorkspaces(): Workspace[] {
    return structuredClone(this.workspaces)
  }

  public getWorkspace(id: string): Workspace | undefined {
    return this.workspaces.find((w) => w.id === id)
  }

  public createWorkspace(input: {
    name?: string
    folders: string[]
    primaryFolder: string
  }): Workspace {
    const folders = Array.from(new Set(input.folders.map((f) => path.resolve(f))))
    const primaryFolder = path.resolve(input.primaryFolder || folders[0])
    if (!folders.includes(primaryFolder)) {
      folders.unshift(primaryFolder)
    }

    const baseName = input.name?.trim() || path.basename(primaryFolder) || 'Workspace'
    // Ensure unique folder-friendly workspace name
    let finalName = baseName
    let suffix = 2
    while (this.workspaces.some((w) => w.name.toLowerCase() === finalName.toLowerCase())) {
      finalName = `${baseName} (${suffix++})`
    }

    const now = Date.now()
    const ws: Workspace = {
      id: `ws_${now}_${Math.random().toString(36).slice(2, 7)}`,
      name: finalName,
      folders,
      primaryFolder,
      createdAt: now,
      updatedAt: now
    }
    this.workspaces.push(ws)
    this.getWorkspaceChatDir(ws)
    this.getWorkspaceGeneratedDir(ws)
    this.saveWorkspacesToDisk()
    return structuredClone(ws)
  }

  public updateWorkspace(
    id: string,
    patch: Partial<Omit<Workspace, 'id' | 'createdAt'>>
  ): Workspace {
    const ws = this.workspaces.find((w) => w.id === id)
    if (!ws) throw new Error(`Workspace not found: ${id}`)

    const oldSafeName = sanitizeFsName(ws.name, ws.id)
    if (patch.folders && patch.folders.length > 0) {
      ws.folders = Array.from(new Set(patch.folders.map((f) => path.resolve(f))))
    }
    if (patch.primaryFolder) {
      ws.primaryFolder = path.resolve(patch.primaryFolder)
      if (!ws.folders.includes(ws.primaryFolder)) {
        ws.folders.unshift(ws.primaryFolder)
      }
    }
    // F13: Copy optional workspace-level project presets & instructions
    const presetFields: Array<keyof Omit<Workspace, 'id' | 'createdAt' | 'name' | 'folders' | 'primaryFolder' | 'updatedAt'>> = [
      'systemPrompt',
      'artStyleGuide',
      'glossary',
      'defaultTextProviderId',
      'defaultTextModel',
      'defaultImageProviderId',
      'defaultImageModel',
      'defaultImageSize',
      'defaultImageBackground',
      'defaultControlMode',
      'allowedMcpTools',
      'budgetLimits'
    ]
    for (const key of presetFields) {
      if (key in patch) {
        ;(ws as unknown as Record<string, unknown>)[key] = (patch as Record<string, unknown>)[key]
      }
    }
    if (patch.name && patch.name.trim() && patch.name.trim() !== ws.name) {
      const newName = patch.name.trim()
      const newSafeName = sanitizeFsName(newName, ws.id)
      const oldChat = path.join(this.storageRoot, 'chat', oldSafeName)
      const newChat = path.join(this.storageRoot, 'chat', newSafeName)
      const oldGen = path.join(this.storageRoot, 'generated', oldSafeName)
      const newGen = path.join(this.storageRoot, 'generated', newSafeName)
      if (oldChat !== newChat && fs.existsSync(oldChat) && !fs.existsSync(newChat)) {
        fs.renameSync(oldChat, newChat)
        for (const [sid, s] of this.sessions.entries()) {
          if (s.workspaceId === ws.id) {
            this.sessions.set(sid, rewritePathStringsDeep(s, oldChat, newChat))
          }
        }
      }
      if (oldGen !== newGen && fs.existsSync(oldGen) && !fs.existsSync(newGen)) {
        fs.renameSync(oldGen, newGen)
        for (const [sid, s] of this.sessions.entries()) {
          if (s.workspaceId === ws.id) {
            this.sessions.set(sid, rewritePathStringsDeep(s, oldGen, newGen))
          }
        }
      }
      ws.name = newName
      for (const s of this.sessions.values()) {
        if (s.workspaceId === ws.id) {
          this.saveSessionToDisk(ws, s)
        }
      }
    }
    ws.updatedAt = Date.now()
    this.saveWorkspacesToDisk()
    return structuredClone(ws)
  }

  public deleteWorkspace(id: string): void {
    const ws = this.workspaces.find((w) => w.id === id)
    if (!ws) return
    this.workspaces = this.workspaces.filter((w) => w.id !== id)
    for (const [sid, s] of this.sessions.entries()) {
      if (s.workspaceId === id) {
        this.sessions.delete(sid)
      }
    }
    this.saveWorkspacesToDisk()
  }

  // --- Sessions (Flows & Chats) ---
  private loadAllSessionsFromDisk(): void {
    this.sessions.clear()
    const chatRoot = path.join(this.storageRoot, 'chat')
    if (!fs.existsSync(chatRoot)) return

    for (const wsEntry of fs.readdirSync(chatRoot, { withFileTypes: true })) {
      if (!wsEntry.isDirectory()) continue
      const wsDir = path.join(chatRoot, wsEntry.name)
      for (const sessEntry of fs.readdirSync(wsDir, { withFileTypes: true })) {
        if (!sessEntry.isDirectory()) continue
        const sessFile = path.join(wsDir, sessEntry.name, 'session.json')
        if (!fs.existsSync(sessFile)) continue
        try {
          const parsed = JSON.parse(fs.readFileSync(sessFile, 'utf-8')) as Session
          // Recover any in-flight thinking/output/tool/image task from prior abrupt exit
          const { session: recovered, changed } = recoverInterruptedSession(parsed)
          if (changed) {
            this.writeJsonAtomic(sessFile, recovered)
          }
          this.sessions.set(recovered.id, recovered)
        } catch {
          // skip corrupted session file
        }
      }
    }
  }

  private saveSessionToDisk(workspace: Workspace, session: Session): void {
    const dir = this.getSessionDir(workspace, session)
    this.writeJsonAtomic(path.join(dir, 'session.json'), session)
  }

  public listSessions(): Session[] {
    return Array.from(this.sessions.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => structuredClone(s))
  }

  public getSession(id: string): Session | undefined {
    const s = this.sessions.get(id)
    return s ? structuredClone(s) : undefined
  }

  public createSession(input: {
    workspaceId: string
    kind: 'flow' | 'chat'
    title?: string
  }): Session {
    const ws = this.getWorkspace(input.workspaceId)
    if (!ws) throw new Error(`Workspace not found: ${input.workspaceId}`)

    const now = Date.now()
    const id = `${input.kind}_${now}_${Math.random().toString(36).slice(2, 7)}`
    const defaultTitle =
      input.title?.trim() ||
      (input.kind === 'flow'
        ? this.settings.locale === 'zh_CN'
          ? '新绘图流'
          : 'New Art Flow'
        : this.settings.locale === 'zh_CN'
          ? '新会话'
          : 'New Chat')

    const folderName = `${sanitizeFsName(defaultTitle, input.kind)}_${now.toString(36)}`
    const session: Session = {
      id,
      workspaceId: ws.id,
      kind: input.kind,
      title: defaultTitle,
      folderName,
      status: 'active',
      stage: 'b',
      started: false,
      unreadDone: false,
      hasError: false,
      selectedTextProviderId: this.settings.defaultTextProviderId || undefined,
      selectedTextModel: this.settings.defaultTextModel,
      selectedImageProviderId: this.settings.defaultImageProviderId || undefined,
      selectedImageModel: this.settings.defaultImageModel,
      subAgents: [],
      traceEvents: [],
      contextUsedTokens: 0,
      createdAt: now,
      updatedAt: now,
      items: []
    }

    this.sessions.set(id, session)
    this.saveSessionToDisk(ws, session)
    return structuredClone(session)
  }

  public saveSession(session: Session): Session {
    const existing = this.sessions.get(session.id)
    // Workspace binding rule: once started, session is permanently bound to its workspace
    if (existing && existing.started && existing.workspaceId !== session.workspaceId) {
      session.workspaceId = existing.workspaceId
    }

    // If unstarted session switched workspace, move its folder cleanly
    if (existing && !existing.started && existing.workspaceId !== session.workspaceId) {
      const oldWs = this.getWorkspace(existing.workspaceId)
      const newWs = this.getWorkspace(session.workspaceId)
      if (oldWs && newWs) {
        const oldDir = path.join(this.getWorkspaceChatDir(oldWs), sanitizeFsName(existing.folderName, existing.id))
        const newDir = path.join(this.getWorkspaceChatDir(newWs), sanitizeFsName(session.folderName, session.id))
        if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) {
          fs.renameSync(oldDir, newDir)
          session = rewritePathStringsDeep(session, oldDir, newDir)
        }
      }
    }

    const ws = this.getWorkspace(session.workspaceId)
    if (!ws) throw new Error(`Workspace not found: ${session.workspaceId}`)

    session.updatedAt = Date.now()
    this.sessions.set(session.id, structuredClone(session))
    this.saveSessionToDisk(ws, session)
    return structuredClone(session)
  }

  public deleteSession(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    const ws = this.getWorkspace(s.workspaceId)
    this.sessions.delete(id)
    if (ws) {
      const dir = path.join(this.getWorkspaceChatDir(ws), sanitizeFsName(s.folderName, s.id))
      try {
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      } catch {
        // ignore
      }
    }
  }

  public scanDirectoryFiles(rootFolder: string, maxFiles = 300): WorkspaceFileEntry[] {
    if (!rootFolder || !fs.existsSync(rootFolder)) return []
    const results: WorkspaceFileEntry[] = []

    const walk = (currentDir: string, depth: number) => {
      if (depth > 6 || results.length >= maxFiles) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (results.length >= maxFiles) break
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const full = path.join(currentDir, entry.name)
        if (entry.isDirectory()) {
          walk(full, depth + 1)
        } else if (entry.isFile() && isSupportedArtFile(entry.name)) {
          try {
            const st = fs.statSync(full)
            results.push({
              name: entry.name,
              path: full,
              relativePath: path.relative(rootFolder, full),
              rootFolder,
              ext: path.extname(entry.name).toLowerCase(),
              size: st.size,
              mtimeMs: st.mtimeMs
            })
          } catch {
            // skip unreadable file
          }
        }
      }
    }

    walk(rootFolder, 0)
    return results.sort((a, b) => b.mtimeMs - a.mtimeMs)
  }

  /**
   * Scan all folders linked to a workspace for supported art files (PSD/PNG/JPG/JPEG/BMP/WEBP/GIF).
   */
  public scanWorkspaceFiles(workspaceId: string, maxFiles = 500): WorkspaceFileEntry[] {
    const ws = this.getWorkspace(workspaceId)
    if (!ws) return []
    const results: WorkspaceFileEntry[] = []

    for (const folder of ws.folders) {
      if (results.length >= maxFiles) break
      const remain = maxFiles - results.length
      results.push(...this.scanDirectoryFiles(folder, remain))
    }

    return results.sort((a, b) => b.mtimeMs - a.mtimeMs)
  }

  private writeJsonAtomic(filePath: string, data: unknown): void {
    const dir = path.dirname(filePath)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${filePath}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
    fs.renameSync(tmp, filePath)
  }
}
