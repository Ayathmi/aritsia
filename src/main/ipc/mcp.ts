import { ipcMain } from 'electron'
import type { McpServerConfig } from '@shared/types'
import { detectAvailableShells, importMcpbBundle, inspectMcpbArchive } from '../mcp-manager'
import { assertAuthorizedSender, assertNonEmptyString } from '../ipc-guard'
import type { IpcServices } from './services'

export function registerMcpHandlers(
  { storage, mcpManager, audit }: Pick<IpcServices, 'storage' | 'mcpManager' | 'audit'>
): void {
  ipcMain.handle('mcp:inspectMcpb', async (ev, mcpbPath: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(mcpbPath, 'mcpbPath')
    return inspectMcpbArchive(mcpbPath)
  })

  ipcMain.handle('mcp:importMcpb', async (ev, mcpbPath: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(mcpbPath, 'mcpbPath')
    const cfg = importMcpbBundle(mcpbPath, storage.getStorageRoot())
    audit.append({
      category: 'mcp_event',
      action: 'import_mcpb',
      target: cfg.name,
      summary: `Imported .mcpb (${cfg.name}, sha256=${cfg.packageSha256?.slice(0, 12) || ''})`,
      outcome: 'confirmed'
    })
    return cfg
  })

  ipcMain.handle('mcp:stopServer', (ev, serverId: string) => {
    assertAuthorizedSender(ev)
    assertNonEmptyString(serverId, 'serverId')
    return mcpManager.stopServer(serverId)
  })

  ipcMain.handle('mcp:listStates', () => {
    return mcpManager.getStates(storage.getSettings().mcpServers || [])
  })

  ipcMain.handle('mcp:testServer', async (_ev, serverConfig: McpServerConfig) => {
    return await mcpManager.testServer(serverConfig)
  })

  ipcMain.handle('mcp:syncServers', async (_ev, serverConfigs: McpServerConfig[]) => {
    return await mcpManager.syncServers(serverConfigs)
  })

  ipcMain.handle('mcp:detectShells', () => {
    return detectAvailableShells()
  })
}
