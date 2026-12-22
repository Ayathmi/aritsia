import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Server, HardDrive, Sliders, Plug, ShieldCheck, ChevronRight } from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { SecurityAuditPanel } from './SecurityAuditPanel'
import { useSettingsDraft } from './useSettingsDraft'
import { BuiltInToolSettings } from './BuiltInToolSettings'
import { GeneralPanel } from './GeneralPanel'
import { McpInspection, McpPanel } from './McpPanel'
import { ProviderPanel } from './ProviderPanel'
import { StoragePanel, useStorage } from './StoragePanel'
import { WorkflowPanel } from './WorkflowPanel'
import '../Sidebar/sidebar.css'
import './settings.css'

type SettingsTab = 'general' | 'providers' | 'extensions' | 'security' | 'storage'

export const SettingsView: React.FC = () => {
  const closeSettingsView = useAppStore((s) => s.closeSettingsView)
  const openWorkflowEditor = useAppStore((s) => s.openWorkflowEditor)
  const { general, providers, tools, mcp, saving, saveDraft } = useSettingsDraft()
  const { locale } = general
  const storage = useStorage(locale)
  const { pendingMcpbInspect, setPendingMcpbInspect } = mcp.inspection

  const returningToWorkflow = useAppStore((s) => s.workflowReturnPending)
  const consumeWorkflowReturn = useAppStore((s) => s.consumeWorkflowReturn)
  const workflowSection = useRef<HTMLElement>(null)
  const [tab, setTab] = useState<SettingsTab>(returningToWorkflow ? 'extensions' : 'general')

  const [isMobileViewport, setIsMobileViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768
  )
  const [mobileDetailOpen, setMobileDetailOpen] = useState(returningToWorkflow)
  useLayoutEffect(() => {
    if (!returningToWorkflow) return
    workflowSection.current?.scrollIntoView({ block: 'start' })
    workflowSection.current?.focus({ preventScroll: true })
    consumeWorkflowReturn()
  }, [returningToWorkflow, consumeWorkflowReturn])

  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth < 768)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useAndroidBackHandler(true, () => {
    if (pendingMcpbInspect) setPendingMcpbInspect(null)
    else if (isMobileViewport && mobileDetailOpen) void leaveDetail()
    else void saveAndClose()
  })

  const isAndroid = window.aritsia.platform === 'android'

  const saveAndClose = async () => {
    if (await saveDraft()) closeSettingsView()
  }

  const leaveDetail = async (next?: SettingsTab) => {
    if (tab === next) return
    if (tab === 'providers' && providers.dirty && !(await saveDraft())) return
    if (next) setTab(next)
    else setMobileDetailOpen(false)
  }

  const editWorkflow = async (id: string | null) => {
    if (await saveDraft()) openWorkflowEditor(id)
  }

  const allTabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode; detail: string }> = [
    {
      id: 'general', label: t(locale, 'settingsTabApi'), icon: <Sliders className="size-5" />,
      detail: locale === 'zh_CN' ? '模型、界面、绘制与智能体行为' : 'Models, appearance, drawing and agent behavior'
    },
    {
      id: 'providers', label: t(locale, 'settingsTabModels'), icon: <Server className="size-5" />,
      detail: locale === 'zh_CN' ? 'API 密钥、协议与可用模型' : 'API keys, protocols and available models'
    },
    {
      id: 'extensions', label: t(locale, 'settingsTabMcp'), icon: <Plug className="size-5" />,
      detail: isAndroid
        ? locale === 'zh_CN' ? '办公自动化与工作流' : 'Office automation and workflows'
        : locale === 'zh_CN' ? '自动化工具、工作流与 MCP' : 'Automation, workflows and MCP'
    },
    {
      id: 'security', label: t(locale, 'settingsTabSecurity'), icon: <ShieldCheck className="size-5" />,
      detail: locale === 'zh_CN' ? '密钥保护、配置迁移与审计日志' : 'Key protection, migration and audit logs'
    },
    {
      id: 'storage', label: t(locale, 'settingsTabStorage'), icon: <HardDrive className="size-5" />,
      detail: locale === 'zh_CN' ? '存储位置、缓存与备份' : 'Storage, cache and backups'
    }
  ]
  const tabs = isAndroid ? allTabs.filter((tb) => tb.id !== 'storage') : allTabs

  const activeTabMeta = tabs.find((tb) => tb.id === tab)!

  const isDetail = isMobileViewport && mobileDetailOpen
  const backHeader = (
    <header className="flex gap-3 items-center shrink-0 select-none bg-ag-bg px-3 py-2 md:bg-ag-sidebar md:p-0">
      <button
        type="button"
        className="md-icon-button"
        onClick={() => void (isDetail ? leaveDetail() : saveAndClose())}
        disabled={saving}
        aria-label={t(locale, 'settingsBack')}
        title={t(locale, 'settingsBack')}
      >
        <ArrowLeft size={22} aria-hidden />
      </button>
      <span className="truncate text-xl text-ag-text">{isDetail ? activeTabMeta.label : t(locale, 'settingsTitle')}</span>
    </header>
  )

  if (isMobileViewport && !mobileDetailOpen) {
    return (
      <div className="ag-settings flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-ag-bg" inert={saving} aria-busy={saving}>
        {backHeader}

        <div className="flex-1 overflow-y-auto px-2 py-1">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => {
                setTab(tb.id)
                setMobileDetailOpen(true)
              }}
              className="ag-settings-destination"
            >
              <span className="flex items-center gap-4 text-ag-text">
                <span className="shrink-0 text-ag-secondary">{tb.icon}</span>
                <span>
                  <span className="block font-medium text-base">{tb.label}</span>
                  <span className="block mt-0.5 text-sm text-ag-secondary">{tb.detail}</span>
                </span>
              </span>
              <ChevronRight className="w-4 h-4 text-ag-muted shrink-0" />
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="ag-settings flex-1 flex flex-col md:flex-row min-w-0 min-h-0 overflow-hidden bg-ag-sidebar" inert={saving} aria-busy={saving}>
      {isMobileViewport && backHeader}
      <aside className="hidden md:flex w-[256px] shrink-0 flex-col bg-ag-sidebar p-3 select-none gap-3">
        {backHeader}
        <nav className="flex flex-col gap-1 overflow-y-auto no-scrollbar flex-1">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => void leaveDetail(tb.id)}
              aria-current={tab === tb.id ? 'page' : undefined}
              className="ag-nav-item"
            >
              {tb.icon}
              <span>{tb.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main key={tab} className="ag-workspace flex-1 min-w-0 min-h-0 bg-ag-bg overflow-y-auto">
        <div className="ag-settings-content max-w-[880px] w-full mx-auto px-5 md:px-7 lg:px-10 py-5 md:py-8 [overflow-wrap:anywhere]">
          {!isMobileViewport && (
            <h1 className="text-[26px] font-medium tracking-tight text-ag-text">
              {activeTabMeta.label}
            </h1>
          )}
          {tab === 'general' && (
            <GeneralPanel draft={general} defaults={providers.defaults} enableOfficeTools={tools.values.enableOfficeTools} />
          )}
          {tab === 'providers' && (
            <ProviderPanel locale={locale} editor={providers.editor} saveDraft={saveDraft} saving={saving} />
          )}
          {tab === 'extensions' && (
            <>
              <BuiltInToolSettings locale={locale} tools={tools} />
              <WorkflowPanel locale={locale} workflowSection={workflowSection} editWorkflow={editWorkflow} />
              {!isAndroid && <McpPanel locale={locale} mcp={mcp} />}
            </>
          )}
          {tab === 'storage' && !isAndroid && <StoragePanel locale={locale} storage={storage} />}
          {tab === 'security' && <SecurityAuditPanel locale={locale} />}
        </div>
      </main>

      <McpInspection locale={locale} inspection={mcp.inspection} />
    </div>
  )
}
