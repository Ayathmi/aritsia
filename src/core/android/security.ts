import type { AritsiaBridge } from '@shared/bridge-types'
import type { SecretProtectionStatus } from '@shared/types'
import { importSafeConfigTemplate, stripSecretsForExport } from '@shared/safe-config'
import type { AndroidAuditStore } from '../android-audit'
import { modeApprovalEvent } from '../tool-audit'
import { invokeNative } from '../native-protocol'
import { joinPath } from '../path-utils'
import type { GetEnv } from './environment'
import type { SettingsStore } from './settings'

export function createSecurity(
  getEnv: GetEnv,
  audit: AndroidAuditStore,
  { settings, logAudit, secretStore }: SettingsStore
): AritsiaBridge['security'] {
  const { get: loadSettings, update: saveSettings } = settings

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

  return {
    recordModeApproval: (decision) => logAudit(modeApprovalEvent(decision)),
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
  }
}
