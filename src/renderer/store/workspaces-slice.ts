import type { WorkspacesSlice, GetAppState, SetAppState } from './app-state'
import type { ComposerDrafts } from './composer-drafts'
import { listConversations } from './conversation-items'

export function createWorkspacesSlice(set: SetAppState, get: GetAppState, drafts: ComposerDrafts): WorkspacesSlice {
  return {
    workspaces: [],
    activeWorkspaceId: null,
    workspaceModalOpen: false,
    editingWorkspace: null,

    openWorkspaceModal: (ws = null) => set({ workspaceModalOpen: true, editingWorkspace: ws }),
    closeWorkspaceModal: () => set({ workspaceModalOpen: false, editingWorkspace: null }),

    createWorkspace: async (input) => {
      const ws = await window.aritsia.workspace.create(input)
      set((st) => ({
        workspaces: [...st.workspaces, ws],
        activeWorkspaceId: ws.id,
        activeSessionId: null,
        mainView: 'workspace',
        workspaceModalOpen: false,
        editingWorkspace: null
      }))
      return ws
    },

    updateWorkspace: async (id, patch) => {
      const ws = await window.aritsia.workspace.update(id, patch)
      const sessions = await listConversations()
      set((st) => ({
        workspaces: st.workspaces.map((w) => (w.id === id ? ws : w)),
        sessions,
        workspaceModalOpen: false,
        editingWorkspace: null
      }))
      return ws
    },

    deleteWorkspace: async (id) => {
      await window.aritsia.workspace.delete(id)
      get().sessions.filter((sess) => sess.workspaceId === id).forEach((sess) => drafts.forget(sess.id))
      set((st) => {
        const remainingWs = st.workspaces.filter((w) => w.id !== id)
        const remainingSess = st.sessions.filter((s) => s.workspaceId !== id)
        const nextWsId =
          st.activeWorkspaceId === id ? remainingWs[0]?.id ?? null : st.activeWorkspaceId
        const nextSessId =
          st.activeSessionId && remainingSess.some((s) => s.id === st.activeSessionId)
            ? st.activeSessionId
            : null
        return {
          workspaces: remainingWs,
          sessions: remainingSess,
          activeWorkspaceId: nextWsId,
          activeSessionId: nextSessId
        }
      })
    },

    selectWorkspace: (workspaceId) => {
      const st = get()
      const currSess = st.sessions.find((s) => s.id === st.activeSessionId)
      if (currSess && !currSess.started && currSess.workspaceId !== workspaceId) {
        void st.switchSessionWorkspaceIfUnstarted(currSess.id, workspaceId)
        return
      }
      set({
        activeWorkspaceId: workspaceId,
        mainView: 'workspace',
        activeSessionId: currSess && currSess.workspaceId === workspaceId ? currSess.id : null
      })
    },

    openWorkspaceHome: (workspaceId) => {
      set({
        activeWorkspaceId: workspaceId,
        activeSessionId: null,
        mainView: 'workspace'
      })
    }
  }
}
