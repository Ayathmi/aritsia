import { dialog, ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AppSettings } from '@shared/types'
import { importTaskCounts } from '@shared/safe-config'
import type { ModeApproval } from '@shared/bridge-types'
import { modeApprovalEvent } from '../../core/tool-audit'
import { stripSecretsForExport } from '../secret-store'
import { assertAuthorizedSender, assertNonEmptyString } from '../ipc-guard'
import type { IpcServices } from './services'
import { getMainWindow } from './windows'

export function registerSecurityHandlers(
  { storage, audit }: Pick<IpcServices, 'storage' | 'audit'>
): void {
  ipcMain.handle('security:recordModeApproval', (ev, decision: ModeApproval) => {
    assertAuthorizedSender(ev)
    audit.append(modeApprovalEvent(decision))
  })

  ipcMain.handle('security:getSecretStatus', (ev) => {
    assertAuthorizedSender(ev)
    return storage.getSecretProtectionStatus()
  })

  ipcMain.handle('security:deleteProviderSecret', (ev, providerId: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(providerId, 'providerId')
    storage.deleteProviderSecret(providerId)
    audit.append({
      category: 'secret_access',
      action: 'delete_provider_secret',
      target: providerId,
      summary: `Deleted stored secret for provider ${providerId}`,
      outcome: 'allowed'
    })
    return true
  })

  ipcMain.handle('security:listAuditLogs', (ev, limit = 200) => {
    assertAuthorizedSender(ev)
    return audit.list(typeof limit === 'number' ? limit : 200)
  })

  ipcMain.handle('security:verifyAuditChain', (ev) => {
    assertAuthorizedSender(ev)
    return audit.verifyChain()
  })

  ipcMain.handle('security:clearAuditLogs', (ev) => {
    assertAuthorizedSender(ev)
    audit.clear()
    return true
  })

  ipcMain.handle('security:exportAuditReport', async (ev, redactPaths = true) => {
    assertAuthorizedSender(ev)
    const report = audit.exportRedactedText(Boolean(redactPaths))
    const win = getMainWindow()
    const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: path.join(storage.getStorageRoot(), `aritsia_audit_${Date.now()}.json`),
      filters: [{ name: 'JSON Audit Report (*.json)', extensions: ['json'] }]
    })
    if (saveRes.canceled || !saveRes.filePath) {
      return { canceled: true, privacyFindings: report.privacyFindings }
    }
    fs.writeFileSync(saveRes.filePath, report.content, 'utf-8')
    return {
      canceled: false,
      outputPath: saveRes.filePath,
      privacyFindings: report.privacyFindings
    }
  })

  ipcMain.handle('security:listNetworkAudit', (ev, limit = 100) => {
    assertAuthorizedSender(ev)
    return audit.listNetwork(typeof limit === 'number' ? limit : 100)
  })

  ipcMain.handle('security:clearNetworkAudit', (ev) => {
    assertAuthorizedSender(ev)
    audit.clearNetwork()
    return true
  })

  ipcMain.handle('security:exportSafeConfig', async (ev) => {
    assertAuthorizedSender(ev)
    const stripped = stripSecretsForExport(storage.getSettings())
    const win = getMainWindow()
    const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: path.join(storage.getStorageRoot(), `aritsia_config_${Date.now()}.json`),
      filters: [{ name: 'Aritsia Config (*.json)', extensions: ['json'] }]
    })
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true }
    fs.writeFileSync(saveRes.filePath, JSON.stringify(stripped, null, 2), 'utf-8')
    return { canceled: false, outputPath: saveRes.filePath }
  })

  ipcMain.handle('security:importSafeConfig', async (ev) => {
    assertAuthorizedSender(ev)
    const win = getMainWindow()
    const pick = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ['openFile'],
      filters: [{ name: 'Aritsia Config (*.json)', extensions: ['json'] }]
    })
    if (pick.canceled || !pick.filePaths[0]) return { canceled: true }
    const raw = JSON.parse(fs.readFileSync(pick.filePaths[0], 'utf-8')) as Record<string, unknown>
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.providers)) {
      throw new Error('Invalid config schema: expected a JSON file with a "providers" array.')
    }
    const existing = storage.getSettings()
    const existingById = new Map((existing.providers || []).map((p) => [p.id, p]))
    const importedProviders = (raw.providers as Array<Record<string, unknown>>)
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => {
        const prev = existingById.get(String(p.id))
        return {
          id: String(p.id),
          name: String(p.name),
          // Preserve existing local API key if same provider ID already exists; never overwrite with blank
          apiKey: prev?.apiKey || '',
          useCustomBaseUrl: Boolean(p.useCustomBaseUrl),
          customBaseUrl: typeof p.customBaseUrl === 'string' ? p.customBaseUrl : '',
          textApiType: (p.textApiType === 'chat_completions' || p.textApiType === 'gemini'
            ? p.textApiType : 'responses') as AppSettings['textApi']['apiType'],
          imageApiType: (typeof p.imageApiType === 'string' ? p.imageApiType : 'images') as AppSettings['imageApi']['apiType'],
          enableTextModels: p.enableTextModels !== false,
          enableImageModels: p.enableImageModels !== false,
          models: Array.isArray(p.models) ? (p.models as AppSettings['providers'][number]['models']) : []
        }
      })
    const mergedMap = new Map(existingById)
    for (const ip of importedProviders) mergedMap.set(ip.id, ip)
    const updated = storage.updateSettings({
      ...importTaskCounts(raw, existing),
      providers: Array.from(mergedMap.values()),
      modelProfiles: {
        ...(existing.modelProfiles || {}),
        ...((raw.modelProfiles && typeof raw.modelProfiles === 'object'
          ? raw.modelProfiles
          : {}) as AppSettings['modelProfiles'])
      }
    })
    return { canceled: false, importedProviders: importedProviders.length, settings: updated }
  })
}
