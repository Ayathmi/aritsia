import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AndroidAuditStore } from '../src/core/android-audit'
import { AndroidSecretStore } from '../src/core/android-secrets'
import { createDefaultSettings } from '../src/core/pure-engine'
import { importSafeConfigTemplate, stripSecretsForExport } from '../src/shared/safe-config'
import type { ProviderConfig } from '../src/shared/types'
import { SECRET_REF_SENTINEL, SecretStoreManager } from '../src/main/secret-store'

vi.mock('electron', () => ({ safeStorage: undefined }))

describe('API credential persistence', () => {
  it('rejects Android values in the old native response shape and retains failure across restart', async () => {
    const status = { available: true, failed: false }
    let useOldContract = true
    const call = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
      if (method === 'secrets.status') return status as T
      if (method === 'secrets.setFailure') {
        status.failed = params?.failed === true
        return true as T
      }
      if (method === 'secrets.encrypt') {
        return (useOldContract ? 'aks:protected' : { encrypted: 'aks:protected' }) as T
      }
      if (method === 'secrets.decrypt') {
        expect(params).toEqual({ ciphertext: 'aks:protected' })
        return { plaintext: 'test-key' } as T
      }
      throw new Error(method)
    }
    const settings = createDefaultSettings('/test')
    settings.textApi.apiKey = 'test-key'
    const first = new AndroidSecretStore(call)
    await expect(first.protect(settings, true)).rejects.toThrow('API Key')
    expect(settings.textApi.apiKey).toBe('test-key')

    useOldContract = false
    const restarted = new AndroidSecretStore(call)
    expect(await restarted.status()).toMatchObject({ available: false, failed: true })
    const migrated = await restarted.protect(settings, false)
    expect(migrated.settings.textApi.apiKey).toBe('__ARITSIA_KEYSTORE_ENC__:aks:protected')
    await migrated.committed()
    expect(await restarted.status()).toMatchObject({ available: false, failed: true })

    const submitted = await restarted.protect(settings, true)
    expect(await restarted.status()).toMatchObject({ available: false, failed: true })
    await submitted.committed()
    expect(await restarted.status()).toMatchObject({ available: true, failed: false })
  })

  it('preserves an Android encrypted value that the current Keystore cannot decrypt', async () => {
    const saved = createDefaultSettings('/test')
    saved.textApi.apiKey = '__ARITSIA_KEYSTORE_ENC__:aks:unreadable'
    const call = async <T>(method: string): Promise<T> => {
      if (method === 'secrets.decrypt') throw new Error('Unavailable')
      return true as T
    }
    const secrets = new AndroidSecretStore(call)
    const loaded = await secrets.hydrate(saved)
    expect(loaded.settings.textApi.apiKey).toBe('')
    const result = await secrets.protect(loaded.settings, false)
    expect(result.settings.textApi.apiKey).toBe(saved.textApi.apiKey)
  })

  it('rejects the desktop basic_text backend without replacing a protected vault', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-protection-test-'))
    try {
      let backend: 'gnome_libsecret' | 'basic_text' = 'gnome_libsecret'
      let breakDecrypt = false
      const storage = {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => backend,
        setUsePlainTextEncryption: () => {},
        encryptString: (value: string) => Buffer.from(`protected:${value}`),
        decryptString: (value: Buffer) => {
          if (breakDecrypt) throw new Error('Locked')
          return value.toString().slice('protected:'.length)
        }
      }
      const vault = path.join(root, 'secrets.enc.json')
      const credentials = new SecretStoreManager(() => vault, storage, 'linux')
      const original = createDefaultSettings(root)
      original.textApi.apiKey = 'existing-key'
      const saved = credentials.extractAndPersistSecrets(original)
      expect(saved.textApi.apiKey).toBe(SECRET_REF_SENTINEL)
      const protectedBytes = fs.readFileSync(vault, 'utf-8')

      backend = 'basic_text'
      const edited = structuredClone(original)
      edited.textApi.apiKey = 'replacement-key'
      expect(() => credentials.extractAndPersistSecrets(edited, true)).toThrow('API Key')
      expect(fs.readFileSync(vault, 'utf-8')).toBe(protectedBytes)

      backend = 'gnome_libsecret'
      breakDecrypt = true
      const restarted = new SecretStoreManager(() => vault, storage, 'linux')
      expect(restarted.getProtectionStatus()).toMatchObject({ available: false, failed: true })
      const { hydrated } = restarted.hydrateSettingsSecrets(saved)
      expect(hydrated.textApi.apiKey).toBe('')
      expect(restarted.extractAndPersistSecrets(hydrated).textApi.apiKey).toBe(SECRET_REF_SENTINEL)
      expect(fs.readFileSync(vault, 'utf-8')).toBe(protectedBytes)

      breakDecrypt = false
      expect(restarted.extractAndPersistSecrets(edited, true).textApi.apiKey).toBe(SECRET_REF_SENTINEL)
      restarted.clearProtectionFailure()
      expect(restarted.getProtectionStatus()).toMatchObject({ available: true, failed: false })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('Android audit and safe configuration', () => {
  it('persists ordered audit entries, detects edits and clears independent streams', async () => {
    const files = new Map<string, string>()
    const call = async <T>(method: string, params = {} as Record<string, unknown>): Promise<T> => {
      const key = String(params.path)
      if (method === 'fs.readText') return (files.get(key) ?? null) as T
      files.set(key, (method === 'fs.appendText' ? files.get(key) || '' : '') + String(params.content))
      return true as T
    }
    const audit = new AndroidAuditStore(async () => '/test', call)
    await Promise.all(['read', 'write'].map((action) => audit.append({
      category: 'tool_call', action, outcome: 'allowed', summary: action
    })))
    await audit.recordNetwork({
      kind: 'text', providerName: 'provider', endpointHost: 'example.test', model: 'model',
      attachmentKinds: [], estimatedBytes: 20, status: 'ok'
    })
    const reloaded = new AndroidAuditStore(async () => '/test', call)
    expect(await reloaded.verify()).toEqual({ valid: true, checkedCount: 2 })
    expect((await reloaded.list()).map((entry) => entry.action)).toEqual(['write', 'read'])
    expect(JSON.parse((await reloaded.exportReport()).content).networkRequests).toHaveLength(1)
    const journal = '/test/audit.jsonl'
    files.set(journal, files.get(journal)!.replace('"summary":"read"', '"summary":"edited"'))
    expect(await reloaded.verify()).toMatchObject({ valid: false, checkedCount: 1 })
    await reloaded.clearNetwork()
    expect(await reloaded.listNetwork()).toEqual([])
    expect(await reloaded.list()).toHaveLength(2)
    await reloaded.clear()
    expect(await reloaded.verify()).toEqual({ valid: true, checkedCount: 0 })
  })

  it('excludes API keys from exports and does not send an existing key to an imported endpoint', () => {
    const settings = createDefaultSettings('/test')
    const provider: ProviderConfig = {
      id: 'provider', name: 'Studio', apiKey: 'existing-key', useCustomBaseUrl: true,
      customBaseUrl: 'https://existing.example.test/v1', textApiType: 'responses', imageApiType: 'images', models: []
    }
    settings.providers = [provider]
    expect(JSON.stringify(stripSecretsForExport(settings))).not.toContain(provider.apiKey)
    const template = {
      schemaVersion: 1,
      providers: [{ ...provider, apiKey: 'foreign-key', customBaseUrl: 'https://other.example.test/v1' }]
    }
    const imported = importSafeConfigTemplate(template, settings)
    expect(imported.importedProviders).toBe(1)
    expect(imported.patch.providers).toMatchObject([
      { id: 'provider', apiKey: 'existing-key' },
      { id: 'provider_imported', apiKey: '', customBaseUrl: 'https://other.example.test/v1' }
    ])
  })
})
