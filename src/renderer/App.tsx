import React, { useEffect, useState } from 'react'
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
import { TraceViewer } from './components/Trace/TraceViewer'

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
  const selectSession = useAppStore((s) => s.selectSession)
  const setActiveSubAgent = useAppStore((s) => s.setActiveSubAgent)
  const setMainView = useAppStore((s) => s.setMainView)

  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>('splash')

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
    return () => {
      offText()
      offImg()
      offTray()
    }
  }, [
    bootstrap,
    handleTextEvent,
    handleImageEvent,
    openSettingsView,
    selectSession,
    setActiveSubAgent,
    setMainView
  ])

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) || null
  const activeSession = sessions.find((s) => s.id === activeSessionId) || null

  return (
    /* Outer Antigravity matte charcoal shell (#121215) wrapping inset large-radius inner stages */
    <div className="h-screen w-screen flex flex-col bg-ag-sidebar text-ag-text overflow-hidden border border-white/[0.08]">
      <TitleBar />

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
        <div className="flex-1 flex min-h-0 overflow-hidden bg-ag-sidebar">
          <Sidebar />

          <div className="flex-1 flex min-w-0 min-h-0 pr-2 pb-2 pt-0.5 pl-0.5">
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

      {/* Clean single-layer toast (Item #2) */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-[60] px-3.5 py-2 rounded-xl bg-[#18181d] border border-white/[0.12] shadow-panel animate-ag-fade-up max-w-[420px] text-[12.5px] text-white">
          {toastMessage}
        </div>
      )}
    </div>
  )
}
