import type { AppSettings, SecretProtectionStatus } from '@shared/types'
import { invokeNative } from './native-protocol'

const SENTINEL = '__ARITSIA_KEYSTORE_ENC__:'

async function mapSecrets(
  settings: AppSettings,
  transform: (value: string, slot: string) => Promise<string>
): Promise<AppSettings> {
  const copy = structuredClone(settings)
  copy.textApi.apiKey = await transform(copy.textApi.apiKey, 'text')
  copy.imageApi.apiKey = await transform(copy.imageApi.apiKey, 'image')
  for (const provider of copy.providers) {
    provider.apiKey = await transform(provider.apiKey, `provider:${provider.id}`)
  }
  return copy
}

export class AndroidSecretStore {
  private failed = false
  private readonly ciphertextByKey = new Map<string, string>()
  private readonly unreadableSlots = new Map<string, string>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly call = invokeNative) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async status(): Promise<SecretProtectionStatus> {
    const native = await this.call<{ available: boolean; failed: boolean }>('secrets.status')
      .catch(() => ({ available: false, failed: true }))
    const failed = this.failed || native?.failed || native?.available !== true
    return {
      available: !failed,
      backend: native?.available ? 'android_keystore' : 'unavailable',
      failed
    }
  }

  private async setFailure(failed: boolean): Promise<void> {
    if (failed) this.failed = true
    try {
      await this.call('secrets.setFailure', { failed })
      this.failed = failed
    } finally {
      for (const listener of this.listeners) listener()
    }
  }

  private async decrypt(ciphertext: string): Promise<string> {
    const result = await this.call<{ plaintext?: string }>('secrets.decrypt', { ciphertext })
    if (typeof result?.plaintext !== 'string' || !result.plaintext) throw new Error('Invalid secret response')
    return result.plaintext
  }

  async hydrate(settings: AppSettings): Promise<{ settings: AppSettings; needsMigration: boolean }> {
    let needsMigration = false
    const hydrated = await mapSecrets(settings, async (value, slot) => {
      if (typeof value !== 'string' || !value) return ''
      if (!value.startsWith(SENTINEL)) {
        needsMigration = true
        return value
      }
      const ciphertext = value.slice(SENTINEL.length)
      try {
        const plaintext = await this.decrypt(ciphertext)
        this.ciphertextByKey.set(plaintext, value)
        return plaintext
      } catch {
        this.unreadableSlots.set(slot, value)
        return ''
      }
    })
    if (this.unreadableSlots.size > 0) await this.setFailure(true).catch(() => {})
    return { settings: hydrated, needsMigration }
  }

  async protect(settings: AppSettings, verifySecrets: boolean, clearedSlots: ReadonlySet<string> = new Set()): Promise<{
    settings: AppSettings
    committed: () => Promise<void>
  }> {
    const verifiedKeys = new Set<string>()
    const retainedUnreadable = new Set<string>()
    let protectedSettings: AppSettings
    try {
      protectedSettings = await mapSecrets(settings, async (value, slot) => {
        if (!value) {
          const previous = clearedSlots.has(slot) ? undefined : this.unreadableSlots.get(slot)
          if (previous) retainedUnreadable.add(slot)
          return previous || ''
        }
        const cached = this.ciphertextByKey.get(value)
        if (cached && (!verifySecrets || verifiedKeys.has(value))) return cached
        const result = await this.call<{ encrypted?: string }>('secrets.encrypt', { plaintext: value })
        const encrypted = result?.encrypted
        if (typeof encrypted !== 'string' || !encrypted.startsWith('aks:') || encrypted.length <= 4 ||
            await this.decrypt(encrypted) !== value) {
          throw new Error('Invalid secret response')
        }
        const wrapped = `${SENTINEL}${encrypted}`
        this.ciphertextByKey.set(value, wrapped)
        verifiedKeys.add(value)
        return wrapped
      })
    } catch {
      await this.setFailure(true).catch(() => {})
      throw new Error(settings.locale === 'zh_CN'
        ? 'API Key 加密失败，请重新填写 API Key 并重试。'
        : 'Could not protect the API key. Enter it again and retry.')
    }
    return {
      settings: protectedSettings,
      committed: async () => {
        for (const slot of this.unreadableSlots.keys()) {
          if (!retainedUnreadable.has(slot)) this.unreadableSlots.delete(slot)
        }
        if (verifySecrets && verifiedKeys.size > 0 && retainedUnreadable.size === 0) {
          await this.setFailure(false).catch(() => {})
        }
      }
    }
  }
}
