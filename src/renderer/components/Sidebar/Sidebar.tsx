import React, { useRef, useState } from 'react'
import {
  Plus,
  BarChart3,
  ListChecks,
  Ellipsis,
  FolderPlus,
  Settings,
  ChevronRight,
  ChevronDown,
  Folder,
  Trash2,
  Pencil
} from 'lucide-react'
import { AnchoredPopover } from '../ui/AnchoredPopover'
import type { Locale, Session } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import './sidebar.css'

interface SidebarProps {
  onNavigate?: () => void
}

function SessionActions({ title, locale, onRename, onDelete, className }: {
  title: string
  locale: Locale
  onRename: () => void
  onDelete: () => void
  className: string
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const label = locale === 'zh_CN' ? '会话操作' : 'Chat actions'
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className={`md-icon-button md-compact ${open ? '' : className}`}
        aria-haspopup="menu"
        aria-label={label + ' · ' + title}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis size={16} aria-hidden className="shrink-0" />
      </button>
      {open && (
        <AnchoredPopover
          anchorRef={anchor}
          role="menu"
          label={label}
          className="ag-menu-frame overflow-y-auto"
          width={192}
          onClose={() => setOpen(false)}
        >
          <div className="ag-menu-heading"><span className="truncate">{title}</span></div>
          <button
            type="button"
            role="menuitem"
            data-menu-row
            className="ag-menu-item"
            onClick={onRename}
          >
            <Pencil size={18} aria-hidden />
            {t(locale, 'rename')}
          </button>
          <button
            type="button"
            role="menuitem"
            data-menu-row
            className="ag-menu-item"
            onClick={() => { setOpen(false); onDelete() }}
          >
            <Trash2 size={18} aria-hidden className="text-ag-danger" />
            <span className="text-ag-danger">{t(locale, 'delete')}</span>
          </button>
        </AnchoredPopover>
      )}
    </>
  )
}

export const Sidebar: React.FC<SidebarProps> = ({ onNavigate }) => {
  const settings = useAppStore((s) => s.settings)
  const workspaces = useAppStore((s) => s.workspaces)
  const sessions = useAppStore((s) => s.sessions)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const mainView = useAppStore((s) => s.mainView)
  const activeTextTasks = useAppStore((s) => s.activeTextTasks)
  const activeImageTasks = useAppStore((s) => s.activeImageTasks)

  const openDraft = useAppStore((s) => s.openDraft)
  const selectSession = useAppStore((s) => s.selectSession)
  const renameSession = useAppStore((s) => s.renameSession)
  const deleteSession = useAppStore((s) => s.deleteSession)
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome)
  const openWorkspaceModal = useAppStore((s) => s.openWorkspaceModal)
  const setMainView = useAppStore((s) => s.setMainView)
  const showTasks = useAppStore(s => s.showTasks)
  const unattended = useAppStore(s => s.sessions.reduce((n, session) =>
    n + (session.agentTasks?.filter(t => t.status === 'waiting' || t.status === 'paused').length || 0), 0))
  const openSettingsView = useAppStore((s) => s.openSettingsView)

  const locale = settings?.locale ?? 'zh_CN'
  const isAndroid = window.aritsia.platform === 'android'
  const actionVisClass = isAndroid ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100'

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
          title={locale === 'zh_CN' ? '运行中' : 'Running'}
        />
      )
    }
    if (hasError) {
      return (
        <span
          className="size-2 rounded-full bg-ag-danger shrink-0"
          title={locale === 'zh_CN' ? '错误' : 'Error'}
        />
      )
    }
    if (unreadDone) {
      return (
        <span
          className="size-2 rounded-full bg-ag-accent shrink-0"
          title={locale === 'zh_CN' ? '已完成' : 'Completed'}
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
        className="ag-nav-row ag-session-row group"
      >
        {isRenaming ? (
          <input
            type="text"
            autoFocus
            aria-label={t(locale, 'rename')}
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
            className="md-field flex-1 min-w-0"
          />
        ) : (
          <>
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left self-stretch"
              aria-current={selected ? 'page' : undefined}
              title={sess.title}
              onClick={() => {
                selectSession(sess.id)
                onNavigate?.()
              }}
              onDoubleClick={() => startRename(sess)}
              onContextMenu={(e) => {
                e.preventDefault()
                startRename(sess)
              }}
            >
              {sess.title}
            </button>
            {renderStatusDot(sess.id, sess.unreadDone, sess.hasError)}
            <SessionActions
              title={sess.title}
              locale={locale}
              className={actionVisClass}
              onRename={() => startRename(sess)}
              onDelete={() => void deleteSession(sess.id)}
            />
          </>
        )}
      </div>
    )
  }

  return (
    <aside className="ag-nav shrink-0 bg-ag-sidebar flex flex-col h-full select-none">
      <div className="space-y-0.5 pb-2">
        <button
          onClick={() => {
            openDraft()
            onNavigate?.()
          }}
          className="ag-nav-item"
        >
          <Plus aria-hidden />
          <span>{t(locale, 'navNewChat')}</span>
        </button>

        <button className="ag-nav-item" onClick={() => { showTasks('list'); onNavigate?.() }}>
          <ListChecks aria-hidden />
          <span>{locale === 'zh_CN' ? '任务中心' : 'Tasks'}</span>
          {unattended > 0 && <span className="ml-auto text-ag-secondary">{unattended}</span>}
        </button>
        <button
          onClick={() => {
            setMainView('stats')
            onNavigate?.()
          }}
          aria-current={mainView === 'stats' ? 'page' : undefined}
          className="ag-nav-item"
        >
          <BarChart3 aria-hidden />
          <span>{t(locale, 'navStats')}</span>
        </button>

        <button
          onClick={() => {
            openWorkspaceModal(null)
            onNavigate?.()
          }}
          className="ag-nav-item"
        >
          <FolderPlus aria-hidden />
          <span>{t(locale, 'navNewWorkspace')}</span>
        </button>
      </div>

      <div className="ag-nav-projects space-y-1">
        <div className="px-4 py-2 text-xs font-medium text-ag-muted">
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

            return (
              <div key={ws.id} className="space-y-0.5">
                <div
                  onContextMenu={(e) => {
                    e.preventDefault()
                    openWorkspaceModal(ws)
                  }}
                  className="ag-nav-row group"
                >
                  <button
                    type="button"
                    onClick={() => toggleWorkspace(ws.id)}
                    aria-expanded={!isCollapsed}
                    aria-label={ws.name}
                    className="md-icon-button md-compact"
                  >
                    {isCollapsed ? (
                      <ChevronRight size={18} />
                    ) : (
                      <ChevronDown size={18} />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      openWorkspaceHome(ws.id)
                      onNavigate?.()
                    }}
                    className="flex-1 flex items-center gap-2 min-w-0 text-left self-stretch"
                    title={ws.primaryFolder}
                  >
                    <Folder size={18} className="shrink-0" />
                    <span className="font-medium truncate">{ws.name}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      openDraft(ws.id)
                      onNavigate?.()
                    }}
                    className={`md-icon-button md-compact ${actionVisClass}`}
                    title={t(locale, 'navNewChat')}
                  >
                    <Plus size={17} />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      openWorkspaceModal(ws)
                      onNavigate?.()
                    }}
                    className={`md-icon-button md-compact ${actionVisClass}`}
                    title={t(locale, 'editWorkspaceTitle')}
                  >
                    <Pencil size={16} />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="pl-5 space-y-0.5">
                    {wsSessions.length === 0 ? (
                      <div className="px-2.5 py-1 text-[11.5px] text-ag-muted">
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

      <div className="mt-2 pt-1.5 border-t border-ag-border">
        <button
          onClick={() => {
            openSettingsView()
            onNavigate?.()
          }}
          className="ag-nav-item"
        >
          <Settings aria-hidden />
          <span>{t(locale, 'navSettings')}</span>
        </button>
      </div>
    </aside>
  )
}
