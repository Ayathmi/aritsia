import type { NavigationSlice, GetAppState, SetAppState } from './app-state'
import { isAndroidPhoneLayout } from '../utils/android-layout'

export function createNavigationSlice(set: SetAppState, get: GetAppState): NavigationSlice {
  let toastTimer: ReturnType<typeof setTimeout> | null = null

  return {
    mainView: 'workspace',
    previousMainView: 'workspace',
    editingWorkflowId: null,
    workflowReturnPending: false,
    settingsModalOpen: false,
    toastMessage: null,

    consumeWorkflowReturn: () => set({ workflowReturnPending: false }),

    setMainView: (view) =>
      set((st) => ({
        mainView: view,
        settingsModalOpen: view === 'settings',
        previousMainView:
          view === 'settings' || view === 'trace' || view === 'workflow_editor'
            ? st.mainView === 'stats'
              ? 'stats'
              : 'workspace'
            : view
      })),

    openSettingsView: () =>
      set((st) => ({
        previousMainView: st.mainView === 'stats' ? 'stats' : 'workspace',
        mainView: 'settings',
        settingsModalOpen: true
      })),

    closeSettingsView: () =>
      set((st) => ({
        mainView: st.previousMainView || 'workspace',
        settingsModalOpen: false
      })),

    openTraceView: () =>
      set((st) => ({
        previousMainView: st.mainView === 'stats' ? 'stats' : 'workspace',
        mainView: 'trace',
        settingsModalOpen: false
      })),

    closeTraceView: () =>
      set((st) => ({
        mainView: st.previousMainView || 'workspace'
      })),

    openWorkflowEditor: (workflowId = null) => {
      if (isAndroidPhoneLayout()) return
      set({
        mainView: 'workflow_editor',
        editingWorkflowId: workflowId
      })
    },

    closeWorkflowEditor: () =>
      set({
        mainView: 'settings',
        workflowReturnPending: true,
        editingWorkflowId: null
      }),

    setSettingsModalOpen: (open) => {
      if (open) get().openSettingsView()
      else get().closeSettingsView()
    },

    showToast: (msg) => {
      if (toastTimer) clearTimeout(toastTimer)
      set({ toastMessage: msg })
      toastTimer = setTimeout(() => set({ toastMessage: null }), 3200)
    }
  }
}
