import { safeStorage } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AppSettings, SecretProtectionStatus } from '@shared/types'

export const SECRET_REF_SENTINEL = '__ARITSIA_SECRET_REF__'

interface SecretVaultFile {
  version: 1
  entries: Record<string, string> // "enc:<base64>" or "plain:<base64>" (only when OS keychain is unavailable)
}

/**
 * S01: OS-native API Key Secret Store using Electron `safeStorage`
 * (Windows DPAPI / macOS Keychain / Linux Secret Service libsecret).
 * Separates all API keys out of plain `config.json` into `<storageRoot>/secrets.enc.json`.
 */
export class SecretStoreManager {
  private getVaultPath: () => string

  constructor(getVaultPath: () => string) {
    this.getVaultPath = getVaultPath
  }

  public getProtectionStatus(): SecretProtectionStatus {
    let available = false
    try {
      available = safeStorage.isEncryptionAvailable()
    } catch {
      available = false
    }

    if (available) {
      if (process.platform === 'win32') {
        return { available: true, backend: 'dpapi' }
      }
      if (process.platform === 'darwin') {
        return { available: true, backend: 'keychain' }
      }
      return { available: true, backend: 'libsecret' }
    }

    return {
      available: false,
      backend: 'fallback_plaintext',
      warning:
        process.platform === 'linux'
          ? 'Linux Secret Service (GNOME Keyring / KWallet) is unavailable; secrets are stored locally in obfuscated fallback mode.'
          : 'OS credential encryption is temporarily unavailable; secrets are stored in local fallback mode.'
    }
  }

  private readVault(vaultPath = this.getVaultPath()): SecretVaultFile {
    if (!fs.existsSync(vaultPath)) {
      return { version: 1, entries: {} }
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf-8')) as Partial<SecretVaultFile>
      return {
        version: 1,
        entries: parsed.entries && typeof parsed.entries === 'object' ? { ...parsed.entries } : {}
      }
    } catch {
      return { version: 1, entries: {} }
    }
  }

  private writeVault(vault: SecretVaultFile, vaultPath = this.getVaultPath()): void {
    const dir = path.dirname(vaultPath)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${vaultPath}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(vault, null, 2), { encoding: 'utf-8', mode: 0o600 })
    fs.renameSync(tmp, vaultPath)
  }

  private encodeValue(plaintext: string): string {
    if (!plaintext) return ''
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const buf = safeStorage.encryptString(plaintext)
        return `enc:${buf.toString('base64')}`
      }
    } catch {
      // explicit fallback handled below
    }
    return `plain:${Buffer.from(plaintext, 'utf-8').toString('base64')}`
  }

  private decodeValue(encoded: string): string {
    if (!encoded) return ''
    if (encoded.startsWith('enc:')) {
      try {
        const buf = Buffer.from(encoded.slice(4), 'base64')
        return safeStorage.decryptString(buf)
      } catch {
        return ''
      }
    }
    if (encoded.startsWith('plain:')) {
      try {
        return Buffer.from(encoded.slice(6), 'base64').toString('utf-8')
      } catch {
        return ''
      }
    }
    return encoded
  }

  /**
   * Persist API keys from `settings` into `secrets.enc.json` and return a disk-safe clone
   * of `settings` whose plaintext keys have been replaced with `SECRET_REF_SENTINEL`.
   */
  public extractAndPersistSecrets(settings: AppSettings): AppSettings {
    const diskClone = structuredClone(settings)
    const vault = this.readVault()

    const saveSlot = (slot: string, keyVal: string | undefined): string => {
      const val = String(keyVal || '')
      if (!val) {
        delete vault.entries[slot]
        return ''
      }
      if (val === SECRET_REF_SENTINEL) {
        // Keep existing stored secret
        return vault.entries[slot] ? SECRET_REF_SENTINEL : ''
      }
      vault.entries[slot] = this.encodeValue(val)
      return SECRET_REF_SENTINEL
    }

    diskClone.textApi.apiKey = saveSlot('legacy:textApi', diskClone.textApi.apiKey)
    diskClone.imageApi.apiKey = saveSlot('legacy:imageApi', diskClone.imageApi.apiKey)

    const activeProviderSlots = new Set<string>(['legacy:textApi', 'legacy:imageApi'])
    if (Array.isArray(diskClone.providers)) {
      for (const p of diskClone.providers) {
        const slot = `provider:${p.id}`
        activeProviderSlots.add(slot)
        p.apiKey = saveSlot(slot, p.apiKey)
      }
    }

    // Prune orphaned provider secrets
    for (const k of Object.keys(vault.entries)) {
      if (k.startsWith('provider:') && !activeProviderSlots.has(k)) {
        delete vault.entries[k]
      }
    }

    this.writeVault(vault)
    return diskClone
  }

  /**
   * Hydrate `SECRET_REF_SENTINEL` placeholders from `secrets.enc.json` into runtime memory.
   * Returns `migratedLegacyPlaintext = true` if raw plaintext keys were discovered in old `config.json`.
   */
  public hydrateSettingsSecrets(diskSettings: AppSettings): {
    hydrated: AppSettings
    migratedLegacyPlaintext: boolean
  } {
    const hydrated = structuredClone(diskSettings)
    const vault = this.readVault()
    let migratedLegacyPlaintext = false

    const loadSlot = (slot: string, rawVal: string | undefined): string => {
      const val = String(rawVal || '')
      if (val === SECRET_REF_SENTINEL) {
        return this.decodeValue(vault.entries[slot] || '')
      }
      if (val.trim().length > 0) {
        migratedLegacyPlaintext = true
        return val
      }
      // Recover if vault has it even when config field was blanked
      if (vault.entries[slot]) {
        return this.decodeValue(vault.entries[slot])
      }
      return ''
    }

    hydrated.textApi.apiKey = loadSlot('legacy:textApi', hydrated.textApi.apiKey)
    hydrated.imageApi.apiKey = loadSlot('legacy:imageApi', hydrated.imageApi.apiKey)

    if (Array.isArray(hydrated.providers)) {
      for (const p of hydrated.providers) {
        p.apiKey = loadSlot(`provider:${p.id}`, p.apiKey)
      }
    }

    return { hydrated, migratedLegacyPlaintext }
  }

  public deleteProviderSecret(providerId: string): void {
    const vault = this.readVault()
    delete vault.entries[`provider:${providerId}`]
    this.writeVault(vault)
  }

  public reprotectVaultAt(newVaultPath: string, currentSettings: AppSettings): void {
    const vault: SecretVaultFile = { version: 1, entries: {} }
    if (currentSettings.textApi.apiKey) {
      vault.entries['legacy:textApi'] = this.encodeValue(currentSettings.textApi.apiKey)
    }
    if (currentSettings.imageApi.apiKey) {
      vault.entries['legacy:imageApi'] = this.encodeValue(currentSettings.imageApi.apiKey)
    }
    for (const p of currentSettings.providers || []) {
      if (p.apiKey) {
        vault.entries[`provider:${p.id}`] = this.encodeValue(p.apiKey)
      }
    }
    this.writeVault(vault, newVaultPath)
  }
}

/**
 * Strip all API keys & secret references before exporting shareable configuration files (F12 / S01).
 */
export function stripSecretsForExport(settings: AppSettings): Record<string, unknown> {
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    containsSecrets: false,
    locale: settings.locale,
    themeMode: settings.themeMode,
    defaultTextProviderId: settings.defaultTextProviderId,
    defaultImageProviderId: settings.defaultImageProviderId,
    defaultTextModel: settings.defaultTextModel,
    defaultImageModel: settings.defaultImageModel,
    reasoningEffort: settings.reasoningEffort,
    stabilizer: settings.stabilizer,
    applyPsdStylesByDefault: settings.applyPsdStylesByDefault,
    autoMergePsdInAutoMode: settings.autoMergePsdInAutoMode,
    autoCompactionEnabled: settings.autoCompactionEnabled,
    compactionThresholdPercent: settings.compactionThresholdPercent,
    compactionStrategy: settings.compactionStrategy,
    modelProfiles: settings.modelProfiles || {},
    providers: (settings.providers || []).map((p) => ({
      id: p.id,
      name: p.name,
      apiKey: '',
      useCustomBaseUrl: p.useCustomBaseUrl,
      customBaseUrl: p.customBaseUrl,
      textApiType: p.textApiType,
      imageApiType: p.imageApiType,
      enableTextModels: p.enableTextModels,
      enableImageModels: p.enableImageModels,
      models: p.models || []
    }))
  }
}
