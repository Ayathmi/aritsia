/**
 * Complete Android implementation of `window.aritsia` (AritsiaBridge).
 * Installed automatically in `src/renderer/main.tsx` when running inside the Android WebView shell.
 */
import type { AritsiaBridge } from '@shared/bridge-types'
import { AndroidAuditStore } from './android-audit'
import { ensureNativeCallbacksRegistered } from './native-protocol'
import { createAgentControl } from './android/agent-control'
import { createArt } from './android/art'
import { createEnvironmentReader } from './android/environment'
import { createHistory } from './android/history'
import { createHost } from './android/host'
import { createImageTool } from './android/image-tool'
import { createImageSender } from './android/image-sender'
import { createModelRequests } from './android/model-requests'
import { createSecurity } from './android/security'
import { createSessions } from './android/sessions'
import { createSettingsStore } from './android/settings'
import { createSubAgentTools } from './android/subagent-tools'
import { createTasks } from './android/tasks'
import { createTextSender } from './android/text-sender'
import { createToolExecutor } from './android/tool-executor'
import { createUsageStore } from './android/usage'
import { createWorkspaces } from './android/workspaces'

export function createAndroidAritsiaBridge(): AritsiaBridge {
  ensureNativeCallbacksRegistered()
  const getEnv = createEnvironmentReader()
  const audit = new AndroidAuditStore(async () => (await getEnv()).storageRoot)
  const store = createSettingsStore(getEnv, audit)
  const loadSettings = store.settings.get
  const workspace = createWorkspaces(getEnv)
  const sessions = createSessions(getEnv, loadSettings)
  const { stats, recordUsage } = createUsageStore(getEnv)

  const tasks = createTasks(store.notificationsEnabled)
  const control = createAgentControl(sessions, tasks, loadSettings, audit)
  const { requestText, requestImage, providers } = createModelRequests(audit, loadSettings)
  const { appendTraceEvent } = control
  const generation = { audit, getEnv, loadSettings, tasks, appendTraceEvent, recordUsage, logAudit: store.logAudit }
  const executeTool = createToolExecutor({
    getEnv,
    loadWorkspaces: workspace.list,
    tasks,
    appendTraceEvent,
    generateImage: createImageTool(requestImage, tasks, recordUsage),
    subAgents: createSubAgentTools(sessions, control, tasks, requestText)
  })

  return {
    ...createHost(getEnv, audit),
    settings: store.settings,
    security: createSecurity(getEnv, audit, store),
    workspace,
    session: sessions.session,
    agent: control.agent,
    openai: {
      ...providers,
      ...tasks.api,
      sendText: createTextSender(generation, workspace.list, requestText, executeTool),
      generateImage: createImageSender(generation, requestImage)
    },
    art: createArt(getEnv, loadSettings),
    history: createHistory(getEnv),
    stats
  }
}

export function installAndroidBridgeIfNeeded(): boolean {
  if (typeof window === 'undefined') return false
  const win = window as Window & { aritsia?: AritsiaBridge }
  if (!win.aritsia && win.AritsiaNative) {
    win.aritsia = createAndroidAritsiaBridge()
    return true
  }
  return false
}
