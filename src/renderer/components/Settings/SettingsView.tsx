import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Sparkles,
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
import { validateEndpointBaseUrl } from '@shared/security'
import { buildShellPreviewCommand, getDefaultMcpShell } from '@shared/mcp-utils'
import { ADOBE_READ_TOOLS, ADOBE_WRITE_TOOLS, OFFICE_READ_TOOLS, OFFICE_WRITE_TOOLS } from '@shared/agent-tools'
import { BUILTIN_WORKFLOW_TEMPLATES } from '@shared/workflow-engine'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { useAndroidPhoneLayout } from '../../utils/android-layout'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { RangeSlider } from '../ui/RangeSlider'
import { VendorIcon } from '../ui/VendorIcon'
import { NumberInput } from '../ui/NumberInput'
import { SecurityAuditPanel } from './SecurityAuditPanel'

type SettingsTab = 'defaults' | 'providers' | 'workflows' | 'mcp' | 'security' | 'storage' | 'editor'

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// Item #9: Exact 8 presets in exact order: OpenAI, Gemini, Doubao, Bailian, SCNet, Ollama, ComfyUI, SD WebUI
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

export const SettingsView: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const pythonStatus = useAppStore((s) => s.pythonStatus)
  const closeSettingsView = useAppStore((s) => s.closeSettingsView)
  const openWorkflowEditor = useAppStore((s) => s.openWorkflowEditor)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const migrateStorage = useAppStore((s) => s.migrateStorage)
  const refreshPythonStatus = useAppStore((s) => s.refreshPythonStatus)
  const showToast = useAppStore((s) => s.showToast)
  const isAndroidPhone = useAndroidPhoneLayout()

  const [tab, setTab] = useState<SettingsTab>('defaults')
  // Item #35: Dedicated mobile index -> detail navigation on phone (<768px)
  const [isMobileViewport, setIsMobileViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768
  )
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false)
  // Item #9: Provider name preset dropdown toggle
  const [providerNameMenuOpen, setProviderNameMenuOpen] = useState(false)
  // Item #29: Cache stats (moved from SecurityAuditPanel into Storage & Paths tab)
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
  const [enableOfficeTools, setEnableOfficeTools] = useState(false)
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
  const credentialsEdited = useRef(new Set<string>())
  const backAndSaveRef = useRef<() => Promise<void>>(async () => {})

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
    setEnableOfficeTools(settings.enableOfficeTools === true)
    // Item #17: Always ensure every MCP server has at least 1 blank env var row ready to fill
    setMcpServers(
      structuredClone(settings.mcpServers || []).map((srv) => ({
        ...srv,
        env:
          srv.env && srv.env.length > 0
            ? srv.env
            : [{ id: `env_init_${srv.id}`, key: '', value: '' }]
      }))
    )
    setLocaleDraft(settings.locale)
    setStabEnabled(settings.stabilizer.enabled)
    setStabStrength(settings.stabilizer.strength)
    setApplyStylesDefault(settings.applyPsdStylesByDefault)
    setMinimizeToTray(settings.minimizeToTray ?? true)
    setEnableSystemNotifications(settings.enableSystemNotifications ?? true)
    // Item #37: Normalize ordered failover lists (migrating legacy single-slot failover if present)
    const rawRouting = structuredClone(settings.taskRouting || {})
    const normTextList =
      rawRouting.failoverTextList && rawRouting.failoverTextList.length > 0
        ? rawRouting.failoverTextList
        : rawRouting.failoverText?.model
          ? [rawRouting.failoverText]
          : []
    const normImgList =
      rawRouting.failoverImageList && rawRouting.failoverImageList.length > 0
        ? rawRouting.failoverImageList
        : rawRouting.failoverImage?.model
          ? [rawRouting.failoverImage]
          : []
    setTaskRouting({
      ...rawRouting,
      failoverTextList: normTextList,
      failoverImageList: normImgList
    })
    setFetchInfo(null)
    setMigrateMsg(null)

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
  }, [settings])

  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth < 768)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Items #35 & #36: Android Back navigates Mobile Detail -> Settings Index -> Auto-Save & Close Settings
  useAndroidBackHandler(true, () => {
    if (pendingMcpbInspect) {
      setPendingMcpbInspect(null)
      return
    }
    if (isMobileViewport && mobileDetailOpen) {
      setMobileDetailOpen(false)
      return
    }
    void backAndSaveRef.current()
  })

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
    setProviders((prev) => [...prev, next])
    setSelectedProviderId(id)
    setExpandedModelId('')
    setFetchInfo(null)
    setProviderNameMenuOpen(true)
    if (!defaultTextProviderId) setDefaultTextProviderId(id)
    if (!defaultImageProviderId) setDefaultImageProviderId(id)
  }

  const handleApplyProviderPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
    updateSelectedProvider((cur) => ({
      ...cur,
      name: preset.name,
      apiKey: preset.isLocal ? cur.apiKey || 'local' : cur.apiKey,
      useCustomBaseUrl: preset.useCustomBaseUrl,
      customBaseUrl: preset.customBaseUrl,
      textApiType: preset.textApiType,
      imageApiType: preset.imageApiType,
      enableTextModels:
        preset.imageApiType === 'gemini' ||
        preset.imageApiType === 'comfyui' ||
        preset.imageApiType === 'sd_webui'
          ? false
          : true,
      enableImageModels: preset.name === 'Ollama' ? false : true,
      models:
        cur.models.length === 0 && preset.defaultModels
          ? structuredClone(preset.defaultModels)
          : cur.models
    }))
    setProviderNameMenuOpen(false)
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
      // Item #12: Localized health check template: "测试xxx！返回码为yyy，延迟为zzz ms：www"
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
      const errMsg = err instanceof Error ? err.message : String(err)
      setFetchInfo({
        kind: 'err',
        text:
          locale === 'zh_CN'
            ? `测试失败！返回码为0，延迟为0 ms：${errMsg}`
            : `Test failed! Return code 0, latency 0 ms: ${errMsg}`
      })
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
        locale: localeDraft,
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
        modelProfiles,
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
      credentialsEdited.current.clear()
      closeSettingsView()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }
  backAndSaveRef.current = handleBackAndAutoSave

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
  const allWorkflows: WorkflowTemplate[] = [
    ...customWorkflows,
    ...BUILTIN_WORKFLOW_TEMPLATES.filter((b) => !customWorkflows.some((c) => c.id === b.id))
  ]

  const handleDeleteWorkflow = async (id: string) => {
    const next = customWorkflows.filter((w) => w.id !== id)
    await updateSettings({ workflowTemplates: next })
    showToast(locale === 'zh_CN' ? '已删除工作流' : 'Workflow deleted')
  }

  const handleExportAllWorkflows = () => {
    const blob = new Blob([JSON.stringify(allWorkflows, null, 2)], { type: 'application/json' })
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
          ...item,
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

  const allTabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'defaults', label: t(locale, 'settingsTabApi'), icon: <Sparkles className="w-4 h-4" /> },
    { id: 'providers', label: t(locale, 'settingsTabModels'), icon: <Server className="w-4 h-4" /> },
    {
      id: 'workflows',
      label: locale === 'zh_CN' ? '工作流' : 'Workflows',
      icon: <Workflow className="w-4 h-4" />
    },
    { id: 'mcp', label: t(locale, 'settingsTabMcp'), icon: <Plug className="w-4 h-4" /> },
    {
      id: 'security',
      label: locale === 'zh_CN' ? '智能体设置' : 'Agent Settings',
      icon: <ShieldCheck className="w-4 h-4" />
    },
    { id: 'storage', label: t(locale, 'settingsTabStorage'), icon: <HardDrive className="w-4 h-4" /> },
    { id: 'editor', label: t(locale, 'settingsTabEditor'), icon: <Sliders className="w-4 h-4" /> }
  ]
  const tabs = isAndroid ? allTabs.filter((tb) => tb.id !== 'storage') : allTabs

  const activeTabMeta = tabs.find((tb) => tb.id === tab) || tabs[0]

  // Item #35: On Mobile Phone (<768px), render a dedicated Settings Index page -> tap to open Detail page
  if (isMobileViewport && !mobileDetailOpen) {
    return (
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-ag-bg animate-ag-fade-up">
        <div className="px-3 py-2.5 border-b border-white/[0.07] bg-ag-sidebar flex items-center gap-2 shrink-0 select-none">
          <button
            type="button"
            onClick={handleBackAndAutoSave}
            disabled={saving}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.07] transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t(locale, 'settingsBack')}</span>
          </button>
          <span className="text-[15px] font-medium text-white">{t(locale, 'settingsTitle')}</span>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-3 divide-y divide-white/[0.06]">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => {
                setTab(tb.id)
                setMobileDetailOpen(true)
              }}
              className="w-full py-3.5 px-2 flex items-center justify-between gap-3 text-left active:bg-white/[0.05] transition"
            >
              <div className="flex items-center gap-3 text-white text-[14.5px]">
                <span className="text-ag-secondary">{tb.icon}</span>
                <span>{tb.label}</span>
              </div>
              <ChevronRight className="w-4 h-4 text-ag-muted shrink-0" />
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    /* Flat shell matching main interface: left sidebar on tablet/desktop, dedicated detail header on mobile */
    <div className="flex-1 flex flex-col md:flex-row min-w-0 min-h-0 overflow-hidden bg-ag-sidebar animate-ag-fade-up">
      {/* Mobile Detail Top Header (Item #35) */}
      {isMobileViewport && (
        <div className="px-3 py-2.5 border-b border-white/[0.07] bg-ag-sidebar flex items-center gap-2 shrink-0 select-none">
          <button
            type="button"
            onClick={() => setMobileDetailOpen(false)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.07] transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t(locale, 'settingsTitle')}</span>
          </button>
          <span className="text-[14.5px] font-medium text-white truncate">
            {activeTabMeta?.label}
          </span>
        </div>
      )}

      {/* Left Flat Navigation Sidebar (Desktop & Tablet >= 768px) */}
      <aside className="hidden md:flex w-[232px] shrink-0 flex-col bg-ag-sidebar px-3 pt-2 pb-3 select-none">
        <div className="flex items-center gap-2 px-1 pb-4">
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

        <nav className="flex flex-col gap-1 overflow-y-auto no-scrollbar flex-1">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => setTab(tb.id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-[10px] text-[13px] transition whitespace-nowrap ${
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

                {/* Item #37: Failover Settings — customizable ordered backup text & image model lists */}
                <section className="space-y-5">
                  <h2 className="text-[14px] font-medium text-white">
                    {locale === 'zh_CN' ? '故障转移设置' : 'Failover Settings'}
                  </h2>

                  {(['text', 'image'] as const).map((kind) => {
                    const list =
                      kind === 'text'
                        ? taskRouting.failoverTextList || []
                        : taskRouting.failoverImageList || []
                    const eligibleProvs =
                      kind === 'text' ? textEligibleProviders : imageEligibleProviders
                    return (
                      <div key={kind} className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[12.5px] font-medium text-ag-text">
                            {kind === 'text'
                              ? locale === 'zh_CN'
                                ? '备用文本模型'
                                : 'Backup Text Models'
                              : locale === 'zh_CN'
                                ? '备用图像模型'
                                : 'Backup Image Models'}
                          </label>
                          <button
                            type="button"
                            onClick={() => addFailoverEntry(kind)}
                            className="px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1 transition"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>{locale === 'zh_CN' ? '添加' : 'Add'}</span>
                          </button>
                        </div>

                        {list.length > 0 && (
                          <div className="space-y-2">
                            {list.map((entry, idx) => {
                              const rowProv =
                                eligibleProvs.find((p) => p.id === entry.providerId) ||
                                providers.find((p) => p.id === entry.providerId)
                              const suggestedModels = (rowProv?.models || []).filter(
                                (m) =>
                                  m.enabled &&
                                  (m.kind === kind || m.kind === 'both')
                              )
                              const datalistId = `failover_${kind}_${idx}`
                              return (
                                <div
                                  key={`${kind}_${idx}`}
                                  className="flex items-center gap-2 flex-wrap sm:flex-nowrap"
                                >
                                  <span className="text-[11.5px] text-ag-muted font-mono w-5 text-center shrink-0">
                                    {idx + 1}
                                  </span>
                                  <select
                                    value={entry.providerId}
                                    onChange={(e) =>
                                      updateFailoverEntry(kind, idx, { providerId: e.target.value })
                                    }
                                    className="w-full sm:w-[180px] shrink-0 px-2.5 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white"
                                  >
                                    {eligibleProvs.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name}
                                      </option>
                                    ))}
                                  </select>
                                  <input
                                    type="text"
                                    list={datalistId}
                                    value={entry.model}
                                    onChange={(e) =>
                                      updateFailoverEntry(kind, idx, { model: e.target.value })
                                    }
                                    className="flex-1 min-w-[140px] px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12.5px] text-white"
                                  />
                                  <datalist id={datalistId}>
                                    {suggestedModels.map((m) => (
                                      <option key={m.id} value={m.id} />
                                    ))}
                                  </datalist>
                                  <div className="flex items-center gap-0.5 shrink-0">
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      onClick={() => moveFailoverEntry(kind, idx, -1)}
                                      className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06] disabled:opacity-25 transition"
                                      title={locale === 'zh_CN' ? '上移顺位' : 'Move up'}
                                    >
                                      <ChevronUp className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === list.length - 1}
                                      onClick={() => moveFailoverEntry(kind, idx, 1)}
                                      className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06] disabled:opacity-25 transition"
                                      title={locale === 'zh_CN' ? '下移顺位' : 'Move down'}
                                    >
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => removeFailoverEntry(kind, idx)}
                                      className="p-1.5 rounded-lg text-ag-muted hover:text-red-400 hover:bg-red-500/10 transition"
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
              </>
            )}

            {/* TAB 2: 供应商与模型管理 (Item #9: Single-select list + Preset dropdown on Provider Name) */}
            {tab === 'providers' && (
              <>
                <section className="space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h2 className="text-[14px] font-medium text-white">
                      {t(locale, 'providersTitle')}
                    </h2>
                    <button
                      type="button"
                      onClick={() => handleAddProvider()}
                      className="px-3 py-1.5 rounded-lg bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1 transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'addProviderBtn')}</span>
                    </button>
                  </div>

                  {/* Single-select Provider Dropdown List */}
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedProviderId}
                      onChange={(e) => {
                        setSelectedProviderId(e.target.value)
                        setExpandedModelId('')
                        setFetchInfo(null)
                        setProviderNameMenuOpen(false)
                      }}
                      className="flex-1 min-w-0 px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white"
                    >
                      {providers.map((p, idx) => {
                        const enabledCount = p.models.filter((m) => m.enabled).length
                        return (
                          <option key={p.id} value={p.id}>
                            {(p.name || (locale === 'zh_CN' ? `未命名供应商 ${idx + 1}` : `Provider ${idx + 1}`))} ({enabledCount}/{p.models.length})
                          </option>
                        )
                      })}
                    </select>
                    {selectedProvider && providers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDeleteProvider(selectedProvider.id)}
                        className="px-2.5 py-2 rounded-[10px] bg-white/[0.05] hover:bg-red-500/20 border border-white/[0.08] text-ag-muted hover:text-red-300 transition shrink-0"
                        title={t(locale, 'providerDeleteConfirm')}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </section>

                {selectedProvider && (
                  <>
                    {/* Provider Endpoint Config & Text/Image Enablement (Flat, no panel box) */}
                    <section className="space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="relative">
                          <label className="block text-[12px] text-ag-secondary mb-1.5">
                            {t(locale, 'providerNameLabel')}
                          </label>
                          <div className="relative flex items-center">
                            <input
                              type="text"
                              value={selectedProvider.name}
                              onFocus={() => {
                                if (!selectedProvider.name.trim()) setProviderNameMenuOpen(true)
                              }}
                              onChange={(e) =>
                                updateSelectedProvider((p) => ({ ...p, name: e.target.value }))
                              }
                              placeholder={
                                locale === 'zh_CN' ? '选择预设或输入自定义名称' : 'Pick preset or enter name'
                              }
                              className="w-full pl-3 pr-9 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[13px] text-white placeholder:text-ag-muted"
                            />
                            <button
                              type="button"
                              onClick={() => setProviderNameMenuOpen((v) => !v)}
                              className="absolute right-1.5 p-1 rounded-md text-ag-muted hover:text-white hover:bg-white/[0.07]"
                              title={locale === 'zh_CN' ? '选择预设供应商' : 'Select provider preset'}
                            >
                              <ChevronDown className="w-4 h-4" />
                            </button>
                          </div>

                          {/* Item #9: Preset Dropdown directly on Provider Name */}
                          {providerNameMenuOpen && (
                            <>
                              <div
                                className="fixed inset-0 z-30"
                                onClick={() => setProviderNameMenuOpen(false)}
                              />
                              <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl bg-[#16171e] border border-white/[0.12] shadow-panel py-1 max-h-[260px] overflow-y-auto animate-ag-fade-up">
                                {PROVIDER_PRESETS.map((pr) => (
                                  <button
                                    key={pr.name}
                                    type="button"
                                    onClick={() => handleApplyProviderPreset(pr)}
                                    className="w-full px-3 py-2 text-left text-[12.5px] text-white hover:bg-white/[0.08] flex items-center justify-between gap-2 transition"
                                  >
                                    <span>{pr.name}</span>
                                    {pr.isLocal && (
                                      <span className="px-1.5 py-0.5 rounded bg-white/[0.08] text-[10.5px] text-ag-secondary">
                                        {locale === 'zh_CN' ? '本地' : 'local'}
                                      </span>
                                    )}
                                  </button>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                        <div>
                          <label className="block text-[12px] text-ag-secondary mb-1.5">
                            {t(locale, 'apiKeyLabel')}
                          </label>
                          <input
                            type="password"
                            value={selectedProvider.apiKey}
                            onChange={(e) => {
                              credentialsEdited.current.add(selectedProvider.id)
                              updateSelectedProvider((p) => ({ ...p, apiKey: e.target.value }))
                            }}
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
                              <option value="comfyui">
                                {locale === 'zh_CN' ? 'ComfyUI (本地)' : 'ComfyUI (local)'}
                              </option>
                              <option value="sd_webui">
                                {locale === 'zh_CN' ? 'SD WebUI (本地)' : 'SD WebUI (local)'}
                              </option>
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
                                    ? '自定义端点不由Aritsia负责，请确保仅填写您信任的服务商链接'
                                    : 'Custom endpoints are not maintained by Aritsia. Make sure you only enter URLs from providers you trust.'}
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

            {/* TAB: 工作流管理 (Item #6: Launches fullscreen WorkflowEditorView) */}
            {tab === 'workflows' && (
              <section className="space-y-5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
                      <Workflow className="w-4 h-4 text-ag-accent" />
                      <span>{locale === 'zh_CN' ? '工作流管理' : 'Workflow Management'}</span>
                    </h2>
                    <p className="text-[12px] text-ag-muted mt-1">
                      {locale === 'zh_CN'
                        ? '使用全屏节点编辑器编排步骤、提示词注入、次数循环、跳转与逻辑门条件。'
                        : 'Build linear, looping, branching, and logic-gated workflows in the fullscreen node editor.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={handleExportAllWorkflows}
                      className="px-2.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[12px] text-ag-text flex items-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{locale === 'zh_CN' ? '导出 JSON' : 'Export JSON'}</span>
                    </button>
                    <label className="px-2.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[12px] text-ag-text flex items-center gap-1.5 cursor-pointer">
                      <Download className="w-3.5 h-3.5" />
                      <span>{locale === 'zh_CN' ? '导入 JSON' : 'Import JSON'}</span>
                      <input
                        type="file"
                        accept=".json"
                        onChange={handleImportWorkflowsJson}
                        className="hidden"
                      />
                    </label>
                    {!isAndroidPhone && (
                      <button
                        type="button"
                        onClick={() => openWorkflowEditor(null)}
                        className="px-3.5 py-1.5 rounded-lg bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{locale === 'zh_CN' ? '新建工作流' : 'New Workflow'}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="divide-y divide-white/[0.06]">
                  {allWorkflows.map((wf) => {
                    const isCustom = customWorkflows.some((c) => c.id === wf.id)
                    const modeName = t(locale, `mode_${wf.controlMode}_name` as TranslationKey)
                    const nodeCount = wf.nodes?.length || wf.steps.length
                    return (
                      <div
                        key={wf.id}
                        className="py-3.5 flex items-start justify-between gap-3 flex-wrap sm:flex-nowrap"
                      >
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[13.5px] font-medium text-white">{wf.name}</span>
                            <span className="px-2 py-0.5 rounded bg-ag-accent/15 text-[11px] text-ag-accent">
                              {locale === 'zh_CN' ? `模式：${modeName}` : `Mode: ${modeName}`}
                            </span>
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.06] text-[10.5px] text-ag-secondary">
                              <GitBranch className="w-3 h-3" />
                              <span>
                                {locale === 'zh_CN' ? `${nodeCount} 节点` : `${nodeCount} nodes`}
                              </span>
                            </span>
                            {!isCustom && (
                              <span className="px-1.5 py-0.5 rounded bg-white/[0.04] text-[10.5px] text-ag-muted">
                                {locale === 'zh_CN' ? '内置' : 'Built-in'}
                              </span>
                            )}
                          </div>
                          {wf.description && (
                            <div className="text-[12px] text-ag-secondary">{wf.description}</div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isAndroidPhone && (
                            <button
                              type="button"
                              onClick={() => openWorkflowEditor(wf.id)}
                              className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-[12px] text-white flex items-center gap-1.5 transition"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>{locale === 'zh_CN' ? '节点编辑' : 'Edit Nodes'}</span>
                            </button>
                          )}
                          {isCustom && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteWorkflow(wf.id)}
                              className="p-1.5 rounded-lg text-ag-muted hover:text-red-400 hover:bg-red-500/10 transition"
                              title={t(locale, 'delete')}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}

            {/* TAB 3: MCP工具 (Item #3: Identical inline expandable row + drawer style as Model rows) */}
            {tab === 'mcp' && (
              <>
                <section className="space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-[14px] font-medium text-white">
                        <FileText className="w-4 h-4 text-ag-secondary" />
                        <span>{t(locale, 'officeToolsSection')}</span>
                      </div>
                      <p className="text-[12px] text-ag-muted">{t(locale, 'officeToolsDesc')}</p>
                    </div>
                    <ToggleSwitch
                      checked={enableOfficeTools}
                      onChange={setEnableOfficeTools}
                      ariaLabel={t(locale, 'officeToolsSection')}
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {[...OFFICE_READ_TOOLS, ...OFFICE_WRITE_TOOLS].map((toolName) => (
                      <span
                        key={toolName}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-mono border ${
                          enableOfficeTools
                            ? 'bg-white/[0.04] border-white/[0.08] text-ag-secondary'
                            : 'bg-transparent border-white/[0.04] text-ag-muted opacity-50'
                        }`}
                      >
                        {toolName}
                      </span>
                    ))}
                  </div>
                </section>

                {(window.aritsia.platform === 'win32' || window.aritsia.platform === 'darwin') && (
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
                )}

                {!isAndroid && (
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

                                {/* Items #13 & #14: MCP Trust Level (no S07 tag; options: 需要批准 / 允许运行 / 不允许运行) */}
                                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
                                  <div className="flex items-center gap-2 text-[12px]">
                                    <span className="text-ag-secondary">
                                      {locale === 'zh_CN' ? '信任等级' : 'Trust Level'}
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
                                        {locale === 'zh_CN' ? '需要批准' : 'Approval Required'}
                                      </option>
                                      <option value="trusted">
                                        {locale === 'zh_CN' ? '允许运行' : 'Allow Run'}
                                      </option>
                                      <option value="untrusted">
                                        {locale === 'zh_CN' ? '不允许运行' : 'Do Not Allow'}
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
                )}
              </>
            )}

            {/* TAB 4: 存储与路径 — Path Settings (Item #31) + Cache & Backups (Item #29) + Merged Python Runtime (Item #33) */}
            {tab === 'storage' && !isAndroid && (
              <>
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

                {/* Item #29: Cache & Backups moved from Security tab into Storage & Paths */}
                {cacheStats && (
                  <section className="space-y-4">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
                        <HardDrive className="w-4 h-4 text-ag-accent" />
                        <span>{locale === 'zh_CN' ? '缓存与备份' : 'Cache & Backups'}</span>
                      </h2>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => window.aritsia.shell.revealPath(cacheStats.cacheDir)}
                          className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          <span>{locale === 'zh_CN' ? '打开缓存目录' : 'Open Folder'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleClearCache(false)}
                          className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-[11.5px] text-amber-200 flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{locale === 'zh_CN' ? '清理缓存（保留 PSD 备份）' : 'Clear Cache'}</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
                      <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
                        <div className="text-ag-muted">{locale === 'zh_CN' ? '总计占用' : 'Total'}</div>
                        <div className="text-white font-medium mt-0.5">
                          {fmtMb(cacheStats.totalBytes)} ({cacheStats.fileCount})
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
                        <div className="text-ag-muted">{locale === 'zh_CN' ? 'PSD 提取图层' : 'PSD Layers'}</div>
                        <div className="text-white font-medium mt-0.5">
                          {fmtMb(cacheStats.breakdown.psdLayersBytes)}
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
                        <div className="text-ag-muted">{locale === 'zh_CN' ? 'PSD 自动备份' : 'PSD Backups'}</div>
                        <div className="text-white font-medium mt-0.5">
                          {fmtMb(cacheStats.breakdown.psdBackupsBytes)}
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
                        <div className="text-ag-muted">{locale === 'zh_CN' ? '办公文档渲染' : 'Office Renders'}</div>
                        <div className="text-white font-medium mt-0.5">
                          {fmtMb(cacheStats.breakdown.officeRendersBytes)}
                        </div>
                      </div>
                    </div>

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

                {/* Item #33: Python Environment merged into Storage & Paths, "Refresh" -> "刷新" */}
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
                      <div className="text-red-300 pt-1">Error: {pythonStatus.error}</div>
                    )}
                  </div>
                </section>
              </>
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

            {/* TAB: 智能体设置 */}
            {tab === 'security' && <SecurityAuditPanel />}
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
                  ? '导入后默认标记为「需要批准」信任等级，敏感调用将要求审批。'
                  : 'Imported bundles default to Approval Required trust level until elevated.'}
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
