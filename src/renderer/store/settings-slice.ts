import type { SettingsSlice, GetAppState, SetAppState } from './app-state'
import { recoverInterruptedSession } from '@shared/session-recovery'
import type { Session } from '@shared/types'
import type { ComposerDrafts } from './composer-drafts'
import { listConversations } from './conversation-items'

export function createSettingsSlice(set: SetAppState, get: GetAppState, drafts: ComposerDrafts): SettingsSlice {
  let settingsWrites: Promise<unknown> = Promise.resolve()

  return {
    initialized: false,
    settings: null,
    pythonStatus: null,

    bootstrap: async () => {
      const [settings, workspaces, rawSessions, pythonStatus] = await Promise.all([
        window.aritsia.settings.get(),
        window.aritsia.workspace.list(),
        listConversations(),
        window.aritsia.python.status()
      ])

      // Recover any sessions whose thinking/output/tool/image task was cut off when the app closed
      const now = Date.now()
      const dirtySessions: Session[] = []
      const sessions = rawSessions.map((s) => {
        const { session: recovered, changed } = recoverInterruptedSession(s, now)
        if (changed) dirtySessions.push(recovered)
        return recovered
      })
      if (dirtySessions.length > 0) {
        await Promise.all(
          dirtySessions.map((s) => window.aritsia.session.save(s).catch(() => s))
        )
      }

      drafts.open(settings.storageRoot)
      const savedDraft = drafts.restoreWorkspace(workspaces)
      const activeWorkspaceId = savedDraft?.id ?? workspaces[0]?.id ?? null
      const firstSession = !savedDraft && activeWorkspaceId
        ? sessions.find((s) => s.workspaceId === activeWorkspaceId) ?? null
        : null

      set({
        initialized: true,
        settings,
        pythonStatus,
        workspaces,
        sessions,
        activeWorkspaceId,
        activeSessionId: firstSession?.id ?? null
      })
    },

    updateSettings: (patch, options) => {
      const write = settingsWrites.then(async () => {
        const settings = await window.aritsia.settings.update(patch, options)
        set({ settings })
        return settings
      })
      settingsWrites = write.catch(() => {})
      return write
    },

    setLocale: async (locale) => {
      await get().updateSettings({ locale })
    },

    migrateStorage: async (newRoot) => {
      const updated = await window.aritsia.settings.migrateStorage(newRoot)
      const [workspaces, sessions] = await Promise.all([
        window.aritsia.workspace.list(),
        listConversations()
      ])
      drafts.open(updated.storageRoot, true)
      set({ settings: updated, workspaces, sessions })
      return updated
    },

    refreshPythonStatus: async () => {
      const status = await window.aritsia.python.status()
      set({ pythonStatus: status })
    }
  }
}
