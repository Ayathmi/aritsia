import type { AppSettings, AuditLogEntry } from '@shared/types'
import { AndroidSecretStore } from '../android-secrets'
import type { AndroidAuditStore } from '../android-audit'
import { createDefaultSettings, normalizeProvidersOnSettings } from '../pure-engine'
import { invokeNative } from '../native-protocol'
import { joinPath } from '../path-utils'
import type { GetEnv } from './environment'

export function createSettingsStore(getEnv: GetEnv, audit: AndroidAuditStore) {
  let settingsCache: AppSettings | null = null
  const secretStore = new AndroidSecretStore()
  let initialSettings: Promise<AppSettings> | null = null
  let lastSettingsWrite: Promise<unknown> = Promise.resolve()

  const logAudit = (event: Omit<AuditLogEntry, 'id' | 'timestamp' | 'prevHash' | 'hash'>) =>
    audit.append(event, settingsCache?.redactPathsInLogs).catch(() => {})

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
      budgetLimits: patch.budgetLimits ? { ...cur.budgetLimits, ...patch.budgetLimits } : cur.budgetLimits,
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

  return {
    settings: { get: loadSettings, update: saveSettings, migrateStorage: loadSettings },
    notificationsEnabled: () => settingsCache?.enableSystemNotifications !== false,
    logAudit,
    secretStore
  }
}

export type SettingsStore = ReturnType<typeof createSettingsStore>
