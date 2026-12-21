import React, { useEffect, useState } from 'react'
import { Minus, Square, Copy, X, Globe, Folder, Pencil, Menu, PanelLeft } from 'lucide-react'
import { MenuSelect } from './ui/MenuSelect'
import { t } from '@shared/i18n'
import { useAppStore } from '../store/useAppStore'

interface TitleBarProps {
  showMenuButton?: boolean
  onToggleMenu?: () => void
}

export const TitleBar: React.FC<TitleBarProps> = ({ showMenuButton = false, onToggleMenu }) => {
  const settings = useAppStore((s) => s.settings)
  const workspaces = useAppStore((s) => s.workspaces)
  const sessions = useAppStore((s) => s.sessions)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const selectWorkspace = useAppStore((s) => s.selectWorkspace)
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome)
  const renameSession = useAppStore((s) => s.renameSession)
  const setLocale = useAppStore((s) => s.setLocale)

  const [isMaximized, setIsMaximized] = useState(false)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')

  useEffect(() => {
    window.aritsia.window.isMaximized().then(setIsMaximized).catch(() => {})
    return window.aritsia.window.onMaximizedChanged(setIsMaximized)
  }, [])

  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId)
  const activeSession = sessions.find((s) => s.id === activeSessionId)
  const canSwitchWs = !activeSession || !activeSession.started
  const locale = settings?.locale ?? 'zh_CN'
  const isMac = window.aritsia.platform === 'darwin'
  const isAndroid = window.aritsia.platform === 'android'

  return (
    <header
      style={{
        paddingTop: isAndroid ? 'var(--aritsia-inset-top, 0px)' : undefined
      }}
      className={`ag-titlebar shrink-0 bg-ag-sidebar select-none z-40 ${isAndroid ? '' : 'app-drag'} ${
        isAndroid
          ? 'px-2.5'
          : isMac
            ? 'pl-[78px] pr-3'
            : 'pl-3 pr-0'
      }`}
    >
      {/* Strict 3-Zone Non-Crowding Header: Left (Brand/Menu) | Center (Workspace/Session) | Right (Lang/Controls) */}
      <div
        className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 ${
          isAndroid ? 'h-[48px]' : 'h-[40px]'
        }`}
      >
        {/* Left Zone: strictly non-wrapping */}
        <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
          {showMenuButton && onToggleMenu && (
            <button
              type="button"
              onClick={onToggleMenu}
              aria-label={locale === 'zh_CN' ? '切换侧栏' : 'Toggle sidebar'}
              className="app-no-drag ag-sidebar-toggle p-1.5 -ml-1 rounded-full text-ag-secondary hover:text-ag-text hover:bg-ag-hover transition shrink-0"
            >
              <Menu className="size-5 md:hidden" />
              <PanelLeft className="hidden size-4 md:block" />
            </button>
          )}
          <div className="flex items-center gap-1.5 shrink-0">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" className="text-ag-accent shrink-0">
              <path
                d="M2 12C5 6 9 6 12 12C15 18 19 18 22 12"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
              <path
                d="M2 12C5 18 9 18 12 12C15 6 19 6 22 12"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                opacity="0.55"
              />
            </svg>
            <span className="hidden min-[430px]:inline text-[14px] font-medium text-ag-text whitespace-nowrap">
              Aritsia
            </span>
          </div>
        </div>

        {/* Center Zone: compresses/truncates strictly within its own column */}
        <div className="min-w-0 flex items-center justify-start overflow-hidden">
          {showMenuButton && activeWs && (
            <div className="relative flex items-center gap-1 text-[12px] text-ag-secondary pl-2 border-l border-ag-borderStrong min-w-0 max-w-full">
              {canSwitchWs && workspaces.length > 1 ? (
                <div className="app-no-drag min-w-0 max-w-[44%] sm:max-w-[180px]">
                  <MenuSelect
                    compact
                    width={280}
                    label={t(locale, 'workspaceFilesTitle')}
                    value={activeWs.id}
                    onChange={selectWorkspace}
                    options={workspaces.map((ws) => ({
                      value: ws.id,
                      label: ws.name,
                      detail: ws.primaryFolder,
                      icon: <Folder size={15} aria-hidden />
                    }))}
                  />
                </div>
              ) : (
                <button
                  onClick={() => openWorkspaceHome(activeWs.id)}
                  className="app-no-drag truncate px-1.5 py-0.5 rounded hover:bg-ag-hover text-ag-secondary hover:text-ag-text transition min-w-0 max-w-[44%] sm:max-w-[180px]"
                >
                  {activeWs.name}
                </button>
              )}

              {activeSession && (
                <>
                  <span className="text-ag-muted shrink-0">/</span>
                  {editingTitle ? (
                    <input
                      type="text"
                      autoFocus
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onBlur={async () => {
                        const next = titleDraft.trim()
                        setEditingTitle(false)
                        if (next) await renameSession(activeSession.id, next)
                      }}
                      onKeyDown={async (e) => {
                        if (e.key === 'Enter') {
                          const next = titleDraft.trim()
                          setEditingTitle(false)
                          if (next) await renameSession(activeSession.id, next)
                        } else if (e.key === 'Escape') {
                          setEditingTitle(false)
                        }
                      }}
                      className="app-no-drag px-1.5 py-0.5 rounded bg-ag-bg border border-ag-borderStrong text-[12px] text-ag-text focus:outline-none min-w-0 flex-1 max-w-[220px]"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(activeSession.title)
                        setEditingTitle(true)
                      }}
                      title={t(locale, 'rename')}
                      className="app-no-drag group flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-ag-hover text-ag-text/90 hover:text-ag-text transition min-w-0 flex-1"
                    >
                      <span className="truncate">{activeSession.title}</span>
                      <Pencil className="w-2.5 h-2.5 text-ag-muted opacity-0 group-hover:opacity-100 transition shrink-0 hidden sm:block" />
                    </button>
                  )}
                </>
              )}

            </div>
          )}
        </div>

        {/* Right Zone: Language switcher + Windows/Linux window controls — strictly non-wrapping */}
        <div className="flex items-center h-full shrink-0 whitespace-nowrap">
          <button
            onClick={() => setLocale(locale === 'zh_CN' ? 'en_US' : 'zh_CN')}
            className={`app-no-drag h-7 px-2 rounded-md hover:bg-ag-hover text-[11px] text-ag-secondary hover:text-ag-text flex items-center gap-1 transition whitespace-nowrap shrink-0 ${
              isMac || isAndroid ? '' : 'mr-1.5'
            }`}
            title="Switch Language / 切换语言"
          >
            <Globe className="w-3 h-3 opacity-75 shrink-0" />
            <span className="whitespace-nowrap">{locale === 'zh_CN' ? '中文' : 'EN'}</span>
          </button>

          {!isMac && !isAndroid && (
            <>
              <button
                onClick={() => window.aritsia.window.minimize()}
                className="app-no-drag h-full w-10 flex items-center justify-center text-ag-secondary hover:bg-ag-hover hover:text-ag-text transition shrink-0"
                aria-label="Minimize"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => window.aritsia.window.maximizeToggle()}
                className="app-no-drag h-full w-10 flex items-center justify-center text-ag-secondary hover:bg-ag-hover hover:text-ag-text transition shrink-0"
                aria-label="Maximize"
              >
                {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
              </button>
              <button
                onClick={() => window.aritsia.window.close()}
                className="app-no-drag ag-window-close h-full w-10 flex items-center justify-center text-ag-secondary transition shrink-0"
                aria-label="Close"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  )
}
