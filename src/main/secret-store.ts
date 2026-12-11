import { safeStorage } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AppSettings, SecretProtectionStatus } from '@shared/types'
export { stripSecretsForExport } from '@shared/safe-config'

export const SECRET_REF_SENTINEL = '__ARITSIA_SECRET_REF__'
export const SECRET_FAILURE_FILE = 'secret-protection-error'

interface SecretVaultFile {
  version: 1
  entries: Record<string, string> // "enc:<base64>"; legacy vaults can contain "plain:<base64>"
}

/**
 * S01: OS-native API Key Secret Store using Electron `safeStorage`
 * (Windows DPAPI / macOS Keychain / Linux Secret Service libsecret).
 * Separates all API keys out of plain `config.json` into `<storageRoot>/secrets.enc.json`.
 */
export class SecretStoreManager {
  private getVaultPath: () => string
  private failed = false
  private readonly unreadableSlots = new Set<string>()

  constructor(
    getVaultPath: () => string,
    private readonly storage = safeStorage,
    private readonly platform = process.platform
  ) {
    this.getVaultPath = getVaultPath
  }

  private getBackend(): SecretProtectionStatus['backend'] {
    try {
      if (!this.storage.isEncryptionAvailable()) return 'unavailable'
      if (this.platform === 'win32') return 'dpapi'
      if (this.platform === 'darwin') return 'keychain'
      const backend = this.storage.getSelectedStorageBackend()
      if (backend && backend !== 'basic_text' && backend !== 'unknown') return 'libsecret'
    } catch {
      // Proceed with the unavailable state.
    }
    return 'unavailable'
  }

  private getFailurePath(): string {
    return path.join(path.dirname(this.getVaultPath()), SECRET_FAILURE_FILE)
  }

  public markProtectionFailure(): void {
    this.failed = true
    try {
      fs.writeFileSync(this.getFailurePath(), '1', { mode: 0o600 })
    } catch {
      // The failure still applies for the lifetime of this process.
    }
  }

  public clearProtectionFailure(): void {
    if (this.unreadableSlots.size > 0) return
    try {
      fs.rmSync(this.getFailurePath(), { force: true })
      this.failed = false
    } catch {
      // Leave the failure marker active while it cannot be removed.
    }
  }

  public getProtectionStatus(): SecretProtectionStatus {
    const backend = this.getBackend()
    if (backend === 'unavailable' && !this.failed) this.markProtectionFailure()
    const failed = this.failed || fs.existsSync(this.getFailurePath())
    return { available: !failed, backend, failed }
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
    if (this.getBackend() === 'unavailable') throw new Error('OS key protection is unavailable')
    const buffer = this.storage.encryptString(plaintext)
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || this.storage.decryptString(buffer) !== plaintext) {
      throw new Error('Invalid encrypted key response')
    }
    return `enc:${buffer.toString('base64')}`
  }

  private decodeValue(encoded: string): string {
    if (!encoded) return ''
    if (encoded.startsWith('enc:')) {
      try {
        const buf = Buffer.from(encoded.slice(4), 'base64')
        return this.storage.decryptString(buf)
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
  public extractAndPersistSecrets(settings: AppSettings, verifySecrets = false): AppSettings {
    const diskClone = structuredClone(settings)
    const vault = this.readVault()
    const activeSlots = new Set<string>()
    const retainedUnreadable = new Set<string>()
    const encodedByValue = new Map<string, string>()

    const saveSlot = (slot: string, keyVal: string | undefined): string => {
      activeSlots.add(slot)
      const val = String(keyVal || '')
      const existing = vault.entries[slot]
      if (!val) {
        if (existing && this.unreadableSlots.has(slot)) {
          retainedUnreadable.add(slot)
          return SECRET_REF_SENTINEL
        }
        delete vault.entries[slot]
        return ''
      }
      if (val === SECRET_REF_SENTINEL) {
        if (verifySecrets) throw new Error('Invalid credential value')
        if (this.unreadableSlots.has(slot)) retainedUnreadable.add(slot)
        return existing ? SECRET_REF_SENTINEL : ''
      }
      if (!verifySecrets && existing?.startsWith('enc:') && this.decodeValue(existing) === val) {
        return SECRET_REF_SENTINEL
      }
      let encoded = encodedByValue.get(val)
      if (!encoded) {
        encoded = this.encodeValue(val)
        encodedByValue.set(val, encoded)
      }
      vault.entries[slot] = encoded
      return SECRET_REF_SENTINEL
    }

    try {
      diskClone.textApi.apiKey = saveSlot('legacy:textApi', diskClone.textApi.apiKey)
      diskClone.imageApi.apiKey = saveSlot('legacy:imageApi', diskClone.imageApi.apiKey)
      for (const provider of diskClone.providers) {
        provider.apiKey = saveSlot(`provider:${provider.id}`, provider.apiKey)
      }
    } catch {
      this.markProtectionFailure()
      throw new Error(settings.locale === 'zh_CN'
        ? 'API Key 加密失败，请重新填写 API Key 并重试。'
        : 'Could not protect the API key. Enter it again and retry.')
    }

    for (const slot of Object.keys(vault.entries)) {
      if (!activeSlots.has(slot)) delete vault.entries[slot]
    }
    this.writeVault(vault)
    for (const slot of this.unreadableSlots) {
      if (!retainedUnreadable.has(slot)) this.unreadableSlots.delete(slot)
    }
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
      if (val && val !== SECRET_REF_SENTINEL) {
        migratedLegacyPlaintext = true
        return val
      }
      const stored = vault.entries[slot]
      if (stored) {
        if (!stored.startsWith('enc:')) migratedLegacyPlaintext = true
        const decoded = this.decodeValue(stored)
        if (!decoded) this.unreadableSlots.add(slot)
        return decoded
      }
      if (val === SECRET_REF_SENTINEL) this.unreadableSlots.add(slot)
      return ''
    }

    hydrated.textApi.apiKey = loadSlot('legacy:textApi', hydrated.textApi.apiKey)
    hydrated.imageApi.apiKey = loadSlot('legacy:imageApi', hydrated.imageApi.apiKey)

    if (Array.isArray(hydrated.providers)) {
      for (const p of hydrated.providers) {
        p.apiKey = loadSlot(`provider:${p.id}`, p.apiKey)
      }
    }

    if (this.unreadableSlots.size > 0) this.markProtectionFailure()
    return { hydrated, migratedLegacyPlaintext }
  }

  public deleteProviderSecret(providerId: string): void {
    const vault = this.readVault()
    delete vault.entries[`provider:${providerId}`]
    this.writeVault(vault)
  }

}
