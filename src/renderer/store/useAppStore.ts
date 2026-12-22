import { create } from 'zustand'
import type { AppState, SetAppState } from './app-state'
import { ComposerDrafts } from './composer-drafts'
import { createStreamSaves } from './stream-saves'
import { createSettingsSlice } from './settings-slice'
import { createWorkspacesSlice } from './workspaces-slice'
import { createSessionsSlice } from './sessions-slice'
import { createNavigationSlice } from './navigation-slice'
import { createAgentSlice } from './agent-slice'
import { createComposerSlice } from './composer-slice'
import { createTextRequestSlice } from './text-request'
import { createImageRequestSlice } from './image-request'
import { createImageEventsSlice } from './image-events'
import { createTaskLifecycleSlice } from './task-lifecycle'
import { createTextEventsSlice } from './text-events'

export type { ActiveImageTask, ActiveTextTask, MainViewMode } from './app-state'

// All slices share the same draft transition so navigation and send operations commit atomically.
export const useAppStore = create<AppState>((commit, get) => {
  const drafts = new ComposerDrafts()
  const saves = createStreamSaves(get)
  const set: SetAppState = (patch) => {
    commit((previous) => {
      const delta = typeof patch === 'function' ? patch(previous) : patch
      if (!previous.initialized && !delta.initialized) return delta
      const next = { ...previous, ...delta }
      const draft = drafts.transition(previous, next, !previous.initialized, 'composerPrompt' in delta)
      return { ...delta, ...draft }
    })
  }

  return {
    ...createSettingsSlice(set, get, drafts),
    ...createWorkspacesSlice(set, get, drafts),
    ...createSessionsSlice(set, get, drafts),
    ...createNavigationSlice(set, get),
    ...createAgentSlice(set, get),
    ...createComposerSlice(set, get),
    ...createTextRequestSlice(set, get),
    ...createImageRequestSlice(set, get),
    ...createImageEventsSlice(set, get),
    ...createTaskLifecycleSlice(get, saves.cancel),
    ...createTextEventsSlice(set, get, saves)
  }
})
