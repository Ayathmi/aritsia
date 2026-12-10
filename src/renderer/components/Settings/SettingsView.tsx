import React, { useEffect, useState } from 'react'
import {
  ArrowLeft,
  Sparkles,
  Server,
  HardDrive,
  Sliders,
  Terminal,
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
  AlertTriangle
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
  TextApiType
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
import { validateEndpointBaseUrl } from '@shared/security'
import { buildShellPreviewCommand, getDefaultMcpShell } from '@shared/mcp-utils'
import { ADOBE_READ_TOOLS, ADOBE_WRITE_TOOLS } from '@shared/agent-tools'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { RangeSlider } from '../ui/RangeSlider'
import { VendorIcon } from '../ui/VendorIcon'
import { NumberInput } from '../ui/NumberInput'
import { SecurityAuditPanel } from './SecurityAuditPanel'

type SettingsTab = 'defaults' | 'providers' | 'mcp' | 'security' | 'storage' | 'editor' | 'runtime'

const PROVIDER_PRESETS: Array<{
  label: string
  name: string
  textApiType: TextApiType
  imageApiType: ImageApiType
  useCustomBaseUrl: boolean
  customBaseUrl: string
  defaultModels?: ProviderModelEntry[]
}> = [
  {
    label: 'OpenAI',
    name: 'OpenAI',
    textApiType: 'responses',
    imageApiType: 'images',
    useCustomBaseUrl: false,
    customBaseUrl: OFFICIAL_OPENAI_BASE_URL
  },
  {
    label: 'Gemini / Nano Banana',
    name: 'Google Gemini (Nano Banana)',
    textApiType: 'chat_completions',
    imageApiType: 'gemini',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_GEMINI_BASE_URL,
    defaultModels: [
      { id: 'gemini-2.5-flash-image', enabled: true, kind: 'image' },
      { id: 'gemini-3-pro-image-preview', enabled: true, kind: 'image' },
      { id: 'gemini-3.1-flash-image-preview', enabled: true, kind: 'image' }
    ]
  },
  {
    label: 'Volcengine',
    name: '火山引擎方舟',
    textApiType: 'chat_completions',
    imageApiType: 'volcengine',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_VOLCENGINE_BASE_URL
  },
  {
    label: 'Bailian',
    name: '阿里云百炼',
    textApiType: 'chat_completions',
    imageApiType: 'bailian',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_BAILIAN_BASE_URL
  },
  {
    label: 'SCNet',
    name: '国家超算互联网 SCNet',
    textApiType: 'chat_completions',
    imageApiType: 'scnet',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_SCNET_BASE_URL
  },
  {
    label: 'Ollama (Local)',
    name: 'Local Ollama',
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
    label: 'ComfyUI (Local)',
    name: 'Local ComfyUI',
    textApiType: 'chat_completions',
    imageApiType: 'comfyui',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_COMFYUI_BASE_URL,
    defaultModels: [{ id: 'comfyui-default-checkpoint', enabled: true, kind: 'image' }]
  },
  {
    label: 'SD WebUI (Local)',
    name: 'Local SD WebUI / Forge',
    textApiType: 'chat_completions',
    imageApiType: 'sd_webui',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_SD_WEBUI_BASE_URL,
    defaultModels: [{ id: 'sd-webui-active-model', enabled: true, kind: 'image' }]
  }
]

export const SettingsView: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const pythonStatus = useAppStore((s) => s.pythonStatus)
  const closeSettingsView = useAppStore((s) => s.closeSettingsView)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const migrateStorage = useAppStore((s) => s.migrateStorage)
  const refreshPythonStatus = useAppStore((s) => s.refreshPythonStatus)
  const showToast = useAppStore((s) => s.showToast)

  const [tab, setTab] = useState<SettingsTab>('defaults')

  // Multi-provider & Default Models state
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [selectedProviderId, setSelectedProviderId] = useState<string>('')
  const [defaultTextProviderId, setDefaultTextProviderId] = useState<string>('')
  const [defaultTextModel, setDefaultTextModel] = useState<string>('')
  const [defaultImageProviderId, setDefaultImageProviderId] = useState<string>('')
  const [defaultImageModel, setDefaultImageModel] = useState<string>('')

  const [newModelId, setNewModelId] = useState<string>('')
  const [newModelKind, setNewModelKind] = useState<ProviderModelEntry['kind']>('text')
  const [modelProfiles, setModelProfiles] = useState<Record<string, ModelProfile>>({})
  const [expandedModelId, setExpandedModelId] = useState<string>('')

  // Auto-merge PSD & Context Compaction
  const [autoMergePsdInAutoMode, setAutoMergePsdInAutoMode] = useState(true)
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(true)
  const [compactionThresholdPercent, setCompactionThresholdPercent] = useState(90)

  // MCP & Adobe Tools
  const [enableAdobeTools, setEnableAdobeTools] = useState(true)
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([])
  const [expandedMcpId, setExpandedMcpId] = useState<string>('')
  const [mcpStates, setMcpStates] = useState<Record<string, McpServerRuntimeState>>({})
  const [availableShells, setAvailableShells] = useState<McpTerminalShell[]>([
    getDefaultMcpShell(window.aritsia.platform)
  ])
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null)
  const [importingMcpb, setImportingMcpb] = useState(false)
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null)

  // Appearance, Tray & Notifications
  const [localeDraft, setLocaleDraft] = useState<Locale>('zh_CN')
  const [stabEnabled, setStabEnabled] = useState(true)
  const [stabStrength, setStabStrength] = useState(55)
  const [applyStylesDefault, setApplyStylesDefault] = useState(true)
  const [minimizeToTray, setMinimizeToTray] = useState(true)
  const [enableSystemNotifications, setEnableSystemNotifications] = useState(true)

  const [fetching, setFetching] = useState(false)
  const [fetchInfo, setFetchInfo] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [checkingHealth, setCheckingHealth] = useState(false)
  const [taskRouting, setTaskRouting] = useState<TaskRoutingConfig>({})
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

  useEffect(() => {
    if (!settings) return
    const clonedProviders = structuredClone(settings.providers || []).map((p) => ({
      ...p,
      enableTextModels: p.enableTextModels !== false,
      enableImageModels: p.enableImageModels !== false
    }))
    setProviders(clonedProviders)
    setSelectedProviderId((prev) =>
      prev && clonedProviders.some((p) => p.id === prev) ? prev : clonedProviders[0]?.id || ''
    )
    setDefaultTextProviderId(settings.defaultTextProviderId || clonedProviders[0]?.id || '')
    setDefaultImageProviderId(settings.defaultImageProviderId || clonedProviders[0]?.id || '')
    setDefaultTextModel(settings.defaultTextModel || '')
    setDefaultImageModel(settings.defaultImageModel || '')
    setModelProfiles(structuredClone(settings.modelProfiles || {}))
    setAutoMergePsdInAutoMode(settings.autoMergePsdInAutoMode ?? true)
    setAutoCompactionEnabled(settings.autoCompactionEnabled ?? true)
    setCompactionThresholdPercent(settings.compactionThresholdPercent ?? 90)
    setEnableAdobeTools(settings.enableAdobeTools ?? true)
    setMcpServers(structuredClone(settings.mcpServers || []))
    setLocaleDraft(settings.locale)
    setStabEnabled(settings.stabilizer.enabled)
    setStabStrength(settings.stabilizer.strength)
    setApplyStylesDefault(settings.applyPsdStylesByDefault)
    setMinimizeToTray(settings.minimizeToTray ?? true)
    setEnableSystemNotifications(settings.enableSystemNotifications ?? true)
    setTaskRouting(structuredClone(settings.taskRouting || {}))
    setFetchInfo(null)
    setMigrateMsg(null)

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
  }, [settings])

  if (!settings) return null
  const locale = localeDraft || settings.locale
  const isAndroid = window.aritsia.platform === 'android'
  const pathSep = window.aritsia.platform === 'win32' ? '\\' : '/'
  const defaultPlatformShell = getDefaultMcpShell(window.aritsia.platform)

  const textEligibleProviders = providers.filter((p) => p.enableTextModels !== false)
  const imageEligibleProviders = providers.filter((p) => p.enableImageModels !== false)

  const selectedProvider = providers.find((p) => p.id === selectedProviderId) || null
  const defaultTextProvider =
    textEligibleProviders.find((p) => p.id === defaultTextProviderId) ||
    textEligibleProviders[0] ||
    null
  const defaultImageProvider =
    imageEligibleProviders.find((p) => p.id === defaultImageProviderId) ||
    imageEligibleProviders[0] ||
    null

  const enabledTextModelsForDefault = (defaultTextProvider?.models || []).filter(
    (m) => m.enabled && (m.kind === 'text' || m.kind === 'both')
  )
  const enabledImageModelsForDefault = (defaultImageProvider?.models || []).filter(
    (m) => m.enabled && (m.kind === 'image' || m.kind === 'both')
  )

  const updateSelectedProvider = (updater: (p: ProviderConfig) => ProviderConfig) => {
    if (!selectedProviderId) return
    setProviders((prev) => prev.map((p) => (p.id === selectedProviderId ? updater(p) : p)))
  }

  const handleAddProvider = (preset?: (typeof PROVIDER_PRESETS)[number]) => {
    const id = `prov_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
    const next: ProviderConfig = {
      id,
      name: preset ? preset.name : `Provider ${providers.length + 1}`,
      apiKey: preset?.label.includes('(Local)') ? 'local' : '',
      useCustomBaseUrl: preset ? preset.useCustomBaseUrl : false,
      customBaseUrl: preset ? preset.customBaseUrl : '',
      textApiType: preset ? preset.textApiType : 'responses',
      imageApiType: preset ? preset.imageApiType : 'images',
      enableTextModels:
        preset?.imageApiType === 'gemini' ||
        preset?.imageApiType === 'comfyui' ||
        preset?.imageApiType === 'sd_webui'
          ? false
          : true,
      enableImageModels: preset?.label === 'Ollama (Local)' ? false : true,
      models: preset?.defaultModels ? structuredClone(preset.defaultModels) : []
    }
    setProviders((prev) => [...prev, next])
    setSelectedProviderId(id)
    if (!defaultTextProviderId) setDefaultTextProviderId(id)
    if (!defaultImageProviderId) setDefaultImageProviderId(id)
  }

  const handleDeleteProvider = (id: string) => {
    setProviders((prev) => {
      const next = prev.filter((p) => p.id !== id)
      if (selectedProviderId === id) setSelectedProviderId(next[0]?.id || '')
      if (defaultTextProviderId === id) setDefaultTextProviderId(next[0]?.id || '')
      if (defaultImageProviderId === id) setDefaultImageProviderId(next[0]?.id || '')
      return next
    })
  }

  const handleFetchProviderModels = async (prov: ProviderConfig) => {
    setFetching(true)
    setFetchInfo(null)
    try {
      const fallbackUrl =
        prov.imageApiType !== 'images' && prov.imageApiType !== 'responses'
          ? getDefaultImageBaseUrl(prov.imageApiType)
          : OFFICIAL_OPENAI_BASE_URL
      const res = await window.aritsia.openai.fetchModels(
        {
          apiKey: prov.apiKey.trim(),
          useCustomBaseUrl: prov.useCustomBaseUrl,
          customBaseUrl: prov.customBaseUrl.trim(),
          imageApiType: prov.imageApiType
        },
        fallbackUrl
      )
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
      setModelProfiles((prev) => autoPopulateModelProfiles(allIds, prev))
      const imgCount = allIds.filter((id) => isImageModelId(id)).length
      setFetchInfo({
        kind: 'ok',
        text: t(locale, 'fetchModelsSuccess', {
          text: allIds.length - imgCount,
          image: imgCount
        })
      })
    } catch (err) {
      setFetchInfo({
        kind: 'err',
        text: t(locale, 'fetchModelsError', {
          error: err instanceof Error ? err.message : String(err)
        })
      })
    } finally {
      setFetching(false)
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
      setModelProfiles((prev) => autoPopulateModelProfiles([id], prev))
    }
    setNewModelId('')
  }

  const updateModelProfileById = (
    modelId: string,
    updater: (prev: ModelProfile) => ModelProfile
  ) => {
    setModelProfiles((prev) => ({
      ...prev,
      [modelId]: updater(resolveModelProfile(modelId, prev))
    }))
  }

  // Dedicated Save button for inline Model Context & Reasoning drawer
  const handleSaveModelProfile = async (modelId: string) => {
    const resolved = resolveModelProfile(modelId, modelProfiles)
    const nextProfiles = { ...modelProfiles, [modelId]: resolved }
    setModelProfiles(nextProfiles)
    await updateSettings({ modelProfiles: nextProfiles })
    showToast(t(locale, 'savedToast'))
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
    setCheckingHealth(true)
    setFetchInfo(null)
    try {
      const fallbackUrl =
        prov.imageApiType !== 'images' && prov.imageApiType !== 'responses'
          ? getDefaultImageBaseUrl(prov.imageApiType)
          : OFFICIAL_OPENAI_BASE_URL
      const res = await window.aritsia.openai.checkProviderHealth(
        {
          apiKey: prov.apiKey.trim(),
          useCustomBaseUrl: prov.useCustomBaseUrl,
          customBaseUrl: prov.customBaseUrl.trim(),
          imageApiType: prov.imageApiType
        },
        fallbackUrl
      )
      setFetchInfo({
        kind: res.ok ? 'ok' : 'err',
        text: `[${res.status.toUpperCase()}] ${res.message}`
      })
    } catch (err) {
      setFetchInfo({ kind: 'err', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setCheckingHealth(false)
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
      env: []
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

  // Auto-save when clicking top-left Back button (no separate Save Settings button in top bar)
  const handleBackAndAutoSave = async () => {
    if (saving) return
    setSaving(true)
    try {
      const allEnabledText = Array.from(
        new Set(
          providers
            .filter((p) => p.enableTextModels !== false)
            .flatMap((p) =>
              p.models
                .filter((m) => m.enabled && (m.kind === 'text' || m.kind === 'both'))
                .map((m) => m.id)
            )
        )
      )
      const allEnabledImg = Array.from(
        new Set(
          providers
            .filter((p) => p.enableImageModels !== false)
            .flatMap((p) =>
              p.models
                .filter((m) => m.enabled && (m.kind === 'image' || m.kind === 'both'))
                .map((m) => m.id)
            )
        )
      )

      const defTextP =
        textEligibleProviders.find((p) => p.id === defaultTextProviderId) ||
        textEligibleProviders[0] ||
        providers[0]
      const defImgP =
        imageEligibleProviders.find((p) => p.id === defaultImageProviderId) ||
        imageEligibleProviders[0] ||
        providers[0]

      await updateSettings({
        locale: localeDraft,
        providers,
        defaultTextProviderId: defTextP?.id || '',
        defaultImageProviderId: defImgP?.id || '',
        defaultTextModel: defaultTextModel.trim(),
        defaultImageModel: defaultImageModel.trim(),
        cachedTextModels: allEnabledText,
        cachedImageModels: allEnabledImg,
        modelProfiles,
        autoMergePsdInAutoMode,
        autoCompactionEnabled,
        compactionThresholdPercent: Math.max(30, Math.min(99, compactionThresholdPercent || 90)),
        enableAdobeTools,
        mcpServers,
        stabilizer: { enabled: stabEnabled, strength: stabStrength },
        applyPsdStylesByDefault: applyStylesDefault,
        minimizeToTray,
        enableSystemNotifications,
        taskRouting
      })
    } finally {
      setSaving(false)
      closeSettingsView()
    }
  }

  const allTabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'defaults', label: t(locale, 'settingsTabApi'), icon: <Sparkles className="w-4 h-4" /> },
    { id: 'providers', label: t(locale, 'settingsTabModels'), icon: <Server className="w-4 h-4" /> },
    { id: 'mcp', label: t(locale, 'settingsTabMcp'), icon: <Plug className="w-4 h-4" /> },
    {
      id: 'security',
      label: locale === 'zh_CN' ? '安全与审计' : 'Security & Audit',
      icon: <ShieldCheck className="w-4 h-4" />
    },
    { id: 'storage', label: t(locale, 'settingsTabStorage'), icon: <HardDrive className="w-4 h-4" /> },
    { id: 'editor', label: t(locale, 'settingsTabEditor'), icon: <Sliders className="w-4 h-4" /> },
    { id: 'runtime', label: t(locale, 'settingsTabRuntime'), icon: <Terminal className="w-4 h-4" /> }
  ]
  const tabs = isAndroid
    ? allTabs.filter((tb) => tb.id !== 'mcp' && tb.id !== 'storage')
    : allTabs

  return (
    /* Flat shell matching main interface: responsive top bar on phone, left sidebar on tablet/desktop */
    <div className="flex-1 flex flex-col md:flex-row min-w-0 min-h-0 overflow-hidden bg-ag-sidebar animate-ag-fade-up">
      {/* Left Flat Navigation Sidebar (Desktop/Tablet) / Top Bar (Mobile) */}
      <aside className="w-full md:w-[232px] shrink-0 flex flex-col bg-ag-sidebar px-3 pt-2 pb-2 md:pb-3 select-none">
        <div className="flex items-center gap-2 px-1 pb-2 md:pb-4">
          <button
            type="button"
            onClick={handleBackAndAutoSave}
            disabled={saving}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.07] transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t(locale, 'settingsBack')}</span>
          </button>
          <span className="text-[14px] font-medium text-white ml-1">
            {t(locale, 'settingsTitle')}
          </span>
        </div>

        <nav className="flex md:flex-col gap-1 overflow-x-auto md:overflow-y-auto no-scrollbar md:flex-1 pb-1 md:pb-0">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => setTab(tb.id)}
              className={`shrink-0 md:w-full flex items-center gap-2 md:gap-2.5 px-3 py-1.5 md:py-2 rounded-[10px] text-[12.5px] md:text-[13px] transition whitespace-nowrap ${
                tab === tb.id
                  ? 'bg-white/[0.1] text-white font-medium'
                  : 'text-ag-secondary hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              {tb.icon}
              <span>{tb.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      {/* Right: Single Main Page Rounded Rectangle — all inner sections flattened with generous whitespace */}
      <div className="flex-1 flex min-w-0 min-h-0 px-1.5 pb-1.5 md:pr-2 md:pb-2 pt-0.5 md:pl-0.5">
        <main className="flex-1 flex flex-col min-w-0 min-h-0 rounded-[16px] bg-ag-bg border border-white/[0.08] overflow-y-auto shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
          <div className="max-w-[840px] w-full mx-auto px-4 md:px-8 py-5 md:py-8 space-y-10">
            {/* TAB 1: 默认模型 */}
            {tab === 'defaults' && (
              <>
                <section className="space-y-4">
                  <h2 className="text-[14px] font-medium text-white">
                    {t(locale, 'textDefaultSection')}
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1.5">
                        {t(locale, 'defaultProviderLabel')}
                      </label>
                      <select
                        value={defaultTextProvider?.id || ''}
                        onChange={(e) => {
                          const pid = e.target.value
                          setDefaultTextProviderId(pid)
                          const p = textEligibleProviders.find((x) => x.id === pid)
                          const firstText = p?.models.find(
                            (m) => m.enabled && (m.kind === 'text' || m.kind === 'both')
                          )
                          if (firstText) setDefaultTextModel(firstText.id)
                        }}
                        className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                      >
                        {textEligibleProviders.length === 0 && <option value="">—</option>}
                        {textEligibleProviders.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1.5">
                        {t(locale, 'defaultTextModel')}
                      </label>
                      {enabledTextModelsForDefault.length > 0 ? (
                        <select
                          value={defaultTextModel}
                          onChange={(e) => setDefaultTextModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                        >
                          {!enabledTextModelsForDefault.some((m) => m.id === defaultTextModel) &&
                            defaultTextModel && (
                              <option value={defaultTextModel}>{defaultTextModel}</option>
                            )}
                          {enabledTextModelsForDefault.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={defaultTextModel}
                          onChange={(e) => setDefaultTextModel(e.target.value)}
                          placeholder="gpt-5 / gpt-4.1 / deepseek-reasoner"
                          className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                        />
                      )}
                    </div>
                  </div>
                </section>

                <section className="space-y-4">
                  <h2 className="text-[14px] font-medium text-white">
                    {t(locale, 'imageDefaultSection')}
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1.5">
                        {t(locale, 'defaultProviderLabel')}
                      </label>
                      <select
                        value={defaultImageProvider?.id || ''}
                        onChange={(e) => {
                          const pid = e.target.value
                          setDefaultImageProviderId(pid)
                          const p = imageEligibleProviders.find((x) => x.id === pid)
                          const firstImg = p?.models.find(
                            (m) => m.enabled && (m.kind === 'image' || m.kind === 'both')
                          )
                          if (firstImg) setDefaultImageModel(firstImg.id)
                        }}
                        className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                      >
                        {imageEligibleProviders.length === 0 && <option value="">—</option>}
                        {imageEligibleProviders.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1.5">
                        {t(locale, 'defaultImageModel')}
                      </label>
                      {enabledImageModelsForDefault.length > 0 ? (
                        <select
                          value={defaultImageModel}
                          onChange={(e) => setDefaultImageModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                        >
                          {!enabledImageModelsForDefault.some((m) => m.id === defaultImageModel) &&
                            defaultImageModel && (
                              <option value={defaultImageModel}>{defaultImageModel}</option>
                            )}
                          {enabledImageModelsForDefault.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={defaultImageModel}
                          onChange={(e) => setDefaultImageModel(e.target.value)}
                          placeholder="gpt-image-1.5 / doubao-seedream-4-0 / wan2.6-image"
                          className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                        />
                      )}
                    </div>
                  </div>
                </section>

                <section className="space-y-6">
                  {!isAndroid && (
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-[13.5px] font-medium text-white">
                          {t(locale, 'autoMergePsdToggle')}
                        </div>
                        <p className="text-[12px] text-ag-muted">{t(locale, 'autoMergePsdDesc')}</p>
                      </div>
                      <ToggleSwitch
                        checked={autoMergePsdInAutoMode}
                        onChange={setAutoMergePsdInAutoMode}
                      />
                    </div>
                  )}

                  <div className="space-y-3 pt-2">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-[13.5px] font-medium text-white">
                        {t(locale, 'autoCompactionToggle')}
                      </span>
                      <ToggleSwitch
                        checked={autoCompactionEnabled}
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

                {/* F09 & F10: Failover & Task Routing */}
                <section className="space-y-4">
                  <h2 className="text-[14px] font-medium text-white">
                    {locale === 'zh_CN' ? '任务路由与故障自动切换 (Failover)' : 'Task Routing & Failover'}
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1.5">
                        {locale === 'zh_CN' ? '备用生图模型（主模型失败时自动切换）' : 'Failover Backup Image Model'}
                      </label>
                      <input
                        type="text"
                        value={taskRouting.failoverImage?.model || ''}
                        onChange={(e) =>
                          setTaskRouting((prev) => ({
                            ...prev,
                            failoverImage: e.target.value.trim()
                              ? {
                                  providerId: defaultImageProviderId,
                                  model: e.target.value.trim()
                                }
                              : undefined
                          }))
                        }
                        placeholder="e.g. gpt-image-1 / doubao-seedream-3-0"
                        className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-ag-secondary mb-1.5">
                        {locale === 'zh_CN' ? '备用文本模型（主模型限流/故障切换）' : 'Failover Backup Text Model'}
                      </label>
                      <input
                        type="text"
                        value={taskRouting.failoverText?.model || ''}
                        onChange={(e) =>
                          setTaskRouting((prev) => ({
                            ...prev,
                            failoverText: e.target.value.trim()
                              ? {
                                  providerId: defaultTextProviderId,
                                  model: e.target.value.trim()
                                }
                              : undefined
                          }))
                        }
                        placeholder="e.g. gpt-4.1 / deepseek-chat"
                        className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white"
                      />
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* TAB 2: 供应商与模型管理 */}
            {tab === 'providers' && (
              <>
                <section className="space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h2 className="text-[14px] font-medium text-white">
                      {t(locale, 'providersTitle')}
                    </h2>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {PROVIDER_PRESETS.map((pr) => (
                        <button
                          key={pr.label}
                          type="button"
                          onClick={() => handleAddProvider(pr)}
                          className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[11.5px] text-ag-text transition"
                        >
                          + {pr.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleAddProvider()}
                        className="px-3 py-1 rounded-lg bg-white text-[#09090b] font-medium text-[11.5px] hover:bg-white/90 flex items-center gap-1 transition"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t(locale, 'addProviderBtn')}</span>
                      </button>
                    </div>
                  </div>

                  {/* Flat Provider Tabs Strip */}
                  <div className="flex flex-wrap gap-2">
                    {providers.map((p) => {
                      const selected = p.id === selectedProviderId
                      const enabledCount = p.models.filter((m) => m.enabled).length
                      return (
                        <div
                          key={p.id}
                          onClick={() => {
                            setSelectedProviderId(p.id)
                            setExpandedModelId('')
                            setFetchInfo(null)
                          }}
                          className={`px-3 py-1.5 rounded-[10px] border cursor-pointer flex items-center gap-2 transition ${
                            selected
                              ? 'bg-white/[0.1] border-white/25 text-white'
                              : 'bg-transparent border-white/[0.08] text-ag-secondary hover:bg-white/[0.05]'
                          }`}
                        >
                          <span className="text-[12.5px] font-medium">{p.name}</span>
                          <span className="text-[11px] text-ag-muted">
                            {enabledCount}/{p.models.length}
                          </span>
                          {providers.length > 1 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleDeleteProvider(p.id)
                              }}
                              className="p-0.5 text-ag-muted hover:text-red-400 transition"
                              title={t(locale, 'providerDeleteConfirm')}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>

                {selectedProvider && (
                  <>
                    {/* Provider Endpoint Config & Text/Image Enablement (Flat, no panel box) */}
                    <section className="space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-[12px] text-ag-secondary mb-1.5">
                            {t(locale, 'providerNameLabel')}
                          </label>
                          <input
                            type="text"
                            value={selectedProvider.name}
                            onChange={(e) =>
                              updateSelectedProvider((p) => ({ ...p, name: e.target.value }))
                            }
                            className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[12px] text-ag-secondary mb-1.5">
                            {t(locale, 'apiKeyLabel')}
                          </label>
                          <input
                            type="password"
                            value={selectedProvider.apiKey}
                            onChange={(e) =>
                              updateSelectedProvider((p) => ({ ...p, apiKey: e.target.value }))
                            }
                            placeholder={t(locale, 'apiKeyPlaceholder')}
                            className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                          />
                        </div>
                      </div>

                      {/* Item #4a: Separate toggles for Text Models and Image Models per provider */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[12.5px] text-white">
                              {t(locale, 'providerEnableTextLabel')}
                            </span>
                            <ToggleSwitch
                              size="sm"
                              checked={selectedProvider.enableTextModels !== false}
                              onChange={(val) =>
                                updateSelectedProvider((p) => ({ ...p, enableTextModels: val }))
                              }
                            />
                          </div>
                          {selectedProvider.enableTextModels !== false && (
                            <select
                              value={selectedProvider.textApiType}
                              onChange={(e) =>
                                updateSelectedProvider((p) => ({
                                  ...p,
                                  textApiType: e.target.value as TextApiType
                                }))
                              }
                              className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white"
                            >
                              <option value="responses">{t(locale, 'apiTypeResponses')}</option>
                              <option value="chat_completions">{t(locale, 'apiTypeChat')}</option>
                            </select>
                          )}
                        </div>

                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[12.5px] text-white">
                              {t(locale, 'providerEnableImageLabel')}
                            </span>
                            <ToggleSwitch
                              size="sm"
                              checked={selectedProvider.enableImageModels !== false}
                              onChange={(val) =>
                                updateSelectedProvider((p) => ({ ...p, enableImageModels: val }))
                              }
                            />
                          </div>
                          {selectedProvider.enableImageModels !== false && (
                            <select
                              value={selectedProvider.imageApiType}
                              onChange={(e) =>
                                updateSelectedProvider((p) => ({
                                  ...p,
                                  imageApiType: e.target.value as ImageApiType
                                }))
                              }
                              className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white"
                            >
                              <option value="images">{t(locale, 'apiTypeImages')}</option>
                              <option value="responses">{t(locale, 'apiTypeResponsesImage')}</option>
                              <option value="volcengine">{t(locale, 'apiTypeVolcengine')}</option>
                              <option value="bailian">{t(locale, 'apiTypeBailian')}</option>
                              <option value="scnet">{t(locale, 'apiTypeScnet')}</option>
                              <option value="gemini">{t(locale, 'apiTypeGemini')}</option>
                              <option value="comfyui">ComfyUI (Local)</option>
                              <option value="sd_webui">SD WebUI / Forge (Local)</option>
                            </select>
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
                              onChange={(e) =>
                                updateSelectedProvider((p) => ({
                                  ...p,
                                  customBaseUrl: e.target.value
                                }))
                              }
                              placeholder={t(locale, 'customBaseUrlPlaceholder')}
                              className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white"
                            />
                            {selectedProvider.customBaseUrl.trim() && (() => {
                              const check = validateEndpointBaseUrl(selectedProvider.customBaseUrl.trim())
                              if (!check.ok) {
                                return (
                                  <div className="text-[11.5px] text-rose-300 flex items-center gap-1.5">
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                    <span>{check.error}</span>
                                  </div>
                                )
                              }
                              if (check.isLocalLoopback) {
                                return (
                                  <div className="text-[11px] text-emerald-300/90">
                                    {locale === 'zh_CN'
                                      ? '本地回环地址（允许 HTTP 离线直连，数据不出本机）'
                                      : 'Local loopback endpoint (offline HTTP permitted, zero cloud upload)'}
                                  </div>
                                )
                              }
                              return (
                                <div className="text-[11px] text-amber-200/80">
                                  {locale === 'zh_CN'
                                    ? '自定义 HTTPS 端点：请仅填写可信服务商或企业内网代理，避免凭证泄露'
                                    : 'Custom HTTPS endpoint: verify you trust this host before sending API keys'}
                                </div>
                              )
                            })()}
                          </div>
                        )}
                      </div>
                    </section>

                    {/* Models List with Inline Click-to-Expand Context & Reasoning Drawer (Item #2) */}
                    <section className="space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <h3 className="text-[13.5px] font-medium text-white">
                          {t(locale, 'providerModelsHeading')}
                        </h3>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={checkingHealth}
                            onClick={() => void handleCheckProviderHealth(selectedProvider)}
                            className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[12px] text-ag-text flex items-center gap-1.5 disabled:opacity-40 transition"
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
                            className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1.5 disabled:opacity-40 transition"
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
                              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                              : 'bg-red-500/10 border-red-500/25 text-red-300'
                          }`}
                        >
                          {fetchInfo.text}
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={newModelId}
                          onChange={(e) => setNewModelId(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleManualAddModel()
                          }}
                          placeholder={t(locale, 'providerAddModelPlaceholder')}
                          className="flex-1 px-3 py-1.5 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white placeholder:text-ag-muted"
                        />
                        <select
                          value={newModelKind}
                          onChange={(e) =>
                            setNewModelKind(e.target.value as ProviderModelEntry['kind'])
                          }
                          className="px-2.5 py-1.5 rounded-[10px] bg-[#13141a] border border-ag-border text-[12px] text-white"
                        >
                          <option value="text">{t(locale, 'providerAddModelKindText')}</option>
                          <option value="image">{t(locale, 'providerAddModelKindImage')}</option>
                          <option value="both">{t(locale, 'providerAddModelKindBoth')}</option>
                        </select>
                        <button
                          type="button"
                          onClick={handleManualAddModel}
                          className="px-3 py-1.5 rounded-[10px] bg-white/[0.08] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1 transition"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{t(locale, 'modelMgmtAddBtn')}</span>
                        </button>
                      </div>

                      {/* Flat Model Rows + Inline Expandable Context & Reasoning Drawer */}
                      <div className="divide-y divide-white/[0.06]">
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

                            return (
                              <div key={entry.id} className="py-2">
                                <div className="flex items-center justify-between gap-2 px-1.5 py-1 rounded-lg hover:bg-white/[0.03] transition">
                                  <div
                                    onClick={() => {
                                      if (canConfigure) {
                                        setExpandedModelId((cur) =>
                                          cur === entry.id ? '' : entry.id
                                        )
                                      }
                                    }}
                                    className={`flex items-center gap-2.5 min-w-0 flex-1 ${
                                      canConfigure ? 'cursor-pointer' : ''
                                    }`}
                                  >
                                    <VendorIcon
                                      modelId={entry.id}
                                      isImage={entry.kind === 'image'}
                                      className="w-3.5 h-3.5"
                                    />
                                    <span
                                      className={`text-[13px] truncate ${
                                        entry.enabled ? 'text-white' : 'text-ag-muted line-through'
                                      }`}
                                    >
                                      {entry.id}
                                    </span>
                                    <select
                                      value={entry.kind}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) => {
                                        const nextKind = e.target
                                          .value as ProviderModelEntry['kind']
                                        updateSelectedProvider((p) => ({
                                          ...p,
                                          models: p.models.map((m) =>
                                            m.id === entry.id ? { ...m, kind: nextKind } : m
                                          )
                                        }))
                                        if (nextKind === 'image' && expandedModelId === entry.id) {
                                          setExpandedModelId('')
                                        }
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[10.5px] text-ag-secondary border border-white/[0.06]"
                                    >
                                      <option value="text">
                                        {t(locale, 'providerAddModelKindText')}
                                      </option>
                                      <option value="image">
                                        {t(locale, 'providerAddModelKindImage')}
                                      </option>
                                      <option value="both">
                                        {t(locale, 'providerAddModelKindBoth')}
                                      </option>
                                    </select>
                                  </div>

                                  <div className="flex items-center gap-2.5 shrink-0">
                                    {canConfigure && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedModelId((cur) =>
                                            cur === entry.id ? '' : entry.id
                                          )
                                        }
                                        className={`p-1 rounded-md transition ${
                                          isExpanded
                                            ? 'bg-white/[0.14] text-white'
                                            : 'text-ag-muted hover:text-white hover:bg-white/[0.06]'
                                        }`}
                                        title={t(locale, 'modelMgmtTitle')}
                                      >
                                        <SlidersHorizontal className="w-3.5 h-3.5" />
                                      </button>
                                    )}

                                    <ToggleSwitch
                                      size="sm"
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
                                      className="p-1 text-ag-muted hover:text-red-400 transition"
                                      title={t(locale, 'delete')}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>

                                {/* Click-to-open Inline Context & Reasoning Settings Panel + Dedicated Save Button */}
                                {isExpanded && profile && (
                                  <div className="mt-2 mb-1 rounded-[12px] bg-[#13141a] border border-white/[0.09] p-4 space-y-4 animate-ag-fade-up">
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
                                                  ? 'bg-white text-[#09090b] font-medium'
                                                  : 'bg-white/[0.06] hover:bg-white/[0.12] text-ag-secondary hover:text-white'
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
                                                  ? 'bg-white text-[#09090b] font-medium'
                                                  : 'bg-white/[0.06] hover:bg-white/[0.12] text-ag-secondary hover:text-white'
                                              }`}
                                            >
                                              {preset.label}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    </div>

                                    <div className="pt-3 border-t border-white/[0.07] space-y-3">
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
                                            className="w-full px-2.5 py-1 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white"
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
                                            className="w-full px-2.5 py-1 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white"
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
                                            className="w-full px-2.5 py-1 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white"
                                          />
                                        </div>
                                      </div>

                                      <div className="flex items-center justify-between">
                                        <span className="text-[12.5px] text-white">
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
                                              className="px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[11.5px] text-white flex items-center gap-1 transition"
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
                                                  className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white"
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
                                                  className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white font-mono"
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
                                                  className="col-span-1 p-1.5 rounded-lg text-ag-muted hover:text-red-400 hover:bg-white/[0.06] disabled:opacity-25 flex justify-center"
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
                                        className="px-3.5 py-1.5 rounded-lg bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1.5 transition"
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

            {/* TAB 3: MCP工具 (Item #3: Identical inline expandable row + drawer style as Model rows) */}
            {tab === 'mcp' && (
              <>
                <section className="space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-[14px] font-medium text-white">
                        <Wand2 className="w-4 h-4 text-ag-secondary" />
                        <span>{t(locale, 'adobeToolsSection')}</span>
                      </div>
                      <p className="text-[12px] text-ag-muted">{t(locale, 'adobeToolsDesc')}</p>
                    </div>
                    <ToggleSwitch checked={enableAdobeTools} onChange={setEnableAdobeTools} />
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {[...ADOBE_READ_TOOLS, ...ADOBE_WRITE_TOOLS].map((toolName) => (
                      <span
                        key={toolName}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-mono border ${
                          enableAdobeTools
                            ? 'bg-white/[0.04] border-white/[0.08] text-ag-secondary'
                            : 'bg-transparent border-white/[0.04] text-ag-muted opacity-50'
                        }`}
                      >
                        {toolName}
                      </span>
                    ))}
                  </div>
                </section>

                <section className="space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <h2 className="text-[14px] font-medium text-white">{t(locale, 'mcpTitle')}</h2>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={importingMcpb}
                        onClick={handleImportMcpb}
                        className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] border border-white/10 text-[12px] text-white flex items-center gap-1.5 transition"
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
                        className="px-3 py-1.5 rounded-lg bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1 transition"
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
                    <div className="divide-y divide-white/[0.06]">
                      {mcpServers.map((srv) => {
                        const rt = mcpStates[srv.id]
                        const isExpanded = expandedMcpId === srv.id
                        const previewCmd = isExpanded
                          ? buildShellPreviewCommand(srv, defaultPlatformShell)
                          : ''

                        return (
                          <div key={srv.id} className="py-2">
                            <div className="flex items-center justify-between gap-2 px-1.5 py-1 rounded-lg hover:bg-white/[0.03] transition">
                              <div
                                onClick={() =>
                                  setExpandedMcpId((cur) => (cur === srv.id ? '' : srv.id))
                                }
                                className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    rt?.connected
                                      ? 'bg-emerald-400'
                                      : rt?.error
                                        ? 'bg-red-400'
                                        : 'bg-ag-muted'
                                  }`}
                                />
                                <span
                                  className={`text-[13px] truncate ${
                                    srv.enabled ? 'text-white' : 'text-ag-muted line-through'
                                  }`}
                                >
                                  {srv.displayName || srv.name}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[10.5px] text-ag-secondary border border-white/[0.06] uppercase shrink-0">
                                  {srv.source}
                                </span>
                                <span className="text-[11px] text-ag-muted font-mono shrink-0">
                                  {srv.terminalShell || defaultPlatformShell}
                                </span>
                                {rt?.connected && (
                                  <span className="text-[11px] text-emerald-300/90 shrink-0">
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
                                      ? 'bg-white/[0.14] text-white'
                                      : 'text-ag-muted hover:text-white hover:bg-white/[0.06]'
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
                                  className="p-1 text-ag-muted hover:text-red-400 transition"
                                  title={t(locale, 'delete')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* Identical click-to-open inline panel + dedicated Save button */}
                            {isExpanded && (
                              <div className="mt-2 mb-1 rounded-[12px] bg-[#13141a] border border-white/[0.09] p-4 space-y-4 animate-ag-fade-up">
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
                                      className="w-full px-3 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white"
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
                                      className="w-full px-3 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-[11.5px] text-ag-secondary mb-1">
                                      {t(locale, 'mcpTerminalLabel')}
                                    </label>
                                    <select
                                      value={srv.terminalShell || defaultPlatformShell}
                                      onChange={(e) =>
                                        updateMcpById(srv.id, (s) => ({
                                          ...s,
                                          terminalShell: e.target.value as McpTerminalShell
                                        }))
                                      }
                                      className="w-full px-3 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
                                    >
                                      {availableShells.map((sh) => (
                                        <option key={sh} value={sh}>
                                          {sh}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </div>

                                {/* S07: MCP Trust Level & Package SHA-256 Fingerprint */}
                                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
                                  <div className="flex items-center gap-2 text-[12px]">
                                    <span className="text-ag-secondary">
                                      {locale === 'zh_CN' ? '信任等级 (S07)' : 'Trust Level'}
                                    </span>
                                    <select
                                      value={srv.trustLevel || 'restricted'}
                                      onChange={(e) =>
                                        updateMcpById(srv.id, (s) => ({
                                          ...s,
                                          trustLevel: e.target.value as McpTrustLevel
                                        }))
                                      }
                                      className="px-2.5 py-1 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white"
                                    >
                                      <option value="restricted">
                                        {locale === 'zh_CN' ? '受限 (默认，敏感工具需审批)' : 'Restricted (Default)'}
                                      </option>
                                      <option value="trusted">
                                        {locale === 'zh_CN' ? '可信 (常规自动放行)' : 'Trusted'}
                                      </option>
                                      <option value="untrusted">
                                        {locale === 'zh_CN' ? '不可信 (禁用执行)' : 'Untrusted (Blocked)'}
                                      </option>
                                    </select>
                                  </div>
                                  {srv.packageSha256 && (
                                    <span className="text-[10.5px] font-mono text-ag-muted">
                                      SHA-256: {srv.packageSha256.slice(0, 16)}…
                                    </span>
                                  )}
                                </div>

                                {srv.userConfigSchema && srv.userConfigSchema.length > 0 && (
                                  <div className="space-y-2 pt-3 border-t border-white/[0.07]">
                                    <div className="text-[12px] font-medium text-ag-text">
                                      {t(locale, 'mcpUserConfigLabel')}
                                    </div>
                                    {srv.userConfigSchema.map((field) => (
                                      <div key={field.key} className="space-y-1">
                                        <label className="block text-[11.5px] text-ag-secondary">
                                          {field.title}
                                          {field.required && (
                                            <span className="text-red-400 ml-1">*</span>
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
                                          className="w-full px-3 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white"
                                        />
                                      </div>
                                    ))}
                                  </div>
                                )}

                                <div className="space-y-2 pt-3 border-t border-white/[0.07]">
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
                                      className="px-2 py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.13] text-[11.5px] text-white flex items-center gap-1"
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
                                        className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white font-mono placeholder:text-ag-muted"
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
                                        className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white font-mono placeholder:text-ag-muted"
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateMcpById(srv.id, (s) => ({
                                            ...s,
                                            args: s.args.filter((_, i) => i !== idx)
                                          }))
                                        }
                                        className="col-span-1 p-1 text-ag-muted hover:text-red-400 flex justify-center"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  ))}
                                </div>

                                <div className="space-y-2 pt-3 border-t border-white/[0.07]">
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
                                      className="px-2 py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.13] text-[11.5px] text-white flex items-center gap-1"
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
                                        className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white font-mono placeholder:text-ag-muted"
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
                                        className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-white font-mono placeholder:text-ag-muted"
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateMcpById(srv.id, (s) => ({
                                            ...s,
                                            env: s.env.filter((_, i) => i !== idx)
                                          }))
                                        }
                                        className="col-span-1 p-1 text-ag-muted hover:text-red-400 flex justify-center"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  ))}
                                </div>

                                <div className="space-y-1.5 pt-3 border-t border-white/[0.07]">
                                  <div className="flex items-center justify-between">
                                    <span className="text-[12px] font-medium text-ag-text">
                                      {t(locale, 'mcpPwshPreviewLabel')}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopyCmd(srv.id, previewCmd)}
                                      className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-ag-secondary hover:text-white flex items-center gap-1"
                                    >
                                      {copiedCmdId === srv.id ? (
                                        <Check className="w-3 h-3 text-emerald-400" />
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
                                    className="w-full px-3 py-2 rounded-[10px] bg-[#09090c] border border-white/[0.08] text-[11.5px] font-mono text-[#a8c7fa] focus:outline-none select-text resize-none cursor-default"
                                  />
                                </div>

                                <div className="flex items-center justify-between gap-3 pt-2 flex-wrap">
                                  <div className="flex items-center gap-3 flex-wrap">
                                    <button
                                      type="button"
                                      disabled={testingMcpId === srv.id}
                                      onClick={() => handleTestMcp(srv)}
                                      className="px-3.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1.5 transition"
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
                                          rt.connected ? 'text-emerald-300' : 'text-red-300'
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
                                    className="px-3.5 py-1.5 rounded-lg bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1.5 transition"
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
              </>
            )}

            {/* TAB 4: 存储与路径 (Desktop only) */}
            {tab === 'storage' && !isAndroid && (
              <section className="space-y-4">
                <h2 className="text-[14px] font-medium text-white">
                  {t(locale, 'storageLocationLabel')}
                </h2>
                <p className="text-[12.5px] text-ag-secondary leading-relaxed">
                  {t(locale, 'storageLocationDesc')}
                </p>
                <p className="text-[12.5px] text-amber-300/90 leading-relaxed">
                  {t(locale, 'storageLocationWarning')}
                </p>

                <div className="flex items-center gap-2 pt-2">
                  <input
                    type="text"
                    readOnly
                    value={settings.storageRoot}
                    className="flex-1 min-w-0 px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white font-mono"
                  />
                  {!isAndroid && (
                    <button
                      type="button"
                      disabled={migrating}
                      onClick={handleChangeStorage}
                      className="px-3.5 py-2 rounded-[10px] bg-white text-[#09090b] font-medium text-[12.5px] hover:bg-white/90 disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                    >
                      {migrating ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FolderOpen className="w-3.5 h-3.5" />
                      )}
                      <span>{t(locale, 'storageChangeBtn')}</span>
                    </button>
                  )}
                </div>

                {migrateMsg && (
                  <div className="text-[12px] text-ag-accent bg-ag-accent/10 border border-ag-accent/25 rounded-lg px-3 py-2">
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
            )}

            {/* TAB 5: 界面与绘制 */}
            {tab === 'editor' && (
              <>
                <section className="space-y-3">
                  <label className="block text-[14px] font-medium text-white">
                    {t(locale, 'languageLabel')}
                  </label>
                  <select
                    value={localeDraft}
                    onChange={(e) => setLocaleDraft(e.target.value as Locale)}
                    className="w-full max-w-[260px] px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                  >
                    <option value="zh_CN">简体中文 (zh_CN)</option>
                    <option value="en_US">English (en_US)</option>
                  </select>
                </section>

                <section className="space-y-4">
                  <div className="flex items-center justify-between text-[13.5px] text-white">
                    <span>{t(locale, 'selStabilizer')}</span>
                    <ToggleSwitch checked={stabEnabled} onChange={setStabEnabled} />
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
                </section>

                <section className="space-y-5">
                  <div className="flex items-center justify-between text-[13.5px] text-white">
                    <span>{t(locale, 'psdApplyStyles')}</span>
                    <ToggleSwitch checked={applyStylesDefault} onChange={setApplyStylesDefault} />
                  </div>
                  {!isAndroid && (
                    <div className="flex items-center justify-between text-[13.5px] text-white">
                      <span>{t(locale, 'minimizeToTrayLabel')}</span>
                      <ToggleSwitch checked={minimizeToTray} onChange={setMinimizeToTray} />
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[13.5px] text-white">
                    <span>{t(locale, 'enableNotificationsLabel')}</span>
                    <ToggleSwitch
                      checked={enableSystemNotifications}
                      onChange={setEnableSystemNotifications}
                    />
                  </div>
                </section>
              </>
            )}

            {/* TAB 4: 安全与审计 (S01/S03/S13/S15/F12/F14/F15/F18) */}
            {tab === 'security' && <SecurityAuditPanel />}

            {/* TAB 6: Python 环境 */}
            {tab === 'runtime' && (
              <section className="space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[14px] font-medium text-white">
                    {pythonStatus?.ready ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-400" />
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
                    className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-[12px] text-white flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Refresh</span>
                  </button>
                </div>

                <div className="space-y-1.5 text-[12px] font-mono text-ag-secondary pt-2">
                  <div>Python: {pythonStatus?.pythonVersion || 'N/A'}</div>
                  <div>Pillow: {pythonStatus?.pillowVersion || 'N/A'}</div>
                  <div>psd-tools: {pythonStatus?.psdToolsVersion || 'N/A'}</div>
                  <div className="break-all text-ag-muted">
                    Path: {pythonStatus?.pythonPath || 'N/A'}
                  </div>
                  {pythonStatus?.error && (
                    <div className="text-red-300 pt-1">Error: {pythonStatus.error}</div>
                  )}
                </div>
              </section>
            )}
          </div>
        </main>
      </div>

      {/* S08: Pre-Import .mcpb Security Inspection Modal */}
      {pendingMcpbInspect && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-[520px] rounded-2xl bg-[#111216] border border-white/[0.12] shadow-panel p-5 space-y-4 animate-ag-fade-up">
            <div className="flex items-center gap-2 text-white">
              <ShieldCheck className="w-4 h-4 text-amber-300" />
              <h3 className="text-[15px] font-medium">
                {locale === 'zh_CN' ? '导入 MCP 包前安全审查' : 'Pre-Import MCP Bundle Inspection'}
              </h3>
            </div>
            <div className="space-y-2 text-[12px] text-ag-secondary">
              <div>
                <span className="text-ag-muted">Package: </span>
                <span className="text-white font-medium">{pendingMcpbInspect.info.displayName}</span>
                <span className="text-ag-muted"> ({pendingMcpbInspect.info.fileName})</span>
              </div>
              <div className="font-mono text-[11px] break-all">
                SHA-256: {pendingMcpbInspect.info.sha256}
              </div>
              <div className="p-2.5 rounded-lg bg-ag-bg border border-white/[0.08] font-mono text-[11.5px] text-white break-all">
                $ {pendingMcpbInspect.info.command} {pendingMcpbInspect.info.args.join(' ')}
              </div>
              {pendingMcpbInspect.info.envKeys.length > 0 && (
                <div>
                  <span className="text-ag-muted">Env Keys: </span>
                  <span className="font-mono">{pendingMcpbInspect.info.envKeys.join(', ')}</span>
                </div>
              )}
              {pendingMcpbInspect.info.dangerousWarning && (
                <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-400/35 text-rose-200">
                  {pendingMcpbInspect.info.dangerousWarning}
                </div>
              )}
              <div className="text-[11px] text-amber-200/80">
                {locale === 'zh_CN'
                  ? '导入后默认标记为「受限 (restricted)」信任等级，敏感调用将要求审批。'
                  : 'Imported bundles default to Restricted trust level until explicitly elevated.'}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingMcpbInspect(null)}
                className="px-4 py-1.5 rounded-lg text-[12.5px] text-ag-secondary hover:text-white hover:bg-white/[0.06]"
              >
                {t(locale, 'cancel')}
              </button>
              <button
                type="button"
                onClick={() => void confirmImportMcpb(pendingMcpbInspect.filePath)}
                className="px-4 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12.5px] hover:bg-white/90"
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
