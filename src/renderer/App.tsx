import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AttachmentItem } from '@shared/types'
import { isSupportedArtFile } from '@shared/models'
import { onNativeEvent } from '@core/native-protocol'
import { useAppStore } from './store/useAppStore'
import { TitleBar } from './components/TitleBar'
import { SplashPage } from './components/Onboarding/SplashPage'
import { SetupWizard } from './components/Onboarding/SetupWizard'
import { FormalWelcome } from './components/Onboarding/FormalWelcome'
import { Sidebar } from './components/Sidebar/Sidebar'
import { WorkspaceEmpty } from './components/Workspace/WorkspaceEmpty'
import { WorkspaceModal } from './components/Workspace/WorkspaceModal'
import { ConversationView } from './components/Chat/ConversationView'
import { StatsView } from './components/Stats/StatsView'
import { SettingsView } from './components/Settings/SettingsView'
import { OpenedJsonDialog } from './components/Settings/OpenedJsonDialog'
import { TraceViewer } from './components/Trace/TraceViewer'
import { WorkflowEditorView } from './components/Workflow/WorkflowEditorView'
import { dispatchAndroidBack, registerBackHandler } from './utils/back-navigation'

type OnboardingStep = 'splash' | 'wizard' | 'welcome'

export const App: React.FC = () => {
  const initialized = useAppStore((s) => s.initialized)
  const settings = useAppStore((s) => s.settings)
  const workspaces = useAppStore((s) => s.workspaces)
  const sessions = useAppStore((s) => s.sessions)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const mainView = useAppStore((s) => s.mainView)
  const toastMessage = useAppStore((s) => s.toastMessage)

  const bootstrap = useAppStore((s) => s.bootstrap)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const handleTextEvent = useAppStore((s) => s.handleTextEvent)
  const handleImageEvent = useAppStore((s) => s.handleImageEvent)
  const openSettingsView = useAppStore((s) => s.openSettingsView)
  const closeSettingsView = useAppStore((s) => s.closeSettingsView)
  const closeTraceView = useAppStore((s) => s.closeTraceView)
  const closeWorkflowEditor = useAppStore((s) => s.closeWorkflowEditor)
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome)
  const selectSession = useAppStore((s) => s.selectSession)
  const setActiveSubAgent = useAppStore((s) => s.setActiveSubAgent)
  const setMainView = useAppStore((s) => s.setMainView)
  const addAttachments = useAppStore((s) => s.addAttachments)
  const showToast = useAppStore((s) => s.showToast)
  const markActiveTasksInterrupted = useAppStore((s) => s.markActiveTasksInterrupted)

  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>('splash')
  const [openedJsonPaths, setOpenedJsonPaths] = useState<string[]>([])
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null)
  const drawerSwipeStartRef = useRef<{ x: number; y: number } | null>(null)
  const androidTheme = useRef<boolean | undefined>(undefined)

  const isAndroid = window.aritsia.platform === 'android'

  // Follow system light/dark theme automatically on Windows, macOS, Linux, and Android
  useLayoutEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      const isDark = settings?.themeMode === 'dark' ||
        (settings?.themeMode !== 'light' && (androidTheme.current ?? query?.matches ?? true))
      const root = document.documentElement
      root.classList.toggle('dark', isDark)
      root.classList.toggle('light', !isDark)
    }

    const offNativeTheme = isAndroid
      ? onNativeEvent<{ theme?: string }>('native:theme', (payload) => {
          if (payload?.theme !== 'light' && payload?.theme !== 'dark') return
          androidTheme.current = payload.theme === 'dark'
          applyTheme()
        })
      : () => {}
    applyTheme()
    if (query?.addEventListener) query.addEventListener('change', applyTheme)
    else query?.addListener(applyTheme)
    return () => {
      if (query?.removeEventListener) query.removeEventListener('change', applyTheme)
      else query?.removeListener(applyTheme)
      offNativeTheme()
    }
  }, [isAndroid, settings?.themeMode])

  useEffect(() => {
    void bootstrap()
    const offText = window.aritsia.openai.onTextEvent(handleTextEvent)
    const offImg = window.aritsia.openai.onImageEvent(handleImageEvent)
    const offTray = window.aritsia.window.onTrayNavigate((target) => {
      if (target.kind === 'settings') {
        openSettingsView()
      } else if (target.kind === 'agent') {
        selectSession(target.sessionId)
        setActiveSubAgent(target.sessionId, target.agentId)
        setMainView('workspace')
      }
    })
    const offShared = window.aritsia.window.onSharedFiles
      ? window.aritsia.window.onSharedFiles(async (paths) => {
          const valid = (paths || []).filter((p) => p && isSupportedArtFile(p))
          if (valid.length === 0) return
          try {
            const inspected: AttachmentItem[] = []
            for (const p of valid) {
              inspected.push(await window.aritsia.art.inspectFile(p))
            }
            if (inspected.length > 0) {
              addAttachments(inspected)
              setMainView('workspace')
              const loc = useAppStore.getState().settings?.locale ?? 'zh_CN'
              showToast(
                loc === 'zh_CN'
                  ? `已从系统分享导入 ${inspected.length} 个文件`
                  : `Imported ${inspected.length} shared file(s)`
              )
            }
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err))
          }
        })
      : () => {}
    const offOpenedJson = window.aritsia.window.onOpenJson?.((paths) => {
      setOpenedJsonPaths((current) => [...current, ...paths])
    })
    const onBeforeUnload = () => {
      void markActiveTasksInterrupted()
    }
    window.addEventListener('beforeunload', onBeforeUnload)

    // Keep focused inputs scrolled visibly above Android soft keyboard (IME)
    const onFocusIn = (e: FocusEvent) => {
      if (!isAndroid) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) {
        setTimeout(() => {
          target.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }, 200)
      }
    }
    window.addEventListener('focusin', onFocusIn)

    return () => {
      offText()
      offImg()
      offTray()
      offShared()
      offOpenedJson?.()
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('focusin', onFocusIn)
    }
  }, [
    bootstrap,
    handleTextEvent,
    handleImageEvent,
    openSettingsView,
    selectSession,
    setActiveSubAgent,
    setMainView,
    addAttachments,
    showToast,
    markActiveTasksInterrupted,
    isAndroid
  ])

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) || null
  const activeSession = sessions.find((s) => s.id === activeSessionId) || null

  const showMobileMenuButton =
    Boolean(initialized && settings?.onboardingCompleted) &&
    mainView !== 'settings' &&
    mainView !== 'trace' &&
    mainView !== 'workflow_editor'

  // Expose JS back-navigation dispatcher for Android hardware/gesture back button (Item #36)
  useEffect(() => {
    const win = window as unknown as { __aritsiaHandleAndroidBack?: () => boolean }
    win.__aritsiaHandleAndroidBack = dispatchAndroidBack
    return () => {
      if (win.__aritsiaHandleAndroidBack === dispatchAndroidBack) {
        delete win.__aritsiaHandleAndroidBack
      }
    }
  }, [])

  // Root-level fallback back handler (lowest priority — modals & subviews register above this)
  useEffect(() => {
    return registerBackHandler(() => {
      if (mobileSidebarOpen) {
        setMobileSidebarOpen(false)
        return true
      }
      const st = useAppStore.getState()
      if (st.workspaceModalOpen) {
        st.closeWorkspaceModal()
        return true
      }
      if (st.mainView === 'workflow_editor') {
        closeWorkflowEditor()
        return true
      }
      if (st.mainView === 'trace') {
        closeTraceView()
        return true
      }
      if (st.mainView === 'settings') {
        closeSettingsView()
        return true
      }
      if (st.mainView === 'stats') {
        setMainView('workspace')
        return true
      }
      if (st.activeSessionId && st.activeWorkspaceId) {
        openWorkspaceHome(st.activeWorkspaceId)
        return true
      }
      return false
    }, true)
  }, [mobileSidebarOpen, closeWorkflowEditor, closeTraceView, closeSettingsView, setMainView, openWorkspaceHome])

  // Swipe right anywhere in main content body (excluding TitleBar & Composer/inputs/scrollable elements) to open Sidebar
  const handleWorkspaceTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (mobileSidebarOpen || e.touches.length !== 1 || window.innerWidth >= 768) {
      swipeStartRef.current = null
      return
    }
    const target = e.target as HTMLElement | null
    if (
      target &&
      target.closest(
        '[data-no-sidebar-swipe="true"], textarea, input, select, canvas, pre, table, [role="slider"]'
      )
    ) {
      swipeStartRef.current = null
      return
    }
    swipeStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }

  const handleWorkspaceTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current
    if (!start || e.touches.length !== 1) return
    const dx = e.touches[0].clientX - start.x
    const dy = e.touches[0].clientY - start.y
    if (Math.abs(dy) > 36 && Math.abs(dy) > Math.abs(dx)) {
      swipeStartRef.current = null
      return
    }
    if (dx > 56 && Math.abs(dx) > Math.abs(dy) * 1.55) {
      swipeStartRef.current = null
      setMobileSidebarOpen(true)
    }
  }

  const handleWorkspaceTouchEnd = () => {
    swipeStartRef.current = null
  }

  const handleDrawerTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!mobileSidebarOpen || e.touches.length !== 1) return
    drawerSwipeStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }

  const handleDrawerTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = drawerSwipeStartRef.current
    if (!start || e.touches.length !== 1) return
    const dx = e.touches[0].clientX - start.x
    const dy = e.touches[0].clientY - start.y
    if (dx < -48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      drawerSwipeStartRef.current = null
      setMobileSidebarOpen(false)
    }
  }

  const handleDrawerTouchEnd = () => {
    drawerSwipeStartRef.current = null
  }

  return (
    /* Outer Antigravity shell wrapping inset large-radius inner stages + full-screen Android insets */
    <div
      style={{
        paddingBottom: isAndroid ? 'var(--aritsia-inset-bottom, 0px)' : undefined,
        paddingLeft: isAndroid ? 'var(--aritsia-inset-left, 0px)' : undefined,
        paddingRight: isAndroid ? 'var(--aritsia-inset-right, 0px)' : undefined
      }}
      className={`h-full w-full flex flex-col bg-ag-sidebar text-ag-text overflow-hidden ${
        isAndroid ? '' : 'border border-white/[0.08]'
      }`}
    >
      <TitleBar
        showMenuButton={showMobileMenuButton}
        onToggleMenu={() => setMobileSidebarOpen((v) => !v)}
      />

      {!initialized || !settings ? (
        <div className="flex-1 p-2 pt-0 flex min-h-0">
          <div className="flex-1 rounded-[16px] bg-ag-bg border border-white/[0.07] flex items-center justify-center">
            <div className="w-7 h-7 rounded-full border-2 border-white/15 border-t-white animate-spin" />
          </div>
        </div>
      ) : !settings.onboardingCompleted ? (
        <div className="flex-1 p-2 pt-0 flex min-h-0">
          <div className="flex-1 rounded-[16px] bg-ag-bg border border-white/[0.07] flex flex-col overflow-hidden min-h-0">
            {onboardingStep === 'splash' ? (
              <SplashPage onNext={() => setOnboardingStep('wizard')} />
            ) : onboardingStep === 'wizard' ? (
              <SetupWizard
                onBack={() => setOnboardingStep('splash')}
                onComplete={() => setOnboardingStep('welcome')}
              />
            ) : (
              <FormalWelcome
                onEnter={async () => {
                  await updateSettings({ onboardingCompleted: true })
                }}
              />
            )}
          </div>
        </div>
      ) : mainView === 'workflow_editor' ? (
        /* Full-Screen Visual Workflow Node Editor (Items #6 & #7) */
        <div className="flex-1 flex min-w-0 min-h-0 w-full overflow-hidden bg-ag-bg">
          <WorkflowEditorView />
        </div>
      ) : mainView === 'settings' ? (
        /* Full-Screen Settings View with Top-Left Back Button */
        <div className="flex-1 flex min-h-0 overflow-hidden bg-ag-bg">
          <SettingsView />
        </div>
      ) : mainView === 'trace' && activeSession ? (
        /* Full-Screen Trajectory Trace Page strictly bounded inside the window */
        <div className="flex-1 flex min-w-0 min-h-0 w-full overflow-hidden bg-ag-bg">
          <TraceViewer session={activeSession} />
        </div>
      ) : (
        <div
          onTouchStart={handleWorkspaceTouchStart}
          onTouchMove={handleWorkspaceTouchMove}
          onTouchEnd={handleWorkspaceTouchEnd}
          className="flex-1 flex min-h-0 overflow-hidden bg-ag-sidebar relative"
        >
          {/* Desktop & Tablet (>=768px): fixed left sidebar */}
          <div className="hidden md:flex h-full shrink-0">
            <Sidebar />
          </div>

          {/* Mobile Phone (<768px): animated slide-over sidebar drawer (open via button or right-swipe) */}
          <div
            className={`fixed inset-0 z-50 flex md:hidden transition-opacity duration-250 ease-out ${
              mobileSidebarOpen
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-0 pointer-events-none'
            }`}
            aria-hidden={!mobileSidebarOpen}
          >
            <div
              className="fixed inset-0 bg-black/55 backdrop-blur-[1px]"
              onClick={() => setMobileSidebarOpen(false)}
            />
            <div
              onTouchStart={handleDrawerTouchStart}
              onTouchMove={handleDrawerTouchMove}
              onTouchEnd={handleDrawerTouchEnd}
              style={{
                paddingTop: isAndroid ? 'var(--aritsia-inset-top, 0px)' : undefined,
                paddingBottom: isAndroid ? 'var(--aritsia-inset-bottom, 0px)' : undefined
              }}
              className={`relative z-10 h-full bg-ag-sidebar border-r border-white/[0.08] shadow-panel transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full'
              }`}
            >
              <Sidebar onNavigate={() => setMobileSidebarOpen(false)} />
            </div>
          </div>

          <div className="flex-1 flex min-w-0 min-h-0 px-1.5 pb-1.5 md:pr-2 md:pb-2 pt-0.5 md:pl-0.5">
            <main className="flex-1 flex flex-col min-w-0 min-h-0 rounded-[16px] bg-ag-bg border border-white/[0.08] overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
              {mainView === 'stats' ? (
                <StatsView />
              ) : activeWorkspace && activeSession ? (
                <ConversationView workspace={activeWorkspace} session={activeSession} />
              ) : (
                <WorkspaceEmpty />
              )}
            </main>
          </div>
        </div>
      )}

      {/* Global Modals */}
      <WorkspaceModal />
      {openedJsonPaths[0] && (
        <OpenedJsonDialog
          key={openedJsonPaths[0]}
          path={openedJsonPaths[0]}
          locale={settings?.locale ?? 'zh_CN'}
          onClose={() => {
            void window.aritsia.security?.releaseOpenedJson?.(openedJsonPaths[0]).catch(() => {})
            setOpenedJsonPaths((current) => current.slice(1))
          }}
        />
      )}

      {/* Clean single-layer toast (Item #2) */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-[60] px-3.5 py-2 rounded-xl bg-[#18181d] border border-white/[0.12] shadow-panel animate-ag-fade-up max-w-[420px] text-[12.5px] text-white">
          {toastMessage}
        </div>
      )}
    </div>
  )
}
