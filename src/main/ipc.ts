import path from 'path'
import type { StorageManager } from './storage'
import type { UsageStore } from './usage-store'
import type { PythonRuntimeManager } from './python-runtime'
import type { McpClientManager } from './mcp-manager'
import { AuditLogManager } from './audit-log'
import { GenerationHistoryStore } from './history-store'
import { CacheManager } from './cache-manager'
import { StagingManager } from './staging-manager'
import { CheckpointManager } from './checkpoint-manager'
import { TaskQueueManager } from './task-queue'
import type { SubAgentManager } from './subagent-manager'
import type { IpcServices } from './ipc/services'
import { registerDesktopHandlers } from './ipc/desktop'
import { registerRuntimeHandlers } from './ipc/runtime'
import { registerSettingsHandlers } from './ipc/settings'
import { registerMcpHandlers } from './ipc/mcp'
import { registerSecurityHandlers } from './ipc/security'
import { registerAgentHandlers } from './ipc/agent'
import { registerWorkspaceHandlers } from './ipc/workspace'
import { registerModelsHandlers } from './ipc/models'
import { registerTextHandlers } from './ipc/text'
import { registerImageHandlers } from './ipc/image'
import { registerCancellationHandlers } from './ipc/cancellation'
import { registerInspectionHandlers } from './ipc/inspection'
import { registerPsdHandlers } from './ipc/psd'
import { registerGifHandlers } from './ipc/gif'
import { registerSelectionHandlers } from './ipc/selection'
import { registerExportHandlers } from './ipc/export'
import { registerOfficePreviewHandlers } from './ipc/office-preview'
import { registerHistoryHandlers } from './ipc/history'
import { registerCacheHandlers } from './ipc/cache'
import { registerStagingHandlers } from './ipc/staging'
import { registerCheckpointsHandlers } from './ipc/checkpoints'
import { registerQueueHandlers } from './ipc/queue'
import { registerStatsHandlers } from './ipc/stats'

export function registerIpcHandlers(
  storage: StorageManager,
  usageStore: UsageStore,
  python: PythonRuntimeManager,
  mcpManager: McpClientManager,
  subAgentManager: SubAgentManager,
  notifyUser: (title: string, body: string, onlyWhenUnfocused?: boolean) => void,
  auditLog?: AuditLogManager
): void {
  const audit = auditLog || new AuditLogManager(() => storage.getAuditLogPath())
  const historyStore = new GenerationHistoryStore(storage.getStorageRoot())
  const cacheManager = new CacheManager(() => storage.getCacheDir())
  const stagingManager = new StagingManager(() => path.join(storage.getCacheDir(), 'staging'))
  const checkpointManager = new CheckpointManager(storage.getStorageRoot())
  const taskQueue = new TaskQueueManager(storage.getSettings().maxConcurrentTasks || 3)

  // F18: Automatic startup cache quota pruning (non-blocking)
  try {
    const maxCacheMb = storage.getSettings().maxCacheMb || 1024
    cacheManager.pruneToQuota(maxCacheMb, false)
  } catch {
    // non-fatal
  }

  const services: IpcServices = {
    storage,
    usageStore,
    python,
    mcpManager,
    subAgentManager,
    notifyUser,
    audit,
    historyStore,
    cacheManager,
    stagingManager,
    checkpointManager,
    taskQueue,
    activeAbortControllers: new Map()
  }

  registerDesktopHandlers()
  registerRuntimeHandlers(services)
  registerSettingsHandlers(services)
  registerMcpHandlers(services)
  registerSecurityHandlers(services)
  registerAgentHandlers(services)
  registerWorkspaceHandlers(services)
  registerModelsHandlers(services)
  registerTextHandlers(services)
  registerImageHandlers(services)
  registerCancellationHandlers(services)
  registerInspectionHandlers(services)
  registerPsdHandlers(services)
  registerGifHandlers(services)
  registerSelectionHandlers(services)
  registerExportHandlers(services)
  registerOfficePreviewHandlers(services)
  registerHistoryHandlers(services)
  registerCacheHandlers(services)
  registerStagingHandlers(services)
  registerCheckpointsHandlers(services)
  registerQueueHandlers(services)
  registerStatsHandlers(services)
}
