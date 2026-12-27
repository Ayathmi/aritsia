import type { SessionsSlice, GetAppState, SetAppState } from './app-state'
import { recoverInterruptedSession } from '@shared/session-recovery'
import { changeAnswer } from '@shared/answer-versions'
import type { Session } from '@shared/types'
import type { ComposerDrafts } from './composer-drafts'
import { saveSessionUpdate } from './conversation-items'
import { canChangeAnswer } from './request-context'

export function createSessionsSlice(set: SetAppState, get: GetAppState, drafts: ComposerDrafts): SessionsSlice {
  return {
    sessions: [],
    activeSessionId: null,

    openDraft: (workspaceId) => {
      const state = get()
      const target = workspaceId || drafts.draftWorkspace(state.workspaces)?.id || state.activeWorkspaceId || state.workspaces[0]?.id
      if (target) state.openWorkspaceHome(target)
      else state.openWorkspaceModal()
    },

    selectSession: (sessionId) => {
      const st = get()
      const target = st.sessions.find((s) => s.id === sessionId)
      if (!target) return

      // Viewing a completed session clears its white unread dot
      let updatedSessions = st.sessions
      if (target.unreadDone) {
        const cleared: Session = { ...target, unreadDone: false }
        updatedSessions = st.sessions.map((s) => (s.id === sessionId ? cleared : s))
        void window.aritsia.session.save(cleared)
      }

      set({
        sessions: updatedSessions,
        activeWorkspaceId: target.workspaceId,
        activeSessionId: sessionId,
        mainView: 'workspace'
      })
    },

    renameSession: async (sessionId, newTitle) => {
      const trimmed = newTitle.trim()
      if (!trimmed) return
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess || sess.title === trimmed) return
      const updated: Session = { ...sess, title: trimmed }
      set({ sessions: st.sessions.map((s) => s.id === sessionId ? updated : s) })
      await window.aritsia.session.save(updated)
    },

    deleteSession: async (sessionId) => {
      await window.aritsia.session.delete(sessionId)
      drafts.forget(sessionId)
      set((st) => ({
        sessions: st.sessions.filter((s) => s.id !== sessionId),
        activeSessionId: st.activeSessionId === sessionId ? null : st.activeSessionId
      }))
    },

    switchSessionWorkspaceIfUnstarted: async (sessionId, newWorkspaceId) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess || sess.started || sess.workspaceId === newWorkspaceId) return
      const saved = await window.aritsia.session.save({
        ...sess,
        workspaceId: newWorkspaceId
      })
      set((prev) => {
        const current = prev.sessions.find((s) => s.id === sessionId)
        if (!current || current.started || current.workspaceId !== sess.workspaceId) return {}
        const next = current === sess ? saved : { ...current, workspaceId: saved.workspaceId }
        return {
          ...(prev.activeSessionId === st.activeSessionId && prev.activeWorkspaceId === st.activeWorkspaceId
            ? { activeWorkspaceId: saved.workspaceId } : {}),
          sessions: prev.sessions.map((s) => s.id === sessionId ? next : s)
        }
      })
    },

    setSessionModels: async (sessionId, patch) => {
      const state = get()
      if (!sessionId) {
        set({ draftModels: { ...state.draftModels, ...patch } })
        return
      }
      const session = state.sessions.find((item) => item.id === sessionId)
      if (!session) return
      const subId = state.activeAgentBySession[sessionId]
      const updated = subId ? {
        ...session,
        subAgents: session.subAgents?.map((agent) => agent.id === subId ? { ...agent, ...patch } : agent)
      } : { ...session, ...patch }
      set({ sessions: state.sessions.map((s) => s.id === sessionId ? updated : s) })
      await window.aritsia.session.save(updated)
    },

    setSessionStatus: async (sessionId, status) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess) return
      await saveSessionUpdate(set, get, sess, (current) => {
        if (current.status !== sess.status || current.hasError !== sess.hasError) return current
        return {
          ...current,
          status,
          stage: status === 'completed' && current.stage === sess.stage ? 'h' : current.stage,
          hasError: status === 'error'
        }
      })
    },

    recordMergeOnItem: async (sessionId, itemId, entry) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess) return
      const merge = { ...entry, timestamp: Date.now() }
      await saveSessionUpdate(set, get, sess, (current) => ({
        ...current,
        stage: current.stage === sess.stage ? 'h' : current.stage,
        status: current.kind === 'flow' && current.status === sess.status ? 'completed' : current.status,
        items: current.items.map((item) =>
          item.id === itemId ? { ...item, mergedHistory: [...(item.mergedHistory || []), merge] } : item
        )
      }))
    },

    forkSessionAtItem: async (sessionId, itemId, agentId) => {
      const st = get()
      const source = st.sessions.find((s) => s.id === sessionId)
      if (!source) return null
      const agent = agentId ? source.subAgents?.find((sub) => sub.id === agentId) : undefined
      if (agentId && !agent) return null
      const items = agent?.items ?? source.items
      const cutIdx = items.findIndex((it) => it.id === itemId)
      if (cutIdx < 0) return null
      const slicedItems = structuredClone(items.slice(0, cutIdx + 1))
      const locale = st.settings?.locale ?? 'zh_CN'
      const forkTitle = `${agent?.title ?? source.title} (Fork)`
      const created = await window.aritsia.session.create({
        workspaceId: source.workspaceId,
        kind: agent ? 'chat' : source.kind,
        title: forkTitle
      })
      const forked: Session = {
        ...created,
        started: slicedItems.length > 0,
        selectedTextProviderId: agent?.selectedTextProviderId ?? source.selectedTextProviderId,
        selectedTextModel: agent?.selectedTextModel ?? source.selectedTextModel,
        selectedImageProviderId: agent?.selectedImageProviderId ?? source.selectedImageProviderId,
        selectedImageModel: agent?.selectedImageModel ?? source.selectedImageModel,
        selectedReasoningEffort: agent?.selectedReasoningEffort ?? source.selectedReasoningEffort,
        controlMode: agent ? 'read_only' : source.controlMode,
        primaryPsdPath: source.primaryPsdPath,
        originalSourceAttachments: source.originalSourceAttachments
          ? structuredClone(source.originalSourceAttachments)
          : undefined,
        items: slicedItems,
        updatedAt: Date.now()
      }
      const saved = await window.aritsia.session.save(recoverInterruptedSession(forked).session)
      set((prev) => ({
        sessions: [saved, ...prev.sessions.filter((s) => s.id !== saved.id)],
        activeSessionId: saved.id,
        mainView: 'workspace'
      }))
      st.showToast(locale === 'zh_CN' ? `已从此处分支出新对话：${forkTitle}` : `Forked conversation: ${forkTitle}`)
      return saved
    },

    selectAnswer: async (sessionId, itemId, page) => {
      const st = get()
      const session = st.sessions.find(s => s.id === sessionId)
      if (!session || !canChangeAnswer(st, session)) return
      const agentId = st.activeAgentBySession[sessionId]
      const owner = agentId ? session.subAgents?.find(sub => sub.id === agentId) : session
      if (!owner) return
      const next = changeAnswer(session, owner, itemId, { select: page })
      if (!next) return
      set({ sessions: st.sessions.map(s => s.id === sessionId ? next : s) })
      await window.aritsia.session.save(next)
    },

    togglePinMessage: async (sessionId, itemId) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess) return
      const next: Session = {
        ...sess,
        items: sess.items.map((it) => (it.id === itemId ? { ...it, pinned: !it.pinned } : it)),
        updatedAt: Date.now()
      }
      set((prev) => ({
        sessions: prev.sessions.map((s) => (s.id === sessionId ? next : s))
      }))
      await window.aritsia.session.save(next)
    }
  }
}
