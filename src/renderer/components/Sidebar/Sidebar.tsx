import React, { useRef, useState } from 'react'
import {
  Plus,
  BarChart3,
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
        className={`ag-menu-tool size-6 ${open ? 'text-ag-text' : className}`}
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
            <Pencil size={15} aria-hidden />
            {t(locale, 'rename')}
          </button>
          <button
            type="button"
            role="menuitem"
            data-menu-row
            className="ag-menu-item"
            onClick={() => { setOpen(false); onDelete() }}
          >
            <Trash2 size={15} aria-hidden className="text-ag-danger" />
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
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const mainView = useAppStore((s) => s.mainView)
  const activeTextTasks = useAppStore((s) => s.activeTextTasks)
  const activeImageTasks = useAppStore((s) => s.activeImageTasks)

  const openDraft = useAppStore((s) => s.openDraft)
  const isDraft = mainView === 'workspace' && !activeSessionId && !!activeWorkspaceId
  const selectSession = useAppStore((s) => s.selectSession)
  const renameSession = useAppStore((s) => s.renameSession)
  const deleteSession = useAppStore((s) => s.deleteSession)
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome)
  const openWorkspaceModal = useAppStore((s) => s.openWorkspaceModal)
  const setMainView = useAppStore((s) => s.setMainView)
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
        className={`group flex items-center gap-1 rounded-lg pl-2.5 pr-1 text-[13px] transition ${
          selected ? 'bg-ag-active text-ag-text' : 'text-ag-secondary hover:bg-ag-hover hover:text-ag-text'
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
            className="flex-1 min-w-0 px-1.5 py-1 rounded-md bg-ag-bg border border-ag-borderStrong text-ag-text focus:outline-ag-accent"
          />
        ) : (
          <>
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left min-h-8 [@media(pointer:coarse)]:min-h-11"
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
    <aside className="ag-nav w-[256px] shrink-0 bg-ag-sidebar flex flex-col h-full select-none px-2 pb-2 pt-1">
      <div className="space-y-0.5 pb-2">
        <button
          onClick={() => {
            openDraft()
            onNavigate?.()
          }}
          aria-current={isDraft ? 'page' : undefined}
          className="ag-new-chat ag-menu-item !px-3 font-medium"
        >
          <Plus size={16} />
          <span>{t(locale, isDraft ? 'draftLabel' : 'navNewChat')}</span>
        </button>

        <button
          onClick={() => {
            setMainView('stats')
            onNavigate?.()
          }}
          aria-current={mainView === 'stats' ? 'page' : undefined}
          data-selected={mainView === 'stats' || undefined}
          className="ag-menu-item !px-3"
        >
          <BarChart3 className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navStats')}</span>
        </button>

        <button
          onClick={() => {
            openWorkspaceModal(null)
            onNavigate?.()
          }}
          className="ag-menu-item !px-3"
        >
          <FolderPlus className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navNewWorkspace')}</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto overscroll-contain px-0.5 space-y-1">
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
              activeWorkspaceId === ws.id && mainView === 'workspace'

            return (
              <div key={ws.id} className="space-y-0.5">
                {/* Flat Workspace header row */}
                <div
                  onContextMenu={(e) => {
                    e.preventDefault()
                    openWorkspaceModal(ws)
                  }}
                  className={`group flex items-center gap-1 pl-1 pr-0.5 min-h-8 rounded-lg transition ${
                    isWsHomeActive
                      ? 'bg-ag-active text-ag-text'
                      : 'text-ag-text hover:bg-ag-hover'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleWorkspace(ws.id)}
                    aria-expanded={!isCollapsed}
                    aria-label={ws.name}
                    className="ag-menu-tool size-6 !p-0 shrink-0"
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
                    aria-current={isWsHomeActive ? 'page' : undefined}
                    className="flex-1 flex items-center gap-1.5 min-w-0 text-left min-h-8 [@media(pointer:coarse)]:min-h-11"
                    title={ws.primaryFolder}
                  >
                    <Folder className="w-3.5 h-3.5 shrink-0 text-ag-secondary" />
                    <span className="text-[13px] font-medium truncate">{ws.name}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      openDraft(ws.id)
                      onNavigate?.()
                    }}
                    className={`ag-menu-tool size-6 !p-0 shrink-0 ${actionVisClass}`}
                    title={t(locale, 'navNewChat')}
                  >
                    <Plus className="size-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      openWorkspaceModal(ws)
                      onNavigate?.()
                    }}
                    className={`ag-menu-tool size-6 !p-0 shrink-0 ${actionVisClass}`}
                    title={t(locale, 'editWorkspaceTitle')}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="pl-4 space-y-0.5">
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
          className="ag-menu-item !px-3"
        >
          <Settings className="w-3.5 h-3.5 opacity-80" />
          <span>{t(locale, 'navSettings')}</span>
        </button>
      </div>
    </aside>
  )
}
