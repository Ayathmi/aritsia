import type { StorageManager } from '../storage'
import type { UsageStore } from '../usage-store'
import type { PythonRuntimeManager } from '../python-runtime'
import type { McpClientManager } from '../mcp-manager'
import type { AuditLogManager } from '../audit-log'
import type { GenerationHistoryStore } from '../history-store'
import type { CacheManager } from '../cache-manager'
import type { StagingManager } from '../staging-manager'
import type { CheckpointManager } from '../checkpoint-manager'
import type { TaskQueueManager } from '../task-queue'
import type { SubAgentManager } from '../subagent-manager'
import type { NotifyTask } from '../../core/task-notices'

export interface IpcServices {
  storage: StorageManager
  usageStore: UsageStore
  python: PythonRuntimeManager
  mcpManager: McpClientManager
  subAgentManager: SubAgentManager
  notifyUser: NotifyTask
  audit: AuditLogManager
  historyStore: GenerationHistoryStore
  cacheManager: CacheManager
  stagingManager: StagingManager
  checkpointManager: CheckpointManager
  taskQueue: TaskQueueManager
  activeAbortControllers: Map<string, AbortController>
}
