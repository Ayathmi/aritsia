import React, { useState } from 'react'
import {
  Plus,
  BarChart3,
  FolderPlus,
  Settings,
  ChevronRight,
  ChevronDown,
  Folder,
  Trash2,
  Pencil
} from 'lucide-react'
import type { Session } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface SidebarProps {
  onNavigate?: () => void
}

export const Sidebar: React.FC<SidebarProps> = ({ onNavigate }) => {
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
  const renameSession = useAppStore((s) => s.renameSession)
  const deleteSession = useAppStore((s) => s.deleteSession)
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome)
  const openWorkspaceModal = useAppStore((s) => s.openWorkspaceModal)
  const setMainView = useAppStore((s) => s.setMainView)
  const openSettingsView = useAppStore((s) => s.openSettingsView)

  const locale = settings?.locale ?? 'zh_CN'
  const isAndroid = window.aritsia.platform === 'android'
  const actionVisClass = isAndroid ? 'opacity-75' : 'opacity-0 group-hover:opacity-100'

  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({})
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState<string>('')

  const toggleWorkspace = (id: string) => {
    setCollapsedWorkspaces((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const startRename = (sess: Session) => {
    setRenamingId(sess.id)
    setRenameDraft(sess.title)
  }

  const commitRename = async () => {
    if (!renamingId) return
    const targetId = renamingId
    const nextName = renameDraft.trim()
    setRenamingId(null)
    if (nextName) {
      await renameSession(targetId, nextName)
    }
  }

  const cancelRename = () => {
    setRenamingId(null)
    setRenameDraft('')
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
          className="ag-unread-dot w-2 h-2 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)] shrink-0"
          title="Completed"
        />
      )
    }
    return null
  }

  const renderSessionRow = (sess: Session) => {
    const selected = activeSessionId === sess.id && mainView === 'workspace'
    const isRenaming = renamingId === sess.id

    return (
      <div
        key={sess.id}
        onClick={() => {
          if (!isRenaming) {
            selectSession(sess.id)
            onNavigate?.()
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation()
          startRename(sess)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          startRename(sess)
        }}
        className={`group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition text-[12.5px] ${
          selected
            ? 'bg-white/[0.09] text-white'
            : 'text-ag-secondary hover:bg-white/[0.04] hover:text-ag-text'
        }`}
      >
        {isRenaming ? (
          <input
            type="text"
            autoFocus
            value={renameDraft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void commitRename()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                cancelRename()
              }
            }}
            className="flex-1 min-w-0 px-1.5 py-0.5 rounded-md bg-ag-bg border border-white/25 text-[12px] text-white focus:outline-none"
          />
        ) : (
          <span className="truncate flex-1" title={sess.title}>
            {sess.title}
          </span>
        )}

        {!isRenaming && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                startRename(sess)
              }}
              className={`${actionVisClass} p-0.5 text-ag-muted hover:text-white transition`}
              title={t(locale, 'rename')}
            >
              <Pencil className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                deleteSession(sess.id)
              }}
              className={`${actionVisClass} p-0.5 text-ag-muted hover:text-red-400 transition`}
              title={t(locale, 'delete')}
            >
              <Trash2 className="w-3 h-3" />
            </button>
            {renderStatusDot(sess.id, sess.unreadDone, sess.hasError)}
          </div>
        )}
      </div>
    )
  }

  return (
    <aside className="w-[244px] shrink-0 bg-ag-sidebar flex flex-col h-full select-none px-2 pb-2 pt-1">
      {/* Top Primary Actions (Item #13: Flows removed — Sessions only!) */}
      <div className="space-y-1 pb-3">
        <button
          onClick={() => {
            void createSession('chat')
            onNavigate?.()
          }}
          className="ag-new-chat-btn w-full flex items-center gap-2.5 px-3 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-[13px] text-white/95 font-normal transition"
        >
          <Plus className="w-3.5 h-3.5 text-ag-secondary" />
          <span>{t(locale, 'navNewChat')}</span>
        </button>

        <button
          onClick={() => {
            setMainView('stats')
            onNavigate?.()
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-[13px] transition ${
            mainView === 'stats'
              ? 'bg-white/[0.1] text-white font-medium'
              : 'text-ag-secondary hover:bg-white/[0.05] hover:text-white'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navStats')}</span>
        </button>

        <button
          onClick={() => {
            openWorkspaceModal(null)
            onNavigate?.()
          }}
          className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-[13px] text-ag-secondary hover:bg-white/[0.05] hover:text-white transition"
        >
          <FolderPlus className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navNewWorkspace')}</span>
        </button>
      </div>

      {/* Flat Workspaces & Sessions list — NO nested rounded-box containers (Items #2 & #13) */}
      <div className="flex-1 overflow-y-auto no-scrollbar px-0.5 space-y-2">
        <div className="px-2 pt-1 text-[11px] font-medium text-ag-muted">
          {t(locale, 'workspacesHeading')}
        </div>

        {workspaces.length === 0 ? (
          <div className="px-2.5 py-3 text-[12px] text-ag-muted">
            {t(locale, 'noWorkspacesSidebar')}
          </div>
        ) : (
          workspaces.map((ws) => {
            const isCollapsed = Boolean(collapsedWorkspaces[ws.id])
            const wsSessions = sessions.filter((s) => s.workspaceId === ws.id)
            const isWsHomeActive =
              activeWorkspaceId === ws.id && !activeSessionId && mainView === 'workspace'

            return (
              <div key={ws.id} className="space-y-0.5">
                {/* Flat Workspace header row */}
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
                    onClick={() => {
                      openWorkspaceHome(ws.id)
                      onNavigate?.()
                    }}
                    className="flex-1 flex items-center gap-1.5 min-w-0 text-left"
                    title={ws.primaryFolder}
                  >
                    <Folder className="w-3.5 h-3.5 shrink-0 text-ag-secondary" />
                    <span className="text-[13px] font-medium truncate">{ws.name}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      void createSession('chat', ws.id)
                      onNavigate?.()
                    }}
                    className={`p-1 rounded-md text-ag-muted ${actionVisClass} hover:bg-white/[0.1] hover:text-white transition shrink-0`}
                    title={t(locale, 'navNewChat')}
                  >
                    <Plus className="w-3 h-3" />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      openWorkspaceModal(ws)
                      onNavigate?.()
                    }}
                    className={`p-1 rounded-md text-ag-muted ${actionVisClass} hover:bg-white/[0.1] hover:text-white transition shrink-0`}
                    title={t(locale, 'editWorkspaceTitle')}
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="pl-4 space-y-0.5">
                    {wsSessions.length === 0 ? (
                      <div className="px-2.5 py-1 text-[11.5px] text-ag-muted/70">
                        {t(locale, 'noChats')}
                      </div>
                    ) : (
                      wsSessions.map((sess) => renderSessionRow(sess))
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {/* Bottom: Settings */}
      <div className="pt-2">
        <button
          onClick={() => {
            openSettingsView()
            onNavigate?.()
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] text-ag-secondary hover:bg-white/[0.06] hover:text-white transition"
        >
          <Settings className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navSettings')}</span>
        </button>
      </div>
    </aside>
  )
}
