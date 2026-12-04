import React, { useState } from 'react'
import {
  Plus,
  Sparkles,
  BarChart3,
  FolderPlus,
  Settings,
  ChevronRight,
  ChevronDown,
  Folder,
  Layers,
  MessageSquare,
  Trash2,
  Pencil
} from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

export const Sidebar: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const workspaces = useAppStore((s) => s.workspaces)
  const sessions = useAppStore((s) => s.sessions)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const mainView = useAppStore((s) => s.mainView)
  const activeTextTasks = useAppStore((s) => s.activeTextTasks)
  const activeImageTasks = useAppStore((s) => s.activeImageTasks)

  const createSession = useAppStore((s) => s.createSession)
  const selectSession = useAppStore((s) => s.selectSession)
  const deleteSession = useAppStore((s) => s.deleteSession)
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome)
  const openWorkspaceModal = useAppStore((s) => s.openWorkspaceModal)
  const setMainView = useAppStore((s) => s.setMainView)
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen)

  const locale = settings?.locale ?? 'zh_CN'

  // Flow section expands ACTIVE flows by default and COLLAPSES completed flows by default
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({})
  const [expandedCompletedFlows, setExpandedCompletedFlows] = useState<Record<string, boolean>>({})

  const toggleWorkspace = (id: string) => {
    setCollapsedWorkspaces((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const toggleCompletedFlows = (wsId: string) => {
    setExpandedCompletedFlows((prev) => ({ ...prev, [wsId]: !prev[wsId] }))
  }

  const renderStatusDot = (sessionId: string, unreadDone: boolean, hasError: boolean) => {
    const isRunning = Boolean(activeTextTasks[sessionId] || activeImageTasks[sessionId])
    if (isRunning) {
      return (
        <span
          className="w-1.5 h-1.5 rounded-full bg-ag-accent animate-ag-pulse shrink-0"
          title="Running"
        />
      )
    }
    if (hasError) {
      return (
        <span
          className="w-2 h-2 rounded-full bg-[#f87171] shadow-[0_0_8px_rgba(248,113,113,0.75)] shrink-0"
          title="Error"
        />
      )
    }
    if (unreadDone) {
      return (
        <span
          className="w-2 h-2 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)] shrink-0"
          title="Completed"
        />
      )
    }
    return null
  }

  return (
    <aside className="w-[244px] shrink-0 bg-ag-sidebar flex flex-col h-full select-none px-2 pb-2 pt-1">
      {/* Top 4 primary actions nested in crisp rounded cards */}
      <div className="space-y-1 pb-2.5">
        {/* Primary "+ 新会话" concentric pill matching Antigravity "+ New Conversation" */}
        <button
          onClick={() => createSession('chat')}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[12px] bg-ag-elevated hover:bg-ag-hover border border-white/[0.09] text-[13px] text-white/95 font-normal transition"
        >
          <Plus className="w-3.5 h-3.5 text-ag-secondary" />
          <span>{t(locale, 'navNewChat')}</span>
        </button>

        <button
          onClick={() => createSession('flow')}
          className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-[10px] text-[13px] text-ag-secondary hover:bg-white/[0.06] hover:text-white transition"
        >
          <Sparkles className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navNewFlow')}</span>
        </button>

        <button
          onClick={() => setMainView('stats')}
          className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-[10px] text-[13px] transition ${
            mainView === 'stats'
              ? 'bg-white/[0.1] text-white font-medium'
              : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navStats')}</span>
        </button>

        <button
          onClick={() => openWorkspaceModal(null)}
          className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-[10px] text-[13px] text-ag-secondary hover:bg-white/[0.06] hover:text-white transition"
        >
          <FolderPlus className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navNewWorkspace')}</span>
        </button>
      </div>

      {/* Concentric inner rounded workspace container inside sidebar */}
      <div className="flex-1 overflow-y-auto no-scrollbar rounded-[14px] bg-white/[0.025] border border-white/[0.05] p-2 space-y-2.5">
        <div className="px-2 pt-0.5 text-[11px] font-medium text-ag-muted">
          {t(locale, 'workspacesHeading')}
        </div>

        {workspaces.length === 0 ? (
          <div className="px-3 py-4 text-[12px] text-ag-muted text-center border border-dashed border-white/[0.08] rounded-[10px]">
            {t(locale, 'noWorkspacesSidebar')}
          </div>
        ) : (
          workspaces.map((ws) => {
            const isCollapsed = Boolean(collapsedWorkspaces[ws.id])
            const wsSessions = sessions.filter((s) => s.workspaceId === ws.id)
            const activeFlows = wsSessions.filter(
              (s) => s.kind === 'flow' && s.status !== 'completed'
            )
            const completedFlows = wsSessions.filter(
              (s) => s.kind === 'flow' && s.status === 'completed'
            )
            const chats = wsSessions.filter((s) => s.kind === 'chat')
            const showCompleted = Boolean(expandedCompletedFlows[ws.id])
            const isWsHomeActive =
              activeWorkspaceId === ws.id && !activeSessionId && mainView === 'workspace'

            return (
              <div
                key={ws.id}
                className="rounded-[12px] bg-white/[0.02] border border-white/[0.045] p-1 space-y-1"
              >
                {/* Workspace header row: clicking main title returns to "工作区已就绪", edit icon edits folders */}
                <div
                  onContextMenu={(e) => {
                    e.preventDefault()
                    openWorkspaceModal(ws)
                  }}
                  className={`group flex items-center gap-1 px-1.5 py-1.5 rounded-lg transition ${
                    isWsHomeActive
                      ? 'bg-white/[0.09] text-white'
                      : 'text-ag-text/85 hover:bg-white/[0.05] hover:text-white'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleWorkspace(ws.id)}
                    className="p-0.5 text-ag-muted hover:text-white shrink-0"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => openWorkspaceHome(ws.id)}
                    className="flex-1 flex items-center gap-1.5 min-w-0 text-left"
                    title={ws.primaryFolder}
                  >
                    <Folder className="w-3.5 h-3.5 shrink-0 text-ag-secondary" />
                    <span className="text-[13px] font-medium truncate">{ws.name}</span>
                  </button>

                  {/* Always subtly discoverable edit button for managing workspace folders */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      openWorkspaceModal(ws)
                    }}
                    className="p-1 rounded-md text-ag-muted opacity-55 group-hover:opacity-100 hover:bg-white/[0.1] hover:text-white transition shrink-0"
                    title={t(locale, 'editWorkspaceTitle')}
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="pl-3 space-y-2 pt-0.5">
                    {/* Flows Partition */}
                    <div>
                      <div className="flex items-center justify-between px-2 py-0.5 text-[11px] text-ag-muted">
                        <span className="flex items-center gap-1.5">
                          <Layers className="w-3 h-3" />
                          {t(locale, 'sectionFlows')}
                        </span>
                        <button
                          onClick={() => createSession('flow', ws.id)}
                          className="text-ag-muted hover:text-white text-[13px] leading-none px-1"
                          title={t(locale, 'navNewFlow')}
                        >
                          +
                        </button>
                      </div>

                      <div className="space-y-0.5 mt-0.5">
                        {activeFlows.length === 0 ? (
                          <div className="px-2 py-1 text-[11.5px] text-ag-muted/70">
                            {t(locale, 'noActiveFlows')}
                          </div>
                        ) : (
                          activeFlows.map((flow) => {
                            const selected = activeSessionId === flow.id && mainView === 'workspace'
                            return (
                              <div
                                key={flow.id}
                                onClick={() => selectSession(flow.id)}
                                className={`group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer text-[12.5px] transition ${
                                  selected
                                    ? 'bg-white/[0.09] text-white'
                                    : 'text-ag-secondary hover:bg-white/[0.04] hover:text-ag-text'
                                }`}
                              >
                                <span className="truncate flex-1">{flow.title}</span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      deleteSession(flow.id)
                                    }}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 text-ag-muted hover:text-red-400 transition"
                                    title={t(locale, 'delete')}
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                  {renderStatusDot(flow.id, flow.unreadDone, flow.hasError)}
                                </div>
                              </div>
                            )
                          })
                        )}

                        {completedFlows.length > 0 && (
                          <div className="pt-0.5">
                            <button
                              onClick={() => toggleCompletedFlows(ws.id)}
                              className="w-full flex items-center gap-1.5 px-2 py-1 text-[11.5px] text-ag-muted hover:text-ag-secondary transition"
                            >
                              {showCompleted ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                              <span>
                                {t(locale, 'completedFlowsToggle', { count: completedFlows.length })}
                              </span>
                              {!showCompleted && completedFlows.some((f) => f.unreadDone) && (
                                <span className="ml-auto w-1.5 h-1.5 rounded-full bg-white" />
                              )}
                            </button>

                            {showCompleted && (
                              <div className="pl-2 space-y-0.5 mt-0.5">
                                {completedFlows.map((flow) => {
                                  const selected =
                                    activeSessionId === flow.id && mainView === 'workspace'
                                  return (
                                    <div
                                      key={flow.id}
                                      onClick={() => selectSession(flow.id)}
                                      className={`group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer text-[12px] transition ${
                                        selected
                                          ? 'bg-white/[0.09] text-white'
                                          : 'text-ag-muted hover:bg-white/[0.04] hover:text-ag-secondary'
                                      }`}
                                    >
                                      <span className="truncate flex-1">{flow.title}</span>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            deleteSession(flow.id)
                                          }}
                                          className="opacity-0 group-hover:opacity-100 p-0.5 text-ag-muted hover:text-red-400 transition"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                        {renderStatusDot(flow.id, flow.unreadDone, flow.hasError)}
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Chats Partition */}
                    <div>
                      <div className="flex items-center justify-between px-2 py-0.5 text-[11px] text-ag-muted">
                        <span className="flex items-center gap-1.5">
                          <MessageSquare className="w-3 h-3" />
                          {t(locale, 'sectionChats')}
                        </span>
                        <button
                          onClick={() => createSession('chat', ws.id)}
                          className="text-ag-muted hover:text-white text-[13px] leading-none px-1"
                          title={t(locale, 'navNewChat')}
                        >
                          +
                        </button>
                      </div>

                      <div className="space-y-0.5 mt-0.5">
                        {chats.length === 0 ? (
                          <div className="px-2 py-1 text-[11.5px] text-ag-muted/70">
                            {t(locale, 'noChats')}
                          </div>
                        ) : (
                          chats.map((chat) => {
                            const selected = activeSessionId === chat.id && mainView === 'workspace'
                            return (
                              <div
                                key={chat.id}
                                onClick={() => selectSession(chat.id)}
                                className={`group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer text-[12.5px] transition ${
                                  selected
                                    ? 'bg-white/[0.09] text-white'
                                    : 'text-ag-secondary hover:bg-white/[0.04] hover:text-ag-text'
                                }`}
                              >
                                <span className="truncate flex-1">{chat.title}</span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      deleteSession(chat.id)
                                    }}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 text-ag-muted hover:text-red-400 transition"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                  {renderStatusDot(chat.id, chat.unreadDone, chat.hasError)}
                                </div>
                              </div>
                            )
                          })
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {/* Bottom: Settings pinned cleanly */}
      <div className="pt-2">
        <button
          onClick={() => setSettingsModalOpen(true)}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[10px] text-[13px] text-ag-secondary hover:bg-white/[0.06] hover:text-white transition"
        >
          <Settings className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navSettings')}</span>
        </button>
      </div>
    </aside>
  )
}
