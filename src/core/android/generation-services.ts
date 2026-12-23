import type { NetworkRecorder } from '@shared/request-audit'
import type { AritsiaBridge } from '@shared/bridge-types'
import type { AgentControl } from './agent-control'
import type { GetEnv } from './environment'
import type { Tasks } from './tasks'
import type { SettingsStore } from './settings'
import type { RecordUsage } from './usage'

/** Shared per-bridge collaborators. Abort signals and tool state are allocated for each request. */
export interface GenerationServices {
  audit?: NetworkRecorder
  getEnv: GetEnv
  loadSettings: AritsiaBridge['settings']['get']
  tasks: Tasks
  appendTraceEvent: AgentControl['appendTraceEvent']
  recordUsage: RecordUsage
  logAudit: SettingsStore['logAudit']
}
