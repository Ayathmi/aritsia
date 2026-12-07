import React, { useEffect, useState } from 'react'
import { Minus, Square, Copy, X, Globe, ChevronDown, Pencil } from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../store/useAppStore'

export const TitleBar: React.FC = () => {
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
  const [wsDropdownOpen, setWsDropdownOpen] = useState(false)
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

  return (
    <header
      className={`h-[34px] shrink-0 bg-ag-sidebar flex items-center justify-between select-none app-drag z-40 ${
        isMac ? 'pl-[78px] pr-3' : 'pl-3 pr-0'
      }`}
    >
      {/* Left: Minimal Antigravity brand & breadcrumb */}
      <div className="flex items-center gap-3 app-no-drag min-w-0">
        <div className="flex items-center gap-2">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <path
              d="M2 12C5 6 9 6 12 12C15 18 19 18 22 12"
              stroke="#ededf0"
              strokeWidth="2.1"
              strokeLinecap="round"
            />
            <path
              d="M2 12C5 18 9 18 12 12C15 6 19 6 22 12"
              stroke="#ededf0"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.55"
            />
          </svg>
          <span className="text-[12.5px] font-medium text-ag-text/90 tracking-wide">Aritsia</span>
        </div>

        {settings?.onboardingCompleted && activeWs && (
          <div className="relative flex items-center gap-1.5 text-[12px] text-ag-secondary pl-2 border-l border-white/[0.08]">
            <button
              onClick={() => {
                if (canSwitchWs && workspaces.length > 1) {
                  setWsDropdownOpen((v) => !v)
                } else {
                  openWorkspaceHome(activeWs.id)
                }
              }}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-white/[0.06] text-ag-secondary hover:text-white transition"
            >
              <span className="max-w-[160px] truncate">{activeWs.name}</span>
              {canSwitchWs && workspaces.length > 1 && (
                <ChevronDown className="w-3 h-3 opacity-60" />
              )}
            </button>

            {activeSession && (
              <>
                <span className="text-ag-muted">/</span>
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
                    className="px-1.5 py-0.5 rounded bg-ag-bg border border-white/25 text-[12px] text-white focus:outline-none w-[220px]"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setTitleDraft(activeSession.title)
                      setEditingTitle(true)
                    }}
                    title={t(locale, 'rename')}
                    className="group flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-white/[0.06] text-ag-text/90 hover:text-white transition"
                  >
                    <span className="max-w-[260px] truncate">{activeSession.title}</span>
                    <Pencil className="w-2.5 h-2.5 text-ag-muted opacity-0 group-hover:opacity-100 transition" />
                  </button>
                )}
              </>
            )}

            {wsDropdownOpen && canSwitchWs && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setWsDropdownOpen(false)}
                />
                <div className="absolute top-full left-2 mt-1.5 min-w-[200px] bg-ag-elevated border border-ag-borderStrong rounded-xl shadow-panel py-1.5 z-50">
                  {workspaces.map((ws) => (
                    <button
                      key={ws.id}
                      onClick={() => {
                        selectWorkspace(ws.id)
                        setWsDropdownOpen(false)
                      }}
                      className={`w-full text-left px-3 py-1.5 text-[12px] flex items-center justify-between hover:bg-white/[0.07] transition ${
                        ws.id === activeWs.id ? 'text-white font-medium' : 'text-ag-secondary'
                      }`}
                    >
                      <span className="truncate">{ws.name}</span>
                      {ws.id === activeWs.id && (
                        <span className="w-1.5 h-1.5 rounded-full bg-white" />
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Right: Subtle language switcher + Windows/Linux window controls (macOS uses native traffic lights) */}
      <div className="flex items-center h-full app-no-drag">
        <button
          onClick={() => setLocale(locale === 'zh_CN' ? 'en_US' : 'zh_CN')}
          className={`h-6 px-2 rounded-md hover:bg-white/[0.07] text-[11px] text-ag-secondary hover:text-white flex items-center gap-1 transition ${
            isMac ? '' : 'mr-1.5'
          }`}
          title="Switch Language / 切换语言"
        >
          <Globe className="w-3 h-3 opacity-75" />
          <span>{locale === 'zh_CN' ? '中文' : 'EN'}</span>
        </button>

        {!isMac && (
          <>
            <button
              onClick={() => window.aritsia.window.minimize()}
              className="h-full w-10 flex items-center justify-center text-ag-secondary hover:bg-white/[0.07] hover:text-white transition"
              aria-label="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => window.aritsia.window.maximizeToggle()}
              className="h-full w-10 flex items-center justify-center text-ag-secondary hover:bg-white/[0.07] hover:text-white transition"
              aria-label="Maximize"
            >
              {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
            </button>
            <button
              onClick={() => window.aritsia.window.close()}
              className="h-full w-10 flex items-center justify-center text-ag-secondary hover:bg-[#e53935] hover:text-white transition"
              aria-label="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </div>
    </header>
  )
}
