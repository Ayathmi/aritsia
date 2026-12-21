import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Server,
  HardDrive,
  Sliders,
  RefreshCw,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
  Globe,
  Loader2,
  Plus,
  Trash2,
  Plug,
  Package,
  Copy,
  Check,
  Wand2,
  SlidersHorizontal,
  Save,
  ShieldCheck,
  Activity,
  AlertTriangle,
  Workflow,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Upload,
  Download,
  Pencil,
  FileText,
  GitBranch
} from 'lucide-react'
import type {
  ImageApiType,
  Locale,
  McpServerConfig,
  McpServerRuntimeState,
  McpTerminalShell,
  McpTrustLevel,
  ModelProfile,
  ProviderConfig,
  ProviderModelEntry,
  TaskRoutingConfig,
  TextApiType,
  WorkflowTemplate
} from '@shared/types'
import {
  autoPopulateModelProfiles,
  CONTEXT_LENGTH_PRESETS,
  getDefaultImageBaseUrl,
  isImageModelId,
  MAX_OUTPUT_PRESETS,
  OFFICIAL_BAILIAN_BASE_URL,
  OFFICIAL_COMFYUI_BASE_URL,
  OFFICIAL_GEMINI_BASE_URL,
  OFFICIAL_OLLAMA_BASE_URL,
  OFFICIAL_OPENAI_BASE_URL,
  OFFICIAL_SCNET_BASE_URL,
  OFFICIAL_SD_WEBUI_BASE_URL,
  OFFICIAL_VOLCENGINE_BASE_URL,
  resolveModelProfile
} from '@shared/models'
import { openGraph } from '@shared/workflow-graph'
import { validateEndpointBaseUrl } from '@shared/security'
import { buildShellPreviewCommand, getDefaultMcpShell } from '@shared/mcp-utils'
import { ADOBE_READ_TOOLS, ADOBE_WRITE_TOOLS, OFFICE_READ_TOOLS, OFFICE_WRITE_TOOLS } from '@shared/agent-tools'
import { protocolOptions } from './protocolOptions'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { useAndroidPhoneLayout } from '../../utils/android-layout'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { RangeSlider } from '../ui/RangeSlider'
import { VendorIcon } from '../ui/VendorIcon'
import { NumberInput } from '../ui/NumberInput'
import { MenuCombo, MenuSelect } from '../ui/MenuSelect'
import { SecurityAuditPanel } from './SecurityAuditPanel'
import { GeneralAgentSettings } from './GeneralAgentSettings'
import './settings.css'

type SettingsTab = 'general' | 'providers' | 'extensions' | 'security' | 'storage'

function BuiltInTools({
  title, description, icon: Icon, tools, enabled, onChange, locale
}: {
  title: string
  description: string
  icon: typeof FileText
  tools: readonly string[]
  enabled: boolean
  onChange: (value: boolean) => void
  locale: Locale
}) {
  return (
    <div className="ag-builtin-tools flex items-start justify-between gap-4 py-4">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-medium text-ag-text">
          <Icon className="size-4 shrink-0 text-ag-secondary" aria-hidden="true" />
          {title}
        </h2>
        <p className="mt-1 text-[13px] text-ag-secondary">{description}</p>
        <details className="mt-1 text-xs text-ag-secondary">
          <summary className="cursor-pointer w-fit py-1.5 hover:text-ag-text">
            {locale === 'zh_CN' ? `查看工具（${tools.length}）` : `View tools (${tools.length})`}
          </summary>
          <ul className="grid sm:grid-cols-2 gap-x-5 gap-y-1 py-1 font-mono [overflow-wrap:anywhere]">
            {tools.map((name) => <li key={name}>{name}</li>)}
          </ul>
        </details>
      </div>
      <ToggleSwitch checked={enabled} onChange={onChange} ariaLabel={title} />
    </div>
  )
}

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const PROVIDER_PRESETS: Array<{
  name: string
  isLocal?: boolean
  textApiType: TextApiType
  imageApiType: ImageApiType
  useCustomBaseUrl: boolean
  customBaseUrl: string
  defaultModels?: ProviderModelEntry[]
}> = [
  {
    name: 'OpenAI',
    textApiType: 'responses',
    imageApiType: 'images',
    useCustomBaseUrl: false,
    customBaseUrl: OFFICIAL_OPENAI_BASE_URL
  },
  {
    name: 'Gemini',
    textApiType: 'gemini',
    imageApiType: 'gemini',
    useCustomBaseUrl: false,
    customBaseUrl: OFFICIAL_GEMINI_BASE_URL,
    defaultModels: [
      { id: 'gemini-2.5-flash', enabled: true, kind: 'text' },
      { id: 'gemini-2.5-flash-image', enabled: true, kind: 'image' },
      { id: 'gemini-3-pro-image-preview', enabled: true, kind: 'image' },
      { id: 'gemini-3.1-flash-image-preview', enabled: true, kind: 'image' }
    ]
  },
  {
    name: 'Doubao',
    textApiType: 'chat_completions',
    imageApiType: 'volcengine',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_VOLCENGINE_BASE_URL
  },
  {
    name: 'Bailian',
    textApiType: 'chat_completions',
    imageApiType: 'bailian',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_BAILIAN_BASE_URL
  },
  {
    name: 'SCNet',
    textApiType: 'chat_completions',
    imageApiType: 'scnet',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_SCNET_BASE_URL
  },
  {
    name: 'Ollama',
    isLocal: true,
    textApiType: 'chat_completions',
    imageApiType: 'images',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_OLLAMA_BASE_URL,
    defaultModels: [
      { id: 'qwen2.5:14b', enabled: true, kind: 'text' },
      { id: 'qwen2.5vl:7b', enabled: true, kind: 'text' }
    ]
  },
  {
    name: 'ComfyUI',
    isLocal: true,
    textApiType: 'chat_completions',
    imageApiType: 'comfyui',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_COMFYUI_BASE_URL,
    defaultModels: [{ id: 'comfyui-default-checkpoint', enabled: true, kind: 'image' }]
  },
  {
    name: 'SD WebUI',
    isLocal: true,
    textApiType: 'chat_completions',
    imageApiType: 'sd_webui',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_SD_WEBUI_BASE_URL,
    defaultModels: [{ id: 'sd-webui-active-model', enabled: true, kind: 'image' }]
  }
]

type ModelKind = 'text' | 'image'

function enabledModelIds(provider: ProviderConfig | null | undefined, kind: ModelKind) {
  return provider?.models
    .filter((m) => m.enabled && (m.kind === kind || m.kind === 'both'))
    .map((m) => m.id) ?? []
}

function modelOptions(ids: string[], kind: ModelKind) {
  return ids.map((id) => ({
    value: id,
    label: id,
    icon: <VendorIcon modelId={id} isImage={kind === 'image'} />
  }))
}

function providerOptions(providers: ProviderConfig[], locale: Locale, showCounts = false) {
  return providers.map((p, idx) => {
    const name = p.name || (locale === 'zh_CN' ? `未命名供应商 ${idx + 1}` : `Provider ${idx + 1}`)
    return {
      value: p.id,
      label: showCounts ? `${name} (${p.models.filter((m) => m.enabled).length}/${p.models.length})` : name
    }
  })
}

function DefaultModelFields({
  kind, locale, providers, provider, model, onProviderChange, onModelChange
}: {
  kind: ModelKind
  locale: Locale
  providers: ProviderConfig[]
  provider: ProviderConfig | null
  model: string
  onProviderChange: (id: string) => void
  onModelChange: (id: string) => void
}) {
  const title = t(locale, kind === 'text' ? 'textDefaultSection' : 'imageDefaultSection')
  const modelLabel = t(locale, kind === 'text' ? 'defaultTextModel' : 'defaultImageModel')
  const providerLabel = t(locale, 'defaultProviderLabel')
  const ids = enabledModelIds(provider, kind)
  if (ids.length && model && !ids.includes(model)) ids.unshift(model)

  return (
    <section className="space-y-3">
      <h2 className="text-[14px] font-medium text-ag-text">{title}</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="text-[12px] text-ag-secondary">{providerLabel}</div>
          <MenuSelect
            label={`${title} · ${providerLabel}`}
            value={provider?.id || ''}
            options={providerOptions(providers, locale)}
            disabled={!providers.length}
            placeholder="—"
            onChange={(id) => {
              onProviderChange(id)
              const [first] = enabledModelIds(providers.find((p) => p.id === id), kind)
              if (first) onModelChange(first)
            }}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <div className="text-[12px] text-ag-secondary">{modelLabel}</div>
          {ids.length ? (
            <MenuSelect
              label={modelLabel}
              value={model}
              searchable={false}
              options={modelOptions(ids, kind)}
              onChange={onModelChange}
            />
          ) : (
            <input
              type="text"
              aria-label={modelLabel}
              value={model}
              onChange={(e) => onModelChange(e.target.value)}
              placeholder={locale === 'zh_CN' ? '输入模型 ID' : 'Enter a model ID'}
              className="w-full px-3 py-2 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text"
            />
          )}
        </div>
      </div>
    </section>
  )
}

export const SettingsView: React.FC = () => {
  const settings = useAppStore((s) => s.settings)!
  const pythonStatus = useAppStore((s) => s.pythonStatus)
  const closeSettingsView = useAppStore((s) => s.closeSettingsView)
  const openWorkflowEditor = useAppStore((s) => s.openWorkflowEditor)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const migrateStorage = useAppStore((s) => s.migrateStorage)
  const refreshPythonStatus = useAppStore((s) => s.refreshPythonStatus)
  const showToast = useAppStore((s) => s.showToast)
  const isAndroidPhone = useAndroidPhoneLayout()

  const returningToWorkflow = useAppStore((s) => s.workflowReturnPending)
  const consumeWorkflowReturn = useAppStore((s) => s.consumeWorkflowReturn)
  const workflowSection = useRef<HTMLElement>(null)
  const workflowImport = useRef<HTMLInputElement>(null)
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

  const [providerNameMenuOpen, setProviderNameMenuOpen] = useState(false)

  const [cacheStats, setCacheStats] = useState<{
    cacheDir: string
    totalBytes: number
    fileCount: number
    breakdown: {
      psdLayersBytes: number
      psdBackupsBytes: number
      officeRendersBytes: number
      otherBytes: number
    }
  } | null>(null)

  // Only local edits overlay saved providers. Other settings writes return a fresh snapshot.
  const [providerEdits, setProviderEdits] = useState(new Map<string, ProviderConfig | null>())
  const providers = useMemo(() => {
    const byId = new Map(settings.providers.map((provider) => [provider.id, provider]))
    providerEdits.forEach((value, id) => {
      if (value) byId.set(id, value)
      else byId.delete(id)
    })
    return [...byId.values()]
  }, [providerEdits, settings.providers])
  const [chosenProviderId, setSelectedProviderId] = useState('')
  const selectedProvider = providers.find((p) => p.id === chosenProviderId) ?? providers[0]
  const selectedProviderId = selectedProvider?.id ?? ''
  const [defaultTextProviderId, setDefaultTextProviderId] = useState(settings.defaultTextProviderId)
  const [defaultTextModel, setDefaultTextModel] = useState(settings.defaultTextModel)
  const [defaultImageProviderId, setDefaultImageProviderId] = useState(settings.defaultImageProviderId)
  const [defaultImageModel, setDefaultImageModel] = useState(settings.defaultImageModel)

  const [newModelId, setNewModelId] = useState<string>('')
  const [newModelKind, setNewModelKind] = useState<ProviderModelEntry['kind']>('text')
  const [profileEdits, setProfileEdits] = useState<Record<string, ModelProfile>>({})
  const modelProfiles = useMemo(() => ({ ...settings.modelProfiles, ...profileEdits }), [settings.modelProfiles, profileEdits])
  const [expandedModelId, setExpandedModelId] = useState<string>('')

  // Auto-merge PSD & Context Compaction
  const [autoMergePsdInAutoMode, setAutoMergePsdInAutoMode] = useState(settings.autoMergePsdInAutoMode ?? true)
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(settings.autoCompactionEnabled ?? true)
  const [compactionThresholdPercent, setCompactionThresholdPercent] = useState(settings.compactionThresholdPercent ?? 90)

  // MCP & Adobe Tools
  const [enableAdobeTools, setEnableAdobeTools] = useState(settings.enableAdobeTools)
  const [enableOfficeTools, setEnableOfficeTools] = useState(settings.enableOfficeTools === true)
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>(() =>
    settings.mcpServers.map((srv) => ({
      ...srv,
      env: srv.env?.length ? srv.env : [{ id: `env_init_${srv.id}`, key: '', value: '' }]
    }))
  )
  const [expandedMcpId, setExpandedMcpId] = useState<string>('')
  const [mcpStates, setMcpStates] = useState<Record<string, McpServerRuntimeState>>({})
  const [availableShells, setAvailableShells] = useState<McpTerminalShell[]>([
    getDefaultMcpShell(window.aritsia.platform)
  ])
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null)
  const [importingMcpb, setImportingMcpb] = useState(false)
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null)

  // Appearance, Tray & Notifications
  const [localeDraft, setLocaleDraft] = useState<Locale>()
  const locale = localeDraft ?? settings.locale
  const [stabEnabled, setStabEnabled] = useState(settings.stabilizer.enabled)
  const [stabStrength, setStabStrength] = useState(settings.stabilizer.strength)
  const [applyStylesDefault, setApplyStylesDefault] = useState(settings.applyPsdStylesByDefault)
  const [minimizeToTray, setMinimizeToTray] = useState(settings.minimizeToTray ?? true)
  const [enableSystemNotifications, setEnableSystemNotifications] = useState(settings.enableSystemNotifications ?? true)

  const [fetching, setFetching] = useState(false)
  const [fetchInfo, setFetchInfo] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [checkingHealth, setCheckingHealth] = useState(false)
  const [taskRouting, setTaskRouting] = useState<TaskRoutingConfig>(() => {
    const routing = settings.taskRouting || {}
    return {
      ...routing,
      failoverTextList: routing.failoverTextList ?? (routing.failoverText?.model ? [routing.failoverText] : []),
      failoverImageList: routing.failoverImageList ?? (routing.failoverImage?.model ? [routing.failoverImage] : [])
    }
  })
  const [pendingMcpbInspect, setPendingMcpbInspect] = useState<{
    filePath: string
    info: {
      fileName: string
      sha256: string
      sizeBytes: number
      name: string
      displayName: string
      description: string
      command: string
      args: string[]
      envKeys: string[]
      dangerousWarning?: string
    }
  } | null>(null)
  const [migrating, setMigrating] = useState(false)
  const [migrateMsg, setMigrateMsg] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const credentialsEdited = useRef(new Set<string>())
  useEffect(() => {
    void window.aritsia.cache
      ?.getStats()
      .then((c) => {
        if (c) setCacheStats(c)
      })
      .catch(() => {})

    void window.aritsia.mcp
      .listStates()
      .then((list) => {
        const map: Record<string, McpServerRuntimeState> = {}
        for (const st of list) map[st.serverId] = st
        setMcpStates(map)
      })
      .catch(() => {})

    void window.aritsia.mcp
      .detectShells()
      .then((shells) => {
        if (Array.isArray(shells) && shells.length > 0) setAvailableShells(shells)
      })
      .catch(() => {})
  }, [])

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
  const pathSep = window.aritsia.platform === 'win32' ? '\\' : '/'
  const defaultPlatformShell = getDefaultMcpShell(window.aritsia.platform)

  const textEligibleProviders = providers.filter((p) => p.enableTextModels !== false)
  const imageEligibleProviders = providers.filter((p) => p.enableImageModels !== false)

  const defaultTextProvider =
    textEligibleProviders.find((p) => p.id === defaultTextProviderId) ||
    textEligibleProviders[0] ||
    null
  const defaultImageProvider =
    imageEligibleProviders.find((p) => p.id === defaultImageProviderId) ||
    imageEligibleProviders[0] ||
    null

  const modelKindLabel = locale === 'zh_CN' ? '模型类型' : 'Model Type'
  const modelKinds = [
    { value: 'text', label: t(locale, 'providerAddModelKindText') },
    { value: 'image', label: t(locale, 'providerAddModelKindImage') },
    { value: 'both', label: t(locale, 'providerAddModelKindBoth') }
  ]

  // A new connection invalidates outstanding health and discovery responses.
  const connectionVersion = useRef(0)
  useLayoutEffect(() => {
    connectionVersion.current++
    setFetching(false)
    setCheckingHealth(false)
    setFetchInfo(null)
  }, [selectedProviderId, selectedProvider?.apiKey, selectedProvider?.useCustomBaseUrl,
    selectedProvider?.customBaseUrl, selectedProvider?.textApiType, selectedProvider?.imageApiType])

  const updateSelectedProvider = (updater: (p: ProviderConfig) => ProviderConfig) => {
    // A model list can arrive after a save cleared the draft. Merge into the new saved entry.
    const saved = useAppStore.getState().settings?.providers.find((p) => p.id === selectedProviderId)
    setProviderEdits((prev) => {
      const current = prev.has(selectedProviderId) ? prev.get(selectedProviderId) : saved
      if (!current) return prev
      return new Map(prev).set(selectedProviderId, updater(current))
    })
  }

  const handleAddProvider = () => {
    const id = `prov_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
    const next: ProviderConfig = {
      id,
      name: '',
      apiKey: '',
      useCustomBaseUrl: false,
      customBaseUrl: '',
      textApiType: 'responses',
      imageApiType: 'images',
      enableTextModels: true,
      enableImageModels: true,
      models: []
    }
    setProviderEdits((prev) => new Map(prev).set(id, next))
    setSelectedProviderId(id)
    setExpandedModelId('')
    setFetchInfo(null)
    setProviderNameMenuOpen(true)
    if (!defaultTextProviderId) setDefaultTextProviderId(id)
    if (!defaultImageProviderId) setDefaultImageProviderId(id)
  }

  const handleApplyProviderPreset = (name: string) => {
    const preset = PROVIDER_PRESETS.find((p) => p.name === name)!
    updateSelectedProvider((cur) => ({
      ...cur,
      name: preset.name,
      apiKey: preset.isLocal ? cur.apiKey || 'local' : cur.apiKey,
      useCustomBaseUrl: preset.useCustomBaseUrl,
      customBaseUrl: preset.customBaseUrl,
      textApiType: preset.textApiType,
      imageApiType: preset.imageApiType,
      enableTextModels: preset.imageApiType !== 'comfyui' && preset.imageApiType !== 'sd_webui',
      enableImageModels: preset.name !== 'Ollama',
      models:
        cur.models.length === 0 && preset.defaultModels
          ? structuredClone(preset.defaultModels)
          : cur.models
    }))
    setProviderNameMenuOpen(false)
  }

  const handleDeleteProvider = (id: string) => {
    setProviderEdits((prev) => new Map(prev).set(id, null))
    credentialsEdited.current.delete(id)
    setSelectedProviderId('')
    setFetchInfo(null)
    setExpandedModelId('')
  }

  function includeDetectedProfiles(ids: string[]) {
    setProfileEdits((edits) => {
      const current = { ...settings.modelProfiles, ...edits }
      const detected = autoPopulateModelProfiles(ids, current)
      const next = { ...edits }
      for (const id of ids) {
        if (current[id] !== detected[id]) next[id] = detected[id]
      }
      return next
    })
  }

  const providerBaseUrl = (prov: ProviderConfig) =>
    prov.textApiType === 'gemini' ? OFFICIAL_GEMINI_BASE_URL : getDefaultImageBaseUrl(prov.imageApiType)

  const handleFetchProviderModels = async (prov: ProviderConfig) => {
    const version = connectionVersion.current
    setFetching(true)
    setFetchInfo(null)
    try {
      const res = await window.aritsia.openai.fetchModels(
        {
          apiKey: prov.apiKey.trim(),
          useCustomBaseUrl: prov.useCustomBaseUrl,
          customBaseUrl: prov.customBaseUrl.trim(),
          imageApiType: prov.imageApiType
        },
        providerBaseUrl(prov)
      )
      if (version !== connectionVersion.current) return
      const allIds = Array.from(new Set(res.all)).sort((a, b) => a.localeCompare(b))
      updateSelectedProvider((cur) => {
        const existingMap = new Map(cur.models.map((m) => [m.id, m]))
        for (const mid of allIds) {
          if (!existingMap.has(mid)) {
            existingMap.set(mid, {
              id: mid,
              enabled: true,
              kind: isImageModelId(mid) ? 'image' : 'text'
            })
          }
        }
        return { ...cur, models: Array.from(existingMap.values()) }
      })
      // Best-effort auto-fill 2024+ known text model context lengths (leaves unknown models blank)
      includeDetectedProfiles(allIds)
      const imgCount = allIds.filter((id) => isImageModelId(id)).length
      setFetchInfo({
        kind: 'ok',
        text: t(locale, 'fetchModelsSuccess', {
          text: allIds.length - imgCount,
          image: imgCount
        })
      })
    } catch (err) {
      if (version !== connectionVersion.current) return
      setFetchInfo({
        kind: 'err',
        text: t(locale, 'fetchModelsError', {
          error: err instanceof Error ? err.message : String(err)
        })
      })
    } finally {
      if (version === connectionVersion.current) setFetching(false)
    }
  }

  const handleManualAddModel = () => {
    const id = newModelId.trim()
    if (!id || !selectedProvider) return
    updateSelectedProvider((cur) => {
      if (cur.models.some((m) => m.id === id)) return cur
      return {
        ...cur,
        models: [{ id, enabled: true, kind: newModelKind }, ...cur.models]
      }
    })
    if (newModelKind !== 'image') {
      includeDetectedProfiles([id])
    }
    setNewModelId('')
  }

  const updateModelProfileById = (
    modelId: string,
    updater: (prev: ModelProfile) => ModelProfile
  ) => {
    setProfileEdits((prev) => ({
      ...prev,
      [modelId]: updater(resolveModelProfile(modelId, { ...settings.modelProfiles, ...prev }))
    }))
  }

  // Dedicated Save button for inline Model Context & Reasoning drawer
  const handleSaveModelProfile = async (modelId: string) => {
    const resolved = resolveModelProfile(modelId, modelProfiles)
    const nextProfiles = { ...modelProfiles, [modelId]: resolved }
    if (await saveDraft(nextProfiles)) showToast(t(locale, 'savedToast'))
  }

  // --- MCP helpers ---
  const updateMcpById = (id: string, updater: (prev: McpServerConfig) => McpServerConfig) => {
    setMcpServers((prev) => prev.map((s) => (s.id === id ? updater(s) : s)))
  }

  // Dedicated Save button for inline MCP drawer (matching Model drawer pattern)
  const handleSaveMcpServer = async () => {
    await updateSettings({ mcpServers })
    try {
      const states = await window.aritsia.mcp.syncServers(mcpServers)
      const map: Record<string, McpServerRuntimeState> = {}
      for (const st of states) map[st.serverId] = st
      setMcpStates(map)
    } catch {
      // non-fatal
    }
    showToast(t(locale, 'savedToast'))
  }

  const handleCheckProviderHealth = async (prov: ProviderConfig) => {
    if (!window.aritsia.openai.checkProviderHealth) return
    const version = connectionVersion.current
    setCheckingHealth(true)
    setFetchInfo(null)
    try {
      const res = await window.aritsia.openai.checkProviderHealth(
        {
          apiKey: prov.apiKey.trim(),
          useCustomBaseUrl: prov.useCustomBaseUrl,
          customBaseUrl: prov.customBaseUrl.trim(),
          imageApiType: prov.imageApiType
        },
        providerBaseUrl(prov)
      )
      if (version !== connectionVersion.current) return

      const statusCode = res.httpStatus ?? (res.ok ? 200 : 0)
      const latency = res.latencyMs ?? 0
      const infoText = res.ok ? 'OK' : res.message || res.status || 'ERROR'
      const formatted =
        locale === 'zh_CN'
          ? `测试${res.ok ? '成功' : '失败'}！返回码为${statusCode}，延迟为${latency} ms：${infoText}`
          : `Test ${res.ok ? 'succeeded' : 'failed'}! Return code ${statusCode}, latency ${latency} ms: ${infoText}`
      setFetchInfo({
        kind: res.ok ? 'ok' : 'err',
        text: formatted
      })
    } catch (err) {
      if (version !== connectionVersion.current) return
      const errMsg = err instanceof Error ? err.message : String(err)
      setFetchInfo({
        kind: 'err',
        text:
          locale === 'zh_CN'
            ? `测试失败！返回码为0，延迟为0 ms：${errMsg}`
            : `Test failed! Return code 0, latency 0 ms: ${errMsg}`
      })
    } finally {
      if (version === connectionVersion.current) setCheckingHealth(false)
    }
  }

  const handleImportMcpb = async () => {
    const filePath = await window.aritsia.dialog.pickMcpbFile()
    if (!filePath) return
    if (window.aritsia.mcp.inspectMcpb) {
      try {
        const info = await window.aritsia.mcp.inspectMcpb(filePath)
        setPendingMcpbInspect({ filePath, info })
        return
      } catch (err) {
        showToast(
          t(locale, 'mcpImportError', {
            error: err instanceof Error ? err.message : String(err)
          })
        )
        return
      }
    }
    await confirmImportMcpb(filePath)
  }

  const confirmImportMcpb = async (filePath: string) => {
    setPendingMcpbInspect(null)
    setImportingMcpb(true)
    try {
      const imported = await window.aritsia.mcp.importMcpb(filePath)
      setMcpServers((prev) => [...prev, imported])
      setExpandedMcpId(imported.id)
      showToast(t(locale, 'mcpImportSuccess', { name: imported.displayName || imported.name }))
    } catch (err) {
      showToast(
        t(locale, 'mcpImportError', {
          error: err instanceof Error ? err.message : String(err)
        })
      )
    } finally {
      setImportingMcpb(false)
    }
  }

  const handleAddCustomMcp = () => {
    const id = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
    const next: McpServerConfig = {
      id,
      name: `custom-mcp-${mcpServers.length + 1}`,
      enabled: true,
      source: 'custom',
      command: 'npx',
      terminalShell: defaultPlatformShell,
      args: [{ id: `arg_${Date.now()}`, option: '-y', value: '' }],
      env: [{ id: `env_${Date.now()}`, key: '', value: '' }]
    }
    setMcpServers((prev) => [...prev, next])
    setExpandedMcpId(id)
  }

  const handleDeleteMcp = (id: string) => {
    setMcpServers((prev) => prev.filter((s) => s.id !== id))
    if (expandedMcpId === id) setExpandedMcpId('')
  }

  const handleTestMcp = async (srv: McpServerConfig) => {
    setTestingMcpId(srv.id)
    try {
      const state = await window.aritsia.mcp.testServer(srv)
      setMcpStates((prev) => ({ ...prev, [srv.id]: state }))
    } finally {
      setTestingMcpId(null)
    }
  }

  const handleCopyCmd = (id: string, cmd: string) => {
    void navigator.clipboard.writeText(cmd)
    setCopiedCmdId(id)
    setTimeout(() => setCopiedCmdId((cur) => (cur === id ? null : cur)), 1600)
  }

  const handleChangeStorage = async () => {
    const picked = await window.aritsia.dialog.pickFolders(false)
    if (!picked[0]) return
    setMigrating(true)
    setMigrateMsg(t(locale, 'storageMigrating'))
    try {
      const updated = await migrateStorage(picked[0])
      setMigrateMsg(t(locale, 'storageMigrated', { path: updated.storageRoot }))
      showToast(t(locale, 'storageMigrated', { path: updated.storageRoot }))
    } catch (err) {
      setMigrateMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setMigrating(false)
    }
  }

  const saveDraft = async (profiles = modelProfiles) => {
    if (saving) return false
    setSaving(true)
    try {
      const allEnabledText = Array.from(
        new Set(textEligibleProviders.flatMap((p) => enabledModelIds(p, 'text')))
      )
      const allEnabledImg = Array.from(
        new Set(imageEligibleProviders.flatMap((p) => enabledModelIds(p, 'image')))
      )
      const defTextP = defaultTextProvider || providers[0]
      const defImgP = defaultImageProvider || providers[0]

      const normalizedFailoverText = (taskRouting.failoverTextList || []).filter((x) =>
        (x.model || '').trim()
      )
      const normalizedFailoverImage = (taskRouting.failoverImageList || []).filter((x) =>
        (x.model || '').trim()
      )
      const nextTaskRouting: TaskRoutingConfig = {
        ...taskRouting,
        failoverTextList: normalizedFailoverText,
        failoverImageList: normalizedFailoverImage,
        failoverText: normalizedFailoverText[0],
        failoverImage: normalizedFailoverImage[0]
      }

      await updateSettings({
        locale,
        providers: providers.map((p, idx) => ({
          ...p,
          name: p.name.trim() || `Provider ${idx + 1}`
        })),
        defaultTextProviderId: defTextP?.id || '',
        defaultImageProviderId: defImgP?.id || '',
        defaultTextModel: defaultTextModel.trim(),
        defaultImageModel: defaultImageModel.trim(),
        cachedTextModels: allEnabledText,
        cachedImageModels: allEnabledImg,
        modelProfiles: profiles,
        autoMergePsdInAutoMode,
        autoCompactionEnabled,
        compactionThresholdPercent: Math.max(30, Math.min(99, compactionThresholdPercent || 90)),
        enableAdobeTools,
        enableOfficeTools,
        mcpServers,
        stabilizer: { enabled: stabEnabled, strength: stabStrength },
        applyPsdStylesByDefault: applyStylesDefault,
        minimizeToTray,
        enableSystemNotifications,
        taskRouting: nextTaskRouting
      }, { verifySecrets: providers.some((provider) =>
        credentialsEdited.current.has(provider.id) && provider.apiKey.trim().length > 0) })
      setProviderEdits((current) => current === providerEdits ? new Map() : current)
      setProfileEdits((current) => current === profileEdits ? {} : current)
      credentialsEdited.current.clear()
      return true
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const saveAndClose = async () => {
    if (await saveDraft()) closeSettingsView()
  }

  const leaveDetail = async (next?: SettingsTab) => {
    if (tab === next) return
    const providerDirty = providerEdits.size || Object.keys(profileEdits).length
    if (tab === 'providers' && providerDirty && !(await saveDraft())) return
    if (next) setTab(next)
    else setMobileDetailOpen(false)
  }

  const editWorkflow = async (id: string | null) => {
    if (await saveDraft()) openWorkflowEditor(id)
  }

  const handleClearCache = async (includeBackups: boolean) => {
    const res = await window.aritsia.cache?.clear(includeBackups)
    if (res) {
      showToast(
        locale === 'zh_CN'
          ? `已清理 ${res.removedFiles} 个缓存文件，释放 ${fmtMb(res.freedBytes)}`
          : `Cleared ${res.removedFiles} files (${fmtMb(res.freedBytes)})`
      )
      const next = await window.aritsia.cache?.getStats().catch(() => null)
      if (next) setCacheStats(next)
    }
  }

  // Workflows tab helpers (Item #6)
  const customWorkflows = settings.workflowTemplates || []

  const handleDeleteWorkflow = async (id: string) => {
    const next = customWorkflows.filter((w) => w.id !== id)
    await updateSettings({ workflowTemplates: next })
    showToast(locale === 'zh_CN' ? '已删除工作流' : 'Workflow deleted')
  }

  const handleExportAllWorkflows = () => {
    const blob = new Blob([JSON.stringify(customWorkflows, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `aritsia_workflows_${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    showToast(locale === 'zh_CN' ? '已导出工作流 JSON' : 'Exported workflows JSON')
  }

  const handleImportWorkflowsJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''))
        const arr = Array.isArray(parsed) ? parsed : [parsed]
        const valid = arr.filter(
          (item) => item && typeof item.name === 'string' && (Array.isArray(item.nodes) || Array.isArray(item.steps))
        ) as WorkflowTemplate[]
        if (valid.length === 0) throw new Error('Invalid workflow JSON')
        const imported = valid.map((item) => ({
          ...openGraph(item),
          id: `wf_imp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          updatedAt: Date.now()
        }))
        await updateSettings({ workflowTemplates: [...imported, ...customWorkflows] })
        showToast(
          locale === 'zh_CN'
            ? `已导入 ${imported.length} 个工作流`
            : `Imported ${imported.length} workflow(s)`
        )
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  // Failover list helpers (Item #37)
  const addFailoverEntry = (kind: 'text' | 'image') => {
    const fallbackProvId =
      kind === 'text'
        ? defaultTextProvider?.id || providers[0]?.id || ''
        : defaultImageProvider?.id || providers[0]?.id || ''
    setTaskRouting((prev) => {
      const key = kind === 'text' ? 'failoverTextList' : 'failoverImageList'
      const cur = prev[key] || []
      return { ...prev, [key]: [...cur, { providerId: fallbackProvId, model: '' }] }
    })
  }

  const updateFailoverEntry = (
    kind: 'text' | 'image',
    idx: number,
    patch: { providerId?: string; model?: string }
  ) => {
    setTaskRouting((prev) => {
      const key = kind === 'text' ? 'failoverTextList' : 'failoverImageList'
      const cur = [...(prev[key] || [])]
      if (!cur[idx]) return prev
      cur[idx] = { ...cur[idx], ...patch }
      return { ...prev, [key]: cur }
    })
  }

  const moveFailoverEntry = (kind: 'text' | 'image', idx: number, dir: -1 | 1) => {
    setTaskRouting((prev) => {
      const key = kind === 'text' ? 'failoverTextList' : 'failoverImageList'
      const cur = [...(prev[key] || [])]
      const target = idx + dir
      if (target < 0 || target >= cur.length) return prev
      const [moved] = cur.splice(idx, 1)
      cur.splice(target, 0, moved)
      return { ...prev, [key]: cur }
    })
  }

  const removeFailoverEntry = (kind: 'text' | 'image', idx: number) => {
    setTaskRouting((prev) => {
      const key = kind === 'text' ? 'failoverTextList' : 'failoverImageList'
      return { ...prev, [key]: (prev[key] || []).filter((_, i) => i !== idx) }
    })
  }

  const allTabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode; detail: string }> = [
    {
      id: 'general', label: t(locale, 'settingsTabApi'), icon: <Sliders className="size-4" />,
      detail: locale === 'zh_CN' ? '模型、界面、绘制与智能体行为' : 'Models, appearance, drawing and agent behavior'
    },
    {
      id: 'providers', label: t(locale, 'settingsTabModels'), icon: <Server className="size-4" />,
      detail: locale === 'zh_CN' ? 'API 密钥、协议与可用模型' : 'API keys, protocols and available models'
    },
    {
      id: 'extensions', label: t(locale, 'settingsTabMcp'), icon: <Plug className="size-4" />,
      detail: isAndroid
        ? locale === 'zh_CN' ? '办公自动化与工作流' : 'Office automation and workflows'
        : locale === 'zh_CN' ? '自动化工具、工作流与 MCP' : 'Automation, workflows and MCP'
    },
    {
      id: 'security', label: t(locale, 'settingsTabSecurity'), icon: <ShieldCheck className="size-4" />,
      detail: locale === 'zh_CN' ? '密钥保护、配置迁移与审计日志' : 'Key protection, migration and audit logs'
    },
    {
      id: 'storage', label: t(locale, 'settingsTabStorage'), icon: <HardDrive className="size-4" />,
      detail: locale === 'zh_CN' ? '存储位置、缓存与备份' : 'Storage, cache and backups'
    }
  ]
  const tabs = isAndroid ? allTabs.filter((tb) => tb.id !== 'storage') : allTabs

  const activeTabMeta = tabs.find((tb) => tb.id === tab)!

  if (isMobileViewport && !mobileDetailOpen) {
    return (
      <div className="ag-settings flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-ag-bg" inert={saving} aria-busy={saving}>
        <div className="px-3 py-2 border-b border-ag-border bg-ag-bg flex items-center gap-2 shrink-0 select-none">
          <button
            type="button"
            onClick={() => void saveAndClose()}
            disabled={saving}
            className="ag-toolbar-action"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t(locale, 'settingsBack')}</span>
          </button>
          <span className="text-[15px] font-medium text-ag-text">{t(locale, 'settingsTitle')}</span>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-3 divide-y divide-ag-border">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => {
                setTab(tb.id)
                setMobileDetailOpen(true)
              }}
              className="w-full py-3.5 px-2 flex items-center justify-between gap-3 text-left active:bg-ag-active transition"
            >
              <span className="flex items-center gap-3 text-ag-text">
                <span className="shrink-0 text-ag-accent">{tb.icon}</span>
                <span>
                  <span className="block font-medium text-[15px]">{tb.label}</span>
                  <span className="block mt-1 text-[12.5px] text-ag-secondary">{tb.detail}</span>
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
      {isMobileViewport && (
        <div className="px-3 py-2 border-b border-ag-border bg-ag-bg flex items-center gap-2 shrink-0 select-none">
          <button
            type="button"
            onClick={() => void leaveDetail()}
            className="ag-toolbar-action"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="sr-only">{t(locale, 'settingsTitle')}</span>
          </button>
          <span className="text-[16px] font-medium text-ag-text truncate">
            {activeTabMeta.label}
          </span>
        </div>
      )}

      {/* Left Flat Navigation Sidebar (Desktop & Tablet >= 768px) */}
      <aside className="hidden md:flex w-[215px] lg:w-[248px] shrink-0 flex-col bg-ag-sidebar px-3 pt-3 pb-3 select-none">
        <div className="flex items-center gap-2 px-1 pb-4">
          <button
            type="button"
            onClick={() => void saveAndClose()}
            disabled={saving}
            className="ag-toolbar-action"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t(locale, 'settingsBack')}</span>
          </button>
          <span className="text-[14px] font-medium text-ag-text ml-1">
            {t(locale, 'settingsTitle')}
          </span>
        </div>

        <nav className="flex flex-col gap-1 overflow-y-auto no-scrollbar flex-1">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => void leaveDetail(tb.id)}
              aria-current={tab === tb.id ? 'page' : undefined}
              className="ag-settings-tab"
            >
              {tb.icon}
              <span>{tb.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main key={tab} className="flex-1 min-w-0 min-h-0 bg-ag-bg md:border-l border-ag-border overflow-y-auto">
          <div className="ag-settings-content max-w-[880px] w-full mx-auto px-5 md:px-7 lg:px-10 py-5 md:py-8 [overflow-wrap:anywhere]">
            {!isMobileViewport && (
              <h1 className="text-[26px] font-medium tracking-tight text-ag-text">
                {activeTabMeta.label}
              </h1>
            )}
            {tab === 'general' && (
              <>
                <section className="flex flex-wrap items-center gap-3 justify-between">
                  <h2 className="text-[14px] font-medium text-ag-text">{t(locale, 'languageLabel')}</h2>
                  <div className="w-[170px] max-w-full">
                    <MenuSelect
                      label={t(locale, 'languageLabel')}
                      value={locale}
                      onChange={(value) => setLocaleDraft(value as Locale)}
                      options={[
                        { value: 'zh_CN', label: '简体中文' },
                        { value: 'en_US', label: 'English' }
                      ]}
                    />
                  </div>
                </section>

                <section className="space-y-4">
                  <h2>{locale === 'zh_CN' ? '绘制与图层' : 'Drawing and layers'}</h2>
                  <div className="flex items-center justify-between gap-3 text-[13.5px] text-ag-text">
                    <span>{t(locale, 'selStabilizer')}</span>
                    <ToggleSwitch ariaLabel={t(locale, 'selStabilizer')} checked={stabEnabled} onChange={setStabEnabled} />
                  </div>
                  <div>
                    <div className="flex justify-between text-[12px] text-ag-secondary mb-1.5">
                      <span>{t(locale, 'selStabilizerStrength')}</span>
                      <span>{stabStrength}%</span>
                    </div>
                    <RangeSlider
                      min={5}
                      max={95}
                      value={stabStrength}
                      onChange={setStabStrength}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 text-[13.5px] text-ag-text">
                    <span>{t(locale, 'psdApplyStyles')}</span>
                    <ToggleSwitch ariaLabel={t(locale, 'psdApplyStyles')} checked={applyStylesDefault} onChange={setApplyStylesDefault} />
                  </div>
                </section>

                <section className="space-y-4">
                  <h2>{locale === 'zh_CN' ? '应用行为' : 'App behavior'}</h2>
                  {!isAndroid && (
                    <div className="flex items-center justify-between gap-3 text-[13.5px] text-ag-text">
                      <span>{t(locale, 'minimizeToTrayLabel')}</span>
                      <ToggleSwitch ariaLabel={t(locale, 'minimizeToTrayLabel')} checked={minimizeToTray} onChange={setMinimizeToTray} />
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3 text-[13.5px] text-ag-text">
                    <span>{t(locale, 'enableNotificationsLabel')}</span>
                    <ToggleSwitch
                      ariaLabel={t(locale, 'enableNotificationsLabel')} checked={enableSystemNotifications}
                      onChange={setEnableSystemNotifications}
                    />
                  </div>
                </section>

                <DefaultModelFields
                  kind="text"
                  locale={locale}
                  providers={textEligibleProviders}
                  provider={defaultTextProvider}
                  model={defaultTextModel}
                  onProviderChange={setDefaultTextProviderId}
                  onModelChange={setDefaultTextModel}
                />
                <DefaultModelFields
                  kind="image"
                  locale={locale}
                  providers={imageEligibleProviders}
                  provider={defaultImageProvider}
                  model={defaultImageModel}
                  onProviderChange={setDefaultImageProviderId}
                  onModelChange={setDefaultImageModel}
                />

                <section className="space-y-5">
                  <h2>{locale === 'zh_CN' ? '会话自动化' : 'Chat automation'}</h2>
                  {!isAndroid && (
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-[13.5px] font-medium text-ag-text">
                          {t(locale, 'autoMergePsdToggle')}
                        </div>
                        <p className="text-[12px] text-ag-muted">{t(locale, 'autoMergePsdDesc')}</p>
                      </div>
                      <ToggleSwitch
                        ariaLabel={t(locale, 'autoMergePsdToggle')} checked={autoMergePsdInAutoMode}
                        onChange={setAutoMergePsdInAutoMode}
                      />
                    </div>
                  )}

                  <div className="space-y-3 pt-2">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-[13.5px] font-medium text-ag-text">
                        {t(locale, 'autoCompactionToggle')}
                      </span>
                      <ToggleSwitch
                        ariaLabel={t(locale, 'autoCompactionToggle')} checked={autoCompactionEnabled}
                        onChange={setAutoCompactionEnabled}
                      />
                    </div>
                    {autoCompactionEnabled && (
                      <div className="flex items-center justify-between gap-4 pt-1">
                        <label className="text-[12.5px] text-ag-secondary">
                          {t(locale, 'compactionThresholdLabel')}
                        </label>
                        <NumberInput
                          value={compactionThresholdPercent}
                          min={30}
                          max={99}
                          step={5}
                          size="sm"
                          onChange={(val) => setCompactionThresholdPercent(val ?? 90)}
                          className="w-[104px]"
                        />
                      </div>
                    )}
                  </div>
                </section>

                <section className="space-y-5">
                  <h2 className="text-[14px] font-medium text-ag-text">
                    {locale === 'zh_CN' ? '故障转移设置' : 'Failover Settings'}
                  </h2>

                  {(['text', 'image'] as const).map((kind) => {
                    const list =
                      kind === 'text'
                        ? taskRouting.failoverTextList || []
                        : taskRouting.failoverImageList || []
                    const eligibleProvs =
                      kind === 'text' ? textEligibleProviders : imageEligibleProviders
                    const backupLabel = kind === 'text'
                      ? locale === 'zh_CN' ? '备用文本模型' : 'Backup Text Models'
                      : locale === 'zh_CN' ? '备用图像模型' : 'Backup Image Models'
                    const providerChoices = providerOptions(eligibleProvs, locale)
                    return (
                      <div key={kind} className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-[13px] font-medium text-ag-text">{backupLabel}</h3>
                          <button
                            type="button"
                            onClick={() => addFailoverEntry(kind)}
                            aria-label={`${locale === 'zh_CN' ? '添加' : 'Add '}${backupLabel}`}
                            className="ag-toolbar-action"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>{locale === 'zh_CN' ? '添加' : 'Add'}</span>
                          </button>
                        </div>

                        {list.length > 0 && (
                          <div className="divide-y divide-ag-border">
                            {list.map((entry, idx) => {
                              const rowProv = providers.find((p) => p.id === entry.providerId)
                              const rowLabel = `${backupLabel} ${idx + 1}`
                              return (
                                <div
                                  key={`${kind}_${idx}`}
                                  className="grid grid-cols-[1rem_minmax(0,1fr)_auto] sm:grid-cols-[1rem_minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2 py-2"
                                >
                                  <span className="text-[12px] text-ag-muted tabular-nums text-center">
                                    {idx + 1}
                                  </span>
                                  <MenuSelect
                                    label={`${rowLabel} · ${locale === 'zh_CN' ? '供应商' : 'Provider'}`}
                                    value={entry.providerId ?? ''}
                                    options={providerChoices}
                                    disabled={!providerChoices.length}
                                    placeholder="—"
                                    onChange={(providerId) => updateFailoverEntry(kind, idx, { providerId })}
                                  />
                                  <div className="col-start-2 col-end-4 row-start-2 sm:col-start-3 sm:row-start-1 min-w-0">
                                    <MenuCombo
                                      label={rowLabel}
                                      placeholder={locale === 'zh_CN' ? '选择或输入模型 ID' : 'Select or enter model ID'}
                                      value={entry.model ?? ''}
                                      searchable={false}
                                      options={modelOptions(enabledModelIds(rowProv, kind), kind)}
                                      onChange={(model) => updateFailoverEntry(kind, idx, { model })}
                                    />
                                  </div>
                                  <div className="flex items-center gap-0.5">
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      onClick={() => moveFailoverEntry(kind, idx, -1)}
                                      className="ag-toolbar-action"
                                      title={locale === 'zh_CN' ? '上移顺位' : 'Move up'}
                                    >
                                      <ChevronUp className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === list.length - 1}
                                      onClick={() => moveFailoverEntry(kind, idx, 1)}
                                      className="ag-toolbar-action"
                                      title={locale === 'zh_CN' ? '下移顺位' : 'Move down'}
                                    >
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => removeFailoverEntry(kind, idx)}
                                      className="ag-toolbar-action"
                                      title={t(locale, 'delete')}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </section>
                <GeneralAgentSettings locale={locale} enableOfficeTools={enableOfficeTools} />
              </>
            )}

            {tab === 'providers' && (
              <>
                <section className="space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h2 className="text-[14px] font-medium text-ag-text">
                      {locale === 'zh_CN' ? '供应商' : 'Providers'}
                      <span className="ml-2 text-[12px] tabular-nums text-ag-secondary">{providers.length}</span>
                    </h2>
                    <div className="flex flex-wrap gap-1">
                      <button type="button" onClick={handleAddProvider} className="ag-toolbar-action">
                        <Plus className="size-4" aria-hidden />
                        <span>{t(locale, 'addProviderBtn')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => { if (await saveDraft()) showToast(t(locale, 'savedToast')) }}
                        disabled={saving || !providers.length}
                        className="ag-toolbar-action ag-settings-highlight"
                      >
                        <Save className="size-4" aria-hidden />
                        <span>{locale === 'zh_CN' ? '保存' : 'Save'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <MenuSelect
                        label={locale === 'zh_CN' ? '供应商' : 'Providers'}
                        value={selectedProviderId}
                        options={providerOptions(providers, locale, true)}
                        disabled={!providers.length}
                        onChange={(id) => {
                          setSelectedProviderId(id)
                          setExpandedModelId('')
                          setFetchInfo(null)
                          setProviderNameMenuOpen(false)
                        }}
                      />
                    </div>
                    {selectedProvider && providers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDeleteProvider(selectedProvider.id)}
                        className="ag-toolbar-action shrink-0"
                        title={t(locale, 'providerDeleteConfirm')}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </section>

                {selectedProvider && (
                  <>
                    <section className="space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="min-w-0 space-y-1.5">
                          <div className="text-[12px] text-ag-secondary">
                            {t(locale, 'providerNameLabel')}
                          </div>
                          <MenuCombo
                            key={selectedProvider.id}
                            label={t(locale, 'providerNameLabel')}
                            value={selectedProvider.name}
                            open={providerNameMenuOpen}
                            onOpenChange={setProviderNameMenuOpen}
                            onChange={(name) => updateSelectedProvider((p) => ({ ...p, name }))}
                            onSelect={handleApplyProviderPreset}
                            placeholder={locale === 'zh_CN' ? '选择预设或输入自定义名称' : 'Pick preset or enter name'}
                            options={PROVIDER_PRESETS.map((preset) => ({
                              value: preset.name,
                              label: preset.name,
                              detail: preset.isLocal ? (locale === 'zh_CN' ? '本地' : 'Local') : undefined
                            }))}
                          />
                        </div>
                        <label className="min-w-0 space-y-1.5">
                          <span className="block text-[12px] text-ag-secondary">{t(locale, 'apiKeyLabel')}</span>
                          <input
                            type="password"
                            value={selectedProvider.apiKey}
                            onChange={(e) => {
                              const apiKey = e.target.value
                              credentialsEdited.current.add(selectedProvider.id)
                              updateSelectedProvider((p) => ({ ...p, apiKey }))
                            }}
                            placeholder={t(locale, 'apiKeyPlaceholder')}
                            className="w-full px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-borderStrong text-[13px] text-ag-text"
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                        <div className="min-w-0 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[13px] text-ag-text">
                              {t(locale, 'providerEnableTextLabel')}
                            </span>
                            <ToggleSwitch
                              size="sm"
                              ariaLabel={t(locale, 'providerEnableTextLabel')}
                              checked={selectedProvider.enableTextModels !== false}
                              onChange={(val) =>
                                updateSelectedProvider((p) => ({ ...p, enableTextModels: val }))
                              }
                            />
                          </div>
                          {selectedProvider.enableTextModels !== false && (
                            <MenuSelect
                              label={locale === 'zh_CN' ? '文本 API 协议' : 'Text API Protocol'}
                              width={320}
                              value={selectedProvider.textApiType}
                              onChange={(value) =>
                                updateSelectedProvider((p) => ({ ...p, textApiType: value as TextApiType }))
                              }
                              options={protocolOptions(locale, 'text')}
                            />
                          )}
                        </div>

                        <div className="min-w-0 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[13px] text-ag-text">
                              {t(locale, 'providerEnableImageLabel')}
                            </span>
                            <ToggleSwitch
                              size="sm"
                              ariaLabel={t(locale, 'providerEnableImageLabel')}
                              checked={selectedProvider.enableImageModels !== false}
                              onChange={(val) =>
                                updateSelectedProvider((p) => ({ ...p, enableImageModels: val }))
                              }
                            />
                          </div>
                          {selectedProvider.enableImageModels !== false && (
                            <MenuSelect
                              label={locale === 'zh_CN' ? '生图 API 协议' : 'Image API Protocol'}
                              width={320}
                              value={selectedProvider.imageApiType}
                              onChange={(value) =>
                                updateSelectedProvider((p) => ({ ...p, imageApiType: value as ImageApiType }))
                              }
                              options={protocolOptions(locale, 'image', true)}
                            />
                          )}
                        </div>
                      </div>

                      <div className="space-y-2.5 pt-1">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2 text-[12.5px] text-ag-secondary">
                            <Globe className="w-3.5 h-3.5" />
                            <span>{t(locale, 'customBaseUrlToggle')}</span>
                          </div>
                          <ToggleSwitch
                            size="sm"
                            ariaLabel={t(locale, 'customBaseUrlToggle')}
                            checked={selectedProvider.useCustomBaseUrl}
                            onChange={(val) =>
                              updateSelectedProvider((p) => ({ ...p, useCustomBaseUrl: val }))
                            }
                          />
                        </div>
                        {selectedProvider.useCustomBaseUrl && (
                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={selectedProvider.customBaseUrl}
                              aria-label={t(locale, 'customBaseUrlToggle')}
                              onChange={(e) => {
                                const customBaseUrl = e.target.value
                                updateSelectedProvider((p) => ({ ...p, customBaseUrl }))
                              }}
                              className="w-full px-3 py-2 rounded-md bg-ag-surface border border-ag-border text-[12.5px] text-ag-text"
                            />
                            {selectedProvider.customBaseUrl.trim() && (() => {
                              const check = validateEndpointBaseUrl(selectedProvider.customBaseUrl.trim())
                              if (!check.ok) {
                                return (
                                  <div className="text-[11.5px] text-ag-danger flex items-center gap-1.5">
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                    <span>{check.error}</span>
                                  </div>
                                )
                              }
                              if (check.isLocalLoopback) {
                                return (
                                  <div className="text-[11px] text-ag-success">
                                    {locale === 'zh_CN'
                                      ? '本地回环地址（允许 HTTP 离线直连，数据不出本机）'
                                      : 'Local loopback endpoint (offline HTTP permitted, zero cloud upload)'}
                                  </div>
                                )
                              }
                              return (
                                <div className="text-[11px] text-ag-warn">
                                  {locale === 'zh_CN'
                                    ? '自定义端点不由Aritsia负责，请确保仅填写您信任的服务商链接'
                                    : 'Custom endpoints are not maintained by Aritsia. Make sure you only enter URLs from providers you trust.'}
                                </div>
                              )
                            })()}
                          </div>
                        )}
                      </div>
                    </section>

                    <section className="space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <h3 className="text-[14px] font-medium text-ag-text">
                          {t(locale, 'providerModelsHeading')}
                        </h3>
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={checkingHealth}
                            onClick={() => void handleCheckProviderHealth(selectedProvider)}
                            className="ag-toolbar-action"
                          >
                            <Activity className={`w-3.5 h-3.5 ${checkingHealth ? 'animate-pulse text-ag-accent' : ''}`} />
                            <span>{locale === 'zh_CN' ? '连接健康体检' : 'Health Check'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={
                              fetching ||
                              (!selectedProvider.apiKey.trim() &&
                                selectedProvider.imageApiType !== 'comfyui' &&
                                selectedProvider.imageApiType !== 'sd_webui' &&
                                !validateEndpointBaseUrl(selectedProvider.customBaseUrl || '').isLocalLoopback)
                            }
                            onClick={() => handleFetchProviderModels(selectedProvider)}
                            className="ag-toolbar-action"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin' : ''}`} />
                            <span>{t(locale, 'providerFetchAllBtn')}</span>
                          </button>
                        </div>
                      </div>

                      {fetchInfo && (
                        <div
                          className={`text-[12px] px-3 py-1.5 rounded-lg border ${
                            fetchInfo.kind === 'ok'
                              ? 'bg-ag-success/10 dark:bg-ag-hover border-ag-success/25 text-ag-success'
                              : 'bg-ag-danger/10 dark:bg-ag-hover border-ag-danger/25 text-ag-danger'
                          }`}
                        >
                          {fetchInfo.text}
                        </div>
                      )}

                      <div className="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2">
                        <input
                          type="text"
                          aria-label={t(locale, 'providerAddModelPlaceholder')}
                          value={newModelId}
                          onChange={(e) => setNewModelId(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleManualAddModel()
                          }}
                          placeholder={t(locale, 'providerAddModelPlaceholder')}
                          className="col-span-2 sm:col-span-1 min-w-0 px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted"
                        />
                        <MenuSelect
                          compact
                          className="justify-self-start"
                          label={modelKindLabel}
                          value={newModelKind}
                          options={modelKinds}
                          onChange={(value) => setNewModelKind(value as ProviderModelEntry['kind'])}
                        />
                        <button
                          type="button"
                          onClick={handleManualAddModel}
                          className="ag-toolbar-action"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{t(locale, 'modelMgmtAddBtn')}</span>
                        </button>
                      </div>

                      <div className="divide-y divide-ag-border">
                        {selectedProvider.models.length === 0 ? (
                          <div className="py-8 text-center text-[12px] text-ag-muted">
                            {t(locale, 'noModelsFound')}
                          </div>
                        ) : (
                          selectedProvider.models.map((entry) => {
                            const canConfigure = entry.kind !== 'image'
                            const isExpanded = canConfigure && expandedModelId === entry.id
                            const profile = isExpanded
                              ? resolveModelProfile(entry.id, modelProfiles)
                              : null

                            const toggleModel = () => {
                              setExpandedModelId((cur) => cur === entry.id ? '' : entry.id)
                            }
                            return (
                              <div key={entry.id} className="py-2">
                                <div className="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={toggleModel}
                                    disabled={!canConfigure}
                                    aria-expanded={canConfigure ? isExpanded : undefined}
                                    title={entry.id}
                                    className="col-span-2 sm:col-span-1 flex min-w-0 items-center gap-2.5 text-left disabled:cursor-default"
                                  >
                                    <VendorIcon modelId={entry.id} isImage={entry.kind === 'image'} />
                                    <span
                                      className={`text-[13px] sm:truncate ${
                                        entry.enabled ? 'text-ag-text' : 'text-ag-muted line-through'
                                      }`}
                                    >
                                      {entry.id}
                                    </span>
                                  </button>
                                  <MenuSelect
                                    compact
                                    className="justify-self-start"
                                    label={`${entry.id} · ${modelKindLabel}`}
                                    value={entry.kind}
                                    options={modelKinds}
                                    onChange={(value) => {
                                      const kind = value as ProviderModelEntry['kind']
                                      updateSelectedProvider((p) => ({
                                        ...p,
                                        models: p.models.map((m) =>
                                          m.id === entry.id ? { ...m, kind } : m
                                        )
                                      }))
                                      if (kind === 'image' && isExpanded) setExpandedModelId('')
                                    }}
                                  />
                                  <div className="flex items-center gap-2">
                                    {canConfigure && (
                                      <button
                                        type="button"
                                        onClick={toggleModel}
                                        aria-expanded={isExpanded}
                                        className="ag-toolbar-action"
                                        title={t(locale, 'modelMgmtTitle')}
                                      >
                                        <SlidersHorizontal className="w-3.5 h-3.5" />
                                      </button>
                                    )}

                                    <ToggleSwitch
                                      size="sm"
                                      ariaLabel={entry.id}
                                      checked={entry.enabled}
                                      onChange={(val) =>
                                        updateSelectedProvider((p) => ({
                                          ...p,
                                          models: p.models.map((m) =>
                                            m.id === entry.id ? { ...m, enabled: val } : m
                                          )
                                        }))
                                      }
                                    />

                                    <button
                                      type="button"
                                      onClick={() => {
                                        updateSelectedProvider((p) => ({
                                          ...p,
                                          models: p.models.filter((m) => m.id !== entry.id)
                                        }))
                                        if (expandedModelId === entry.id) setExpandedModelId('')
                                      }}
                                      className="ag-toolbar-action"
                                      title={t(locale, 'delete')}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>

                                {/* Click-to-open Inline Context & Reasoning Settings Panel + Dedicated Save Button */}
                                {isExpanded && profile && (
                                  <div className="mt-2 mb-1 border-l-2 border-ag-borderStrong pl-3 sm:pl-5 py-2 space-y-4">
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                      <div className="space-y-2">
                                        <label className="block text-[12px] text-ag-secondary">
                                          {t(locale, 'contextLengthLabel')} (tokens)
                                        </label>
                                        <NumberInput
                                          value={profile.contextLength}
                                          allowEmpty
                                          placeholder={t(locale, 'contextLengthPlaceholder')}
                                          min={1024}
                                          step={4096}
                                          onChange={(val) =>
                                            updateModelProfileById(entry.id, (p) => ({
                                              ...p,
                                              contextLength:
                                                val !== undefined ? Math.max(1024, val) : undefined
                                            }))
                                          }
                                          className="w-full"
                                        />
                                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                                          {CONTEXT_LENGTH_PRESETS.map((preset) => (
                                            <button
                                              key={preset.label}
                                              type="button"
                                              onClick={() =>
                                                updateModelProfileById(entry.id, (p) => ({
                                                  ...p,
                                                  contextLength: preset.value
                                                }))
                                              }
                                              className={`px-2 py-0.5 rounded text-[11px] transition ${
                                                profile.contextLength === preset.value
                                                  ? 'bg-ag-active text-ag-accent font-medium'
                                                  : 'bg-ag-surface hover:bg-ag-hover text-ag-secondary hover:text-ag-text'
                                              }`}
                                            >
                                              {preset.label}
                                            </button>
                                          ))}
                                        </div>
                                      </div>

                                      <div className="space-y-2">
                                        <label className="block text-[12px] text-ag-secondary">
                                          {t(locale, 'maxOutputLengthLabel')} (tokens)
                                        </label>
                                        <NumberInput
                                          value={profile.maxOutputTokens}
                                          min={256}
                                          step={1024}
                                          onChange={(val) =>
                                            updateModelProfileById(entry.id, (p) => ({
                                              ...p,
                                              maxOutputTokens: Math.max(256, val ?? 16_384)
                                            }))
                                          }
                                          className="w-full"
                                        />
                                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                                          {MAX_OUTPUT_PRESETS.map((preset) => (
                                            <button
                                              key={preset.label}
                                              type="button"
                                              onClick={() =>
                                                updateModelProfileById(entry.id, (p) => ({
                                                  ...p,
                                                  maxOutputTokens: preset.value
                                                }))
                                              }
                                              className={`px-2 py-0.5 rounded text-[11px] transition ${
                                                profile.maxOutputTokens === preset.value
                                                  ? 'bg-ag-active text-ag-accent font-medium'
                                                  : 'bg-ag-surface hover:bg-ag-hover text-ag-secondary hover:text-ag-text'
                                              }`}
                                            >
                                              {preset.label}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    </div>

                                    <div className="pt-3 border-t border-ag-border space-y-3">
                                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                        <div>
                                          <label className="block text-[11px] text-ag-muted mb-1">
                                            {locale === 'zh_CN' ? '输入单价 ($/1M tok)' : 'Input ($/1M tok)'}
                                          </label>
                                          <input
                                            type="number"
                                            step="0.01"
                                            min="0"
                                            value={profile.pricing?.inputPerMillion ?? ''}
                                            onChange={(e) => {
                                              const v = e.target.value === '' ? undefined : Number(e.target.value)
                                              updateModelProfileById(entry.id, (p) => ({
                                                ...p,
                                                pricing: { ...(p.pricing || {}), inputPerMillion: v }
                                              }))
                                            }}
                                            placeholder="0.00"
                                            className="w-full px-2.5 py-1 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[11px] text-ag-muted mb-1">
                                            {locale === 'zh_CN' ? '输出单价 ($/1M tok)' : 'Output ($/1M tok)'}
                                          </label>
                                          <input
                                            type="number"
                                            step="0.01"
                                            min="0"
                                            value={profile.pricing?.outputPerMillion ?? ''}
                                            onChange={(e) => {
                                              const v = e.target.value === '' ? undefined : Number(e.target.value)
                                              updateModelProfileById(entry.id, (p) => ({
                                                ...p,
                                                pricing: { ...(p.pricing || {}), outputPerMillion: v }
                                              }))
                                            }}
                                            placeholder="0.00"
                                            className="w-full px-2.5 py-1 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[11px] text-ag-muted mb-1">
                                            {locale === 'zh_CN' ? 'RPM 限流（次/分）' : 'Rate Limit (RPM)'}
                                          </label>
                                          <input
                                            type="number"
                                            min="1"
                                            value={profile.rpmLimit ?? ''}
                                            onChange={(e) => {
                                              const v = e.target.value === '' ? undefined : Number(e.target.value)
                                              updateModelProfileById(entry.id, (p) => ({
                                                ...p,
                                                rpmLimit: v
                                              }))
                                            }}
                                            placeholder="Unlimited"
                                            className="w-full px-2.5 py-1 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                                          />
                                        </div>
                                      </div>

                                      <div className="flex items-center justify-between">
                                        <span className="text-[12.5px] text-ag-text">
                                          {t(locale, 'supportsReasoningLabel')}
                                        </span>
                                        <ToggleSwitch
                                          size="sm"
                                          checked={profile.supportsReasoning}
                                          onChange={(val) =>
                                            updateModelProfileById(entry.id, (p) => ({
                                              ...p,
                                              supportsReasoning: val
                                            }))
                                          }
                                        />
                                      </div>

                                      {profile.supportsReasoning && (
                                        <div className="space-y-2">
                                          <div className="flex items-center justify-between">
                                            <span className="text-[12px] text-ag-secondary">
                                              {t(locale, 'reasoningTiersLabel')}
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                updateModelProfileById(entry.id, (p) => ({
                                                  ...p,
                                                  reasoningLevels: [
                                                    ...p.reasoningLevels,
                                                    {
                                                      id: `tier_${Date.now()}`,
                                                      label: 'Extra High',
                                                      apiValue: 'xhigh'
                                                    }
                                                  ]
                                                }))
                                              }
                                              className="ag-toolbar-action"
                                            >
                                              <Plus className="w-3 h-3" />
                                              <span>{t(locale, 'reasoningTierAdd')}</span>
                                            </button>
                                          </div>

                                          <div className="space-y-1.5">
                                            {profile.reasoningLevels.map((lvl, idx) => (
                                              <div
                                                key={lvl.id}
                                                className="grid grid-cols-12 gap-2 items-center"
                                              >
                                                <input
                                                  type="text"
                                                  value={lvl.label}
                                                  onChange={(e) =>
                                                    updateModelProfileById(entry.id, (p) => {
                                                      const next = [...p.reasoningLevels]
                                                      next[idx] = {
                                                        ...next[idx],
                                                        label: e.target.value
                                                      }
                                                      return { ...p, reasoningLevels: next }
                                                    })
                                                  }
                                                  className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                                                />
                                                <input
                                                  type="text"
                                                  value={lvl.apiValue}
                                                  onChange={(e) =>
                                                    updateModelProfileById(entry.id, (p) => {
                                                      const next = [...p.reasoningLevels]
                                                      next[idx] = {
                                                        ...next[idx],
                                                        apiValue: e.target.value
                                                      }
                                                      return { ...p, reasoningLevels: next }
                                                    })
                                                  }
                                                  className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text font-mono"
                                                />
                                                <button
                                                  type="button"
                                                  disabled={profile.reasoningLevels.length <= 1}
                                                  onClick={() =>
                                                    updateModelProfileById(entry.id, (p) => ({
                                                      ...p,
                                                      reasoningLevels: p.reasoningLevels.filter(
                                                        (_, i) => i !== idx
                                                      )
                                                    }))
                                                  }
                                                  className="col-span-1 p-1.5 rounded-lg text-ag-muted hover:text-ag-danger hover:bg-ag-hover disabled:opacity-25 flex justify-center"
                                                >
                                                  <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                    </div>

                                    <div className="pt-2 flex justify-end">
                                      <button
                                        type="button"
                                        onClick={() => void handleSaveModelProfile(entry.id)}
                                        className="px-3.5 py-1.5 rounded-lg ag-primary-button font-medium text-[13px] flex items-center gap-1.5 transition"
                                      >
                                        <Save className="w-3.5 h-3.5" />
                                        <span>{t(locale, 'saveBtn')}</span>
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )
                          })
                        )}
                      </div>
                    </section>
                  </>
                )}
              </>
            )}

            {tab === 'extensions' && (
              <>
                <section className="divide-y divide-ag-border">
                  <BuiltInTools
                    title={t(locale, 'officeToolsSection')}
                    description={t(locale, 'officeToolsDesc')}
                    icon={FileText}
                    tools={[...OFFICE_READ_TOOLS, ...OFFICE_WRITE_TOOLS]}
                    enabled={enableOfficeTools}
                    onChange={setEnableOfficeTools}
                    locale={locale}
                  />
                  {(window.aritsia.platform === 'win32' || window.aritsia.platform === 'darwin') && (
                    <BuiltInTools
                      title={t(locale, 'adobeToolsSection')}
                      description={t(locale, 'adobeToolsDesc')}
                      icon={Wand2}
                      tools={[...ADOBE_READ_TOOLS, ...ADOBE_WRITE_TOOLS]}
                      enabled={enableAdobeTools}
                      onChange={setEnableAdobeTools}
                      locale={locale}
                    />
                  )}
                </section>

                <section
                  ref={workflowSection}
                  tabIndex={-1}
                  className="space-y-4 scroll-mt-6 outline-none"
                  aria-labelledby="settings-workflows-title"
                >
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <h2 id="settings-workflows-title" className="inline-flex items-center gap-2">
                      <Workflow className="size-4 text-ag-secondary" aria-hidden />
                      {locale === 'zh_CN' ? '工作流管理' : 'Workflow management'}
                    </h2>
                    <div className="flex items-center gap-1 flex-wrap">
                      <button
                        type="button"
                        className="ag-toolbar-action"
                        onClick={() => workflowImport.current!.click()}
                      >
                        <Upload className="size-4" aria-hidden />
                        {locale === 'zh_CN' ? '导入 JSON' : 'Import JSON'}
                      </button>
                      <input ref={workflowImport} type="file" accept=".json" onChange={handleImportWorkflowsJson} hidden />
                      <button
                        type="button"
                        onClick={handleExportAllWorkflows}
                        disabled={!customWorkflows.length}
                        className="ag-toolbar-action"
                      >
                        <Download className="size-4" aria-hidden />
                        {locale === 'zh_CN' ? '导出 JSON' : 'Export JSON'}
                      </button>
                      {!isAndroidPhone && (
                        <button
                          type="button"
                          onClick={() => void editWorkflow(null)}
                          className="ag-toolbar-action ag-settings-highlight"
                        >
                          <Plus className="size-4" aria-hidden />
                          {locale === 'zh_CN' ? '新建工作流' : 'New Workflow'}
                        </button>
                      )}
                    </div>
                  </div>
                  {!customWorkflows.length && (
                    <p className="text-[13px] text-ag-secondary">
                      {isAndroidPhone
                        ? locale === 'zh_CN' ? '导入工作流，即可在会话中使用。' : 'Import a workflow to use it in chat.'
                        : locale === 'zh_CN' ? '新建或导入工作流，即可在会话中使用。' : 'Create or import a workflow to use it in chat.'}
                    </p>
                  )}
                  <div className="divide-y divide-ag-border">
                    {customWorkflows.map((wf) => {
                      const modeName = t(locale, `mode_${wf.controlMode}_name` as TranslationKey)
                      const nodeCount = wf.nodes?.length ?? wf.steps.length
                      return (
                        <div key={wf.id} className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 py-3">
                          <div className="min-w-0 space-y-1">
                            <h3 className="text-sm font-medium text-ag-text">{wf.name}</h3>
                            <div className="flex items-center gap-1.5 text-xs text-ag-secondary">
                              <GitBranch className="size-3.5" aria-hidden />
                              {locale === 'zh_CN' ? `${nodeCount} 个节点` : `${nodeCount} nodes`} · {modeName}
                            </div>
                            {wf.description && <p className="text-xs text-ag-secondary">{wf.description}</p>}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {!isAndroidPhone && (
                              <button
                                type="button"
                                onClick={() => void editWorkflow(wf.id)}
                                className="ag-toolbar-action"
                              >
                                <Pencil className="size-3.5" aria-hidden />
                                {locale === 'zh_CN' ? '节点编辑' : 'Edit Nodes'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteWorkflow(wf.id)}
                              className="ag-toolbar-action"
                              title={t(locale, 'delete')}
                              aria-label={t(locale, 'delete') + ' ' + wf.name}
                            >
                              <Trash2 className="size-4 text-ag-danger" aria-hidden />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </section>

                {!isAndroid && (
                <section className="space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <h2 className="flex items-center gap-2"><Plug className="size-4 text-ag-secondary" aria-hidden />{t(locale, 'mcpTitle')}</h2>
                    <div className="flex items-center flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={importingMcpb}
                        onClick={handleImportMcpb}
                        className="ag-toolbar-action"
                      >
                        {importingMcpb ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Package className="w-3.5 h-3.5" />
                        )}
                        <span>{t(locale, 'mcpImportMcpb')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleAddCustomMcp}
                        className="ag-toolbar-action ag-settings-highlight"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t(locale, 'mcpAddCustom')}</span>
                      </button>
                    </div>
                  </div>

                  {mcpServers.length === 0 ? (
                    <div className="py-8 text-center text-[12.5px] text-ag-muted">
                      {t(locale, 'mcpNoServers')}
                    </div>
                  ) : (
                    <div className="divide-y divide-ag-border">
                      {mcpServers.map((srv) => {
                        const rt = mcpStates[srv.id]
                        const isExpanded = expandedMcpId === srv.id
                        const previewCmd = isExpanded
                          ? buildShellPreviewCommand(srv, defaultPlatformShell)
                          : ''

                        return (
                          <div key={srv.id} className="py-2">
                            <div className="flex items-center justify-between gap-2 px-1.5 py-1 rounded-lg hover:bg-ag-hover transition">
                              <div
                                onClick={() =>
                                  setExpandedMcpId((cur) => (cur === srv.id ? '' : srv.id))
                                }
                                className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    rt?.connected
                                      ? 'bg-ag-success'
                                      : rt?.error
                                        ? 'bg-ag-danger'
                                        : 'bg-ag-muted'
                                  }`}
                                />
                                <span
                                  className={`text-[13px] truncate ${
                                    srv.enabled ? 'text-ag-text' : 'text-ag-muted line-through'
                                  }`}
                                >
                                  {srv.displayName || srv.name}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-ag-surface text-[10.5px] text-ag-secondary border border-ag-border uppercase shrink-0">
                                  {srv.source}
                                </span>
                                <span className="text-[11px] text-ag-muted font-mono shrink-0">
                                  {srv.terminalShell || defaultPlatformShell}
                                </span>
                                {rt?.connected && (
                                  <span className="text-[11px] text-ag-success shrink-0">
                                    · {rt.tools.length} tools
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedMcpId((cur) => (cur === srv.id ? '' : srv.id))
                                  }
                                  className={`p-1 rounded-md transition ${
                                    isExpanded
                                      ? 'bg-ag-surface text-ag-text'
                                      : 'text-ag-muted hover:text-ag-text hover:bg-ag-hover'
                                  }`}
                                  title={t(locale, 'mcpTitle')}
                                >
                                  <SlidersHorizontal className="w-3.5 h-3.5" />
                                </button>

                                <ToggleSwitch
                                  size="sm"
                                  checked={srv.enabled}
                                  onChange={(val) =>
                                    updateMcpById(srv.id, (x) => ({ ...x, enabled: val }))
                                  }
                                />

                                <button
                                  type="button"
                                  onClick={() => handleDeleteMcp(srv.id)}
                                  className="p-1 text-ag-muted hover:text-ag-danger transition"
                                  title={t(locale, 'delete')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* Identical click-to-open inline panel + dedicated Save button */}
                            {isExpanded && (
                              <div className="mt-2 mb-1 border-l-2 border-ag-borderStrong pl-3 sm:pl-5 py-2 space-y-4">
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                  <div>
                                    <label className="block text-[11.5px] text-ag-secondary mb-1">
                                      {t(locale, 'mcpServerName')}
                                    </label>
                                    <input
                                      type="text"
                                      value={srv.displayName || srv.name}
                                      onChange={(e) =>
                                        updateMcpById(srv.id, (s) => ({
                                          ...s,
                                          name: e.target.value,
                                          displayName: e.target.value
                                        }))
                                      }
                                      className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[12.5px] text-ag-text"
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-[11.5px] text-ag-secondary mb-1">
                                      {t(locale, 'mcpCommandLabel')}
                                    </label>
                                    <input
                                      type="text"
                                      value={srv.command}
                                      onChange={(e) =>
                                        updateMcpById(srv.id, (s) => ({
                                          ...s,
                                          command: e.target.value
                                        }))
                                      }
                                      placeholder="npx / node / python / uvx"
                                      className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[12.5px] text-ag-text font-mono"
                                    />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="text-[11.5px] text-ag-secondary mb-1">
                                      {t(locale, 'mcpTerminalLabel')}
                                    </div>
                                    <MenuSelect
                                      compact
                                      label={t(locale, 'mcpTerminalLabel')}
                                      value={srv.terminalShell || defaultPlatformShell}
                                      options={availableShells.map((sh) => ({ value: sh, label: sh }))}
                                      onChange={(value) =>
                                        updateMcpById(srv.id, (s) => ({
                                          ...s,
                                          terminalShell: value as McpTerminalShell
                                        }))
                                      }
                                    />
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-ag-border">
                                  <div className="min-w-0 flex flex-wrap items-center gap-2 text-[12px]">
                                    <span className="text-ag-secondary">
                                      {locale === 'zh_CN' ? '信任等级' : 'Trust Level'}
                                    </span>
                                    <div className="min-w-0">
                                      <MenuSelect
                                        compact
                                        label={locale === 'zh_CN' ? '信任等级' : 'Trust Level'}
                                        value={srv.trustLevel || 'restricted'}
                                        onChange={(value) =>
                                          updateMcpById(srv.id, (s) => ({
                                            ...s,
                                            trustLevel: value as McpTrustLevel
                                          }))
                                        }
                                        options={[
                                          { value: 'restricted', label: locale === 'zh_CN' ? '需要批准' : 'Approval Required' },
                                          { value: 'trusted', label: locale === 'zh_CN' ? '允许运行' : 'Allow Run' },
                                          { value: 'untrusted', label: locale === 'zh_CN' ? '不允许运行' : 'Do Not Allow' }
                                        ]}
                                      />
                                    </div>
                                  </div>
                                  {srv.packageSha256 && (
                                    <span className="text-[10.5px] font-mono text-ag-muted">
                                      SHA-256: {srv.packageSha256.slice(0, 16)}…
                                    </span>
                                  )}
                                </div>

                                {srv.userConfigSchema && srv.userConfigSchema.length > 0 && (
                                  <div className="space-y-2 pt-3 border-t border-ag-border">
                                    <div className="text-[12px] font-medium text-ag-text">
                                      {t(locale, 'mcpUserConfigLabel')}
                                    </div>
                                    {srv.userConfigSchema.map((field) => (
                                      <div key={field.key} className="space-y-1">
                                        <label className="block text-[11.5px] text-ag-secondary">
                                          {field.title}
                                          {field.required && (
                                            <span className="text-ag-danger ml-1">*</span>
                                          )}
                                        </label>
                                        <input
                                          type={field.sensitive ? 'password' : 'text'}
                                          value={srv.userConfigValues?.[field.key] ?? ''}
                                          onChange={(e) =>
                                            updateMcpById(srv.id, (s) => ({
                                              ...s,
                                              userConfigValues: {
                                                ...(s.userConfigValues || {}),
                                                [field.key]: e.target.value
                                              }
                                            }))
                                          }
                                          placeholder={
                                            field.description || field.defaultValue || ''
                                          }
                                          className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[12.5px] text-ag-text"
                                        />
                                      </div>
                                    ))}
                                  </div>
                                )}

                                <div className="space-y-2 pt-3 border-t border-ag-border">
                                  <div className="flex items-center justify-between">
                                    <span className="text-[12px] font-medium text-ag-text">
                                      {t(locale, 'mcpArgsLabel')}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateMcpById(srv.id, (s) => ({
                                          ...s,
                                          args: [
                                            ...s.args,
                                            {
                                              id: `arg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                                              option: '',
                                              value: ''
                                            }
                                          ]
                                        }))
                                      }
                                      className="px-2 py-1 rounded-md bg-ag-surface hover:bg-ag-hover text-[11.5px] text-ag-text flex items-center gap-1"
                                    >
                                      <Plus className="w-3 h-3" />
                                      <span>{t(locale, 'mcpAddArg')}</span>
                                    </button>
                                  </div>
                                  {srv.args.map((arg, idx) => (
                                    <div
                                      key={arg.id}
                                      className="grid grid-cols-12 gap-2 items-center"
                                    >
                                      <input
                                        type="text"
                                        value={arg.option}
                                        onChange={(e) =>
                                          updateMcpById(srv.id, (s) => {
                                            const next = [...s.args]
                                            next[idx] = { ...next[idx], option: e.target.value }
                                            return { ...s, args: next }
                                          })
                                        }
                                        placeholder={t(locale, 'mcpArgOptionPlaceholder')}
                                        className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text font-mono placeholder:text-ag-muted"
                                      />
                                      <input
                                        type="text"
                                        value={arg.value}
                                        onChange={(e) =>
                                          updateMcpById(srv.id, (s) => {
                                            const next = [...s.args]
                                            next[idx] = { ...next[idx], value: e.target.value }
                                            return { ...s, args: next }
                                          })
                                        }
                                        placeholder={t(locale, 'mcpArgValuePlaceholder')}
                                        className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text font-mono placeholder:text-ag-muted"
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateMcpById(srv.id, (s) => ({
                                            ...s,
                                            args: s.args.filter((_, i) => i !== idx)
                                          }))
                                        }
                                        className="col-span-1 p-1 text-ag-muted hover:text-ag-danger flex justify-center"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  ))}
                                </div>

                                <div className="space-y-2 pt-3 border-t border-ag-border">
                                  <div className="flex items-center justify-between">
                                    <span className="text-[12px] font-medium text-ag-text">
                                      {t(locale, 'mcpEnvLabel')}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateMcpById(srv.id, (s) => ({
                                          ...s,
                                          env: [
                                            ...s.env,
                                            {
                                              id: `env_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                                              key: '',
                                              value: ''
                                            }
                                          ]
                                        }))
                                      }
                                      className="px-2 py-1 rounded-md bg-ag-surface hover:bg-ag-hover text-[11.5px] text-ag-text flex items-center gap-1"
                                    >
                                      <Plus className="w-3 h-3" />
                                      <span>{t(locale, 'mcpAddEnv')}</span>
                                    </button>
                                  </div>
                                  {srv.env.map((pair, idx) => (
                                    <div
                                      key={pair.id}
                                      className="grid grid-cols-12 gap-2 items-center"
                                    >
                                      <input
                                        type="text"
                                        value={pair.key}
                                        onChange={(e) =>
                                          updateMcpById(srv.id, (s) => {
                                            const next = [...s.env]
                                            next[idx] = { ...next[idx], key: e.target.value }
                                            return { ...s, env: next }
                                          })
                                        }
                                        placeholder={t(locale, 'mcpEnvKeyPlaceholder')}
                                        className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text font-mono placeholder:text-ag-muted"
                                      />
                                      <input
                                        type="text"
                                        value={pair.value}
                                        onChange={(e) =>
                                          updateMcpById(srv.id, (s) => {
                                            const next = [...s.env]
                                            next[idx] = { ...next[idx], value: e.target.value }
                                            return { ...s, env: next }
                                          })
                                        }
                                        placeholder={t(locale, 'mcpEnvValuePlaceholder')}
                                        className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text font-mono placeholder:text-ag-muted"
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateMcpById(srv.id, (s) => ({
                                            ...s,
                                            env: s.env.filter((_, i) => i !== idx)
                                          }))
                                        }
                                        className="col-span-1 p-1 text-ag-muted hover:text-ag-danger flex justify-center"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  ))}
                                </div>

                                <div className="space-y-1.5 pt-3 border-t border-ag-border">
                                  <div className="flex items-center justify-between">
                                    <span className="text-[12px] font-medium text-ag-text">
                                      {t(locale, 'mcpPwshPreviewLabel')}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopyCmd(srv.id, previewCmd)}
                                      className="px-2 py-0.5 rounded bg-ag-surface hover:bg-ag-hover text-[11px] text-ag-secondary hover:text-ag-text flex items-center gap-1"
                                    >
                                      {copiedCmdId === srv.id ? (
                                        <Check className="w-3 h-3 text-ag-success" />
                                      ) : (
                                        <Copy className="w-3 h-3" />
                                      )}
                                      <span>{t(locale, 'copy')}</span>
                                    </button>
                                  </div>
                                  <textarea
                                    readOnly
                                    rows={Math.min(6, Math.max(2, previewCmd.split('\n').length))}
                                    value={previewCmd}
                                    className="w-full bg-ag-surface px-3 py-2 text-xs font-mono text-ag-text whitespace-pre-wrap [overflow-wrap:anywhere] select-text resize-y"
                                  />
                                </div>

                                <div className="flex items-center justify-between gap-3 pt-2 flex-wrap">
                                  <div className="flex items-center gap-3 flex-wrap">
                                    <button
                                      type="button"
                                      disabled={testingMcpId === srv.id}
                                      onClick={() => handleTestMcp(srv)}
                                      className="px-3.5 py-1.5 rounded-lg bg-ag-surface hover:bg-ag-hover text-[12px] text-ag-text flex items-center gap-1.5 transition"
                                    >
                                      {testingMcpId === srv.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <RefreshCw className="w-3.5 h-3.5" />
                                      )}
                                      <span>
                                        {testingMcpId === srv.id
                                          ? t(locale, 'mcpTesting')
                                          : t(locale, 'mcpTestBtn')}
                                      </span>
                                    </button>

                                    {rt && (
                                      <span
                                        className={`text-[12px] ${
                                          rt.connected ? 'text-ag-success' : 'text-ag-danger'
                                        }`}
                                      >
                                        {rt.connected
                                          ? t(locale, 'mcpConnectedTools', {
                                              count: rt.tools.length
                                            })
                                          : rt.error || t(locale, 'mcpDisconnected')}
                                      </span>
                                    )}
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => void handleSaveMcpServer()}
                                    className="px-3.5 py-1.5 rounded-lg ag-primary-button font-medium text-[13px] flex items-center gap-1.5 transition"
                                  >
                                    <Save className="w-3.5 h-3.5" />
                                    <span>{t(locale, 'saveBtn')}</span>
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
                )}
              </>
            )}

            {tab === 'storage' && !isAndroid && (
              <>
                <section className="space-y-4">
                  <h2 className="text-[14px] font-medium text-ag-text">
                    {t(locale, 'storageLocationLabel')}
                  </h2>
                  <p className="text-[12.5px] text-ag-secondary leading-relaxed">
                    {t(locale, 'storageLocationDesc')}
                  </p>
                  <p className="text-[12.5px] text-ag-warn leading-relaxed">
                    {t(locale, 'storageLocationWarning')}
                  </p>

                  <div className="flex items-center gap-2 pt-2">
                    <input
                      type="text"
                      readOnly
                      value={settings.storageRoot}
                      className="flex-1 min-w-0 px-3 py-2 rounded-md bg-ag-surface border border-ag-border text-[12.5px] text-ag-text font-mono"
                    />
                    <button
                      type="button"
                      disabled={migrating}
                      onClick={handleChangeStorage}
                      className="px-3.5 py-2 rounded-[10px] ag-primary-button font-medium text-[13px] disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                    >
                      {migrating ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FolderOpen className="w-3.5 h-3.5" />
                      )}
                      <span>{t(locale, 'storageChangeBtn')}</span>
                    </button>
                  </div>

                  {migrateMsg && (
                    <div className="text-xs text-ag-accent py-1">
                      {migrateMsg}
                    </div>
                  )}

                  <div className="pt-2 text-[11.5px] font-mono text-ag-muted space-y-1">
                    <div>
                      {settings.storageRoot}
                      {pathSep}chat{pathSep}&lt;Workspace&gt;{pathSep}&lt;Session&gt;
                    </div>
                    <div>
                      {settings.storageRoot}
                      {pathSep}generated{pathSep}&lt;Workspace&gt;
                    </div>
                  </div>
                </section>

                {cacheStats && (
                  <section className="space-y-4">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h2 className="text-[14px] font-medium text-ag-text flex items-center gap-2">
                        <HardDrive className="w-4 h-4 text-ag-accent" />
                        <span>{locale === 'zh_CN' ? '缓存与备份' : 'Cache & Backups'}</span>
                      </h2>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => window.aritsia.shell.revealPath(cacheStats.cacheDir)}
                          className="ag-toolbar-action"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          <span>{locale === 'zh_CN' ? '打开缓存目录' : 'Open Folder'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleClearCache(false)}
                          className="ag-toolbar-action"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{locale === 'zh_CN' ? '清理缓存（保留 PSD 备份）' : 'Clear Cache'}</span>
                        </button>
                      </div>
                    </div>

                    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-y border-ag-border py-4">
                      {[
                        [locale === 'zh_CN' ? '总计占用' : 'Total', `${fmtMb(cacheStats.totalBytes)} (${cacheStats.fileCount})`],
                        [locale === 'zh_CN' ? 'PSD 提取图层' : 'PSD Layers', fmtMb(cacheStats.breakdown.psdLayersBytes)],
                        [locale === 'zh_CN' ? 'PSD 自动备份' : 'PSD Backups', fmtMb(cacheStats.breakdown.psdBackupsBytes)],
                        [locale === 'zh_CN' ? '办公文档渲染' : 'Office Renders', fmtMb(cacheStats.breakdown.officeRendersBytes)]
                      ].map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-xs text-ag-secondary">{label}</dt>
                          <dd className="mt-1 font-medium tabular-nums text-ag-text">{value}</dd>
                        </div>
                      ))}
                    </dl>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] text-ag-secondary">
                          {locale === 'zh_CN' ? '缓存 LRU 上限 (MB)' : 'Max Cache Quota (MB)'}
                        </span>
                        <NumberInput
                          min={100}
                          max={20480}
                          step={128}
                          size="sm"
                          value={settings.maxCacheMb ?? 1024}
                          onChange={(v) => void updateSettings({ maxCacheMb: v ?? 1024 })}
                          className="w-[110px]"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] text-ag-secondary">
                          {locale === 'zh_CN' ? '每个 PSD 保留备份份数' : 'PSD Backup Retention Count'}
                        </span>
                        <NumberInput
                          min={1}
                          max={20}
                          step={1}
                          size="sm"
                          value={settings.psdBackupRetention ?? 5}
                          onChange={(v) => void updateSettings({ psdBackupRetention: v ?? 5 })}
                          className="w-[88px]"
                        />
                      </div>
                    </div>
                  </section>
                )}

                <section className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[14px] font-medium text-ag-text">
                      {pythonStatus?.ready ? (
                        <CheckCircle2 className="w-4 h-4 text-ag-success" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-ag-danger" />
                      )}
                      <span>
                        {pythonStatus?.ready
                          ? t(locale, 'pythonStatusReady')
                          : t(locale, 'pythonStatusError')}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={refreshPythonStatus}
                      className="px-3 py-1.5 rounded-lg bg-ag-surface hover:bg-ag-hover text-[12px] text-ag-text flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{locale === 'zh_CN' ? '刷新' : 'Refresh'}</span>
                    </button>
                  </div>

                  <div className="space-y-1.5 text-[12px] font-mono text-ag-secondary pt-1">
                    <div>Python: {pythonStatus?.pythonVersion || 'N/A'}</div>
                    <div>Pillow: {pythonStatus?.pillowVersion || 'N/A'}</div>
                    <div>psd-tools: {pythonStatus?.psdToolsVersion || 'N/A'}</div>
                    <div className="break-all text-ag-muted">
                      Path: {pythonStatus?.pythonPath || 'N/A'}
                    </div>
                    {pythonStatus?.error && (
                      <div className="text-ag-danger pt-1">Error: {pythonStatus.error}</div>
                    )}
                  </div>
                </section>
              </>
            )}

            {tab === 'security' && <SecurityAuditPanel locale={locale} />}
          </div>
      </main>

      {/* S08: Pre-Import .mcpb Security Inspection Modal */}
      {pendingMcpbInspect && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-[520px] max-h-[85dvh] overflow-y-auto [overflow-wrap:anywhere] rounded-xl bg-ag-elevated shadow-panel p-5 space-y-4">
            <div className="flex items-center gap-2 text-ag-text">
              <ShieldCheck className="w-4 h-4 text-ag-warn" />
              <h3 className="text-[15px] font-medium">
                {locale === 'zh_CN' ? '导入 MCP 包前安全审查' : 'Pre-Import MCP Bundle Inspection'}
              </h3>
            </div>
            <div className="space-y-2 text-[12px] text-ag-secondary">
              <div>
                <span className="text-ag-muted">Package: </span>
                <span className="text-ag-text font-medium">{pendingMcpbInspect.info.displayName}</span>
                <span className="text-ag-muted"> ({pendingMcpbInspect.info.fileName})</span>
              </div>
              <div className="font-mono text-[11px] break-all">
                SHA-256: {pendingMcpbInspect.info.sha256}
              </div>
              <div className="p-2.5 rounded-lg bg-ag-bg border border-ag-border font-mono text-[11.5px] text-ag-text break-all">
                $ {pendingMcpbInspect.info.command} {pendingMcpbInspect.info.args.join(' ')}
              </div>
              {pendingMcpbInspect.info.envKeys.length > 0 && (
                <div>
                  <span className="text-ag-muted">Env Keys: </span>
                  <span className="font-mono">{pendingMcpbInspect.info.envKeys.join(', ')}</span>
                </div>
              )}
              {pendingMcpbInspect.info.dangerousWarning && (
                <div className="p-2.5 rounded-lg bg-ag-danger/15 dark:bg-ag-hover border border-ag-danger/35 text-ag-danger">
                  {pendingMcpbInspect.info.dangerousWarning}
                </div>
              )}
              <div className="text-[11px] text-ag-warn">
                {locale === 'zh_CN'
                  ? '导入后默认标记为「需要批准」信任等级，敏感调用将要求审批。'
                  : 'Imported bundles default to Approval Required trust level until elevated.'}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingMcpbInspect(null)}
                className="px-4 py-1.5 rounded-lg text-[12.5px] text-ag-secondary hover:text-ag-text hover:bg-ag-hover"
              >
                {t(locale, 'cancel')}
              </button>
              <button
                type="button"
                onClick={() => void confirmImportMcpb(pendingMcpbInspect.filePath)}
                className="px-4 py-1.5 rounded-full ag-primary-button font-medium text-[13px]"
              >
                {locale === 'zh_CN' ? '确认安全并导入' : 'Confirm & Import'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
