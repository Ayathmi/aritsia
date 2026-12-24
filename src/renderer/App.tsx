import { TaskCenter } from './components/Tasks/TaskCenter'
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
  const [sidebarVisible, setSidebarVisible] = useState(true)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null)
  const drawerSwipeStartRef = useRef<{ x: number; y: number } | null>(null)
  const androidTheme = useRef<boolean | undefined>(undefined)

  const isAndroid = window.aritsia.platform === 'android'

  const [drawerLayout, setDrawerLayout] = useState(() => window.innerWidth < 768 || (isAndroid && window.innerHeight <= 440))
  useLayoutEffect(() => {
    const layout = window.matchMedia(isAndroid ? '(max-width: 767px), (max-height: 440px)' : '(max-width: 767px)')
    const update = () => {
      setDrawerLayout(layout.matches)
      if (!layout.matches) setMobileSidebarOpen(false)
    }
    update()
    layout.addEventListener('change', update)
    return () => layout.removeEventListener('change', update)
  }, [isAndroid])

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
    const ready = bootstrap()
    const offText = window.aritsia.openai.onTextEvent(handleTextEvent)
    const offImg = window.aritsia.openai.onImageEvent(handleImageEvent)
    const offTray = window.aritsia.window.onTrayNavigate(async (target) => {
      // Cold-start notification taps need the saved sessions to be loaded first.
      await ready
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

  const showNavigation =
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
      if (st.taskCenter) {
        st.showTasks(null)
        return true
      }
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
    if (mobileSidebarOpen || e.touches.length !== 1 || !drawerLayout) {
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
    <div
      style={{
        paddingBottom: isAndroid ? 'var(--aritsia-inset-bottom, 0px)' : undefined,
        paddingLeft: isAndroid ? 'var(--aritsia-inset-left, 0px)' : undefined,
        paddingRight: isAndroid ? 'var(--aritsia-inset-right, 0px)' : undefined
      }}
      className="h-full w-full flex flex-col bg-ag-sidebar text-ag-text overflow-hidden"
    >
      <TitleBar
        showMenuButton={showNavigation}
        onToggleMenu={() => {
          if (drawerLayout) setMobileSidebarOpen((open) => !open)
          else setSidebarVisible((visible) => !visible)
        }}
      />

      {!initialized || !settings ? (
        <div className="flex-1 flex items-center justify-center bg-ag-bg">
          <div className="size-7 rounded-full border-2 border-ag-borderStrong border-t-ag-accent animate-spin" />
        </div>
      ) : !settings.onboardingCompleted ? (
        <div className="flex-1 flex flex-col overflow-hidden min-h-0 bg-ag-bg">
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
      ) : mainView === 'workflow_editor' ? (
        <WorkflowEditorView />
      ) : mainView === 'settings' ? (
        <SettingsView />
      ) : mainView === 'trace' && activeSession ? (
        <TraceViewer session={activeSession} />
      ) : (
        <div
          onTouchStart={handleWorkspaceTouchStart}
          onTouchMove={handleWorkspaceTouchMove}
          onTouchEnd={handleWorkspaceTouchEnd}
          className="flex-1 flex min-h-0 overflow-hidden bg-ag-sidebar relative"
        >
          <div className={!drawerLayout && sidebarVisible ? 'flex h-full shrink-0' : 'hidden'}>
            <Sidebar />
          </div>

          <div
            className={`fixed inset-0 z-50 ${drawerLayout ? 'flex' : 'hidden'} transition-opacity duration-250 ease-out ${
              mobileSidebarOpen
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-0 pointer-events-none'
            }`}
            aria-hidden={!mobileSidebarOpen}
            inert={!mobileSidebarOpen}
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
              className={`ag-drawer relative z-10 h-full bg-ag-sidebar shadow-panel transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full'
              }`}
            >
              <Sidebar onNavigate={() => setMobileSidebarOpen(false)} />
            </div>
          </div>

          <main className="ag-workspace flex-1 flex flex-col min-w-0 min-h-0 bg-ag-bg overflow-hidden">
            {mainView === 'stats' ? (
              <StatsView />
            ) : activeWorkspace && activeSession ? (
              <ConversationView workspace={activeWorkspace} session={activeSession} />
            ) : (
              <WorkspaceEmpty />
            )}
          </main>
        </div>
      )}

      {/* Global Modals */}
      <WorkspaceModal />
      <TaskCenter />
      {openedJsonPaths[0] && (
        <OpenedJsonDialog
          key={openedJsonPaths[0]}
          path={openedJsonPaths[0]}
          locale={settings?.locale ?? 'zh_CN'}
          onClose={() => {
            void window.aritsia.security.releaseOpenedJson?.(openedJsonPaths[0]).catch((error) => showToast(String(error)))
            setOpenedJsonPaths((current) => current.slice(1))
          }}
        />
      )}

      {toastMessage && (
        <div role="status" className="md-snackbar animate-ag-fade-up">
          {toastMessage}
        </div>
      )}
    </div>
  )
}
