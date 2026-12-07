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
  SlidersHorizontal
} from 'lucide-react'
import type {
  ImageApiType,
  Locale,
  McpServerConfig,
  McpServerRuntimeState,
  McpTerminalShell,
  ModelProfile,
  ProviderConfig,
  ProviderModelEntry,
  TextApiType
} from '@shared/types'
import {
  CONTEXT_LENGTH_PRESETS,
  getDefaultImageBaseUrl,
  isImageModelId,
  MAX_OUTPUT_PRESETS,
  OFFICIAL_BAILIAN_BASE_URL,
  OFFICIAL_OPENAI_BASE_URL,
  OFFICIAL_SCNET_BASE_URL,
  OFFICIAL_VOLCENGINE_BASE_URL,
  resolveModelProfile
} from '@shared/models'
import { buildShellPreviewCommand, getDefaultMcpShell } from '@shared/mcp-utils'
import { ADOBE_READ_TOOLS, ADOBE_WRITE_TOOLS } from '@shared/agent-tools'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { VendorIcon } from '../ui/VendorIcon'
import { NumberInput } from '../ui/NumberInput'

type SettingsTab = 'defaults' | 'providers' | 'mcp' | 'storage' | 'editor' | 'runtime'

const PROVIDER_PRESETS: Array<{
  label: string
  name: string
  textApiType: TextApiType
  imageApiType: ImageApiType
  useCustomBaseUrl: boolean
  customBaseUrl: string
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
  }
]

/** Item #5: Signature Antigravity concentric card ("rounded rectangle wrapping rounded rectangle") */
const ConcentricSection: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className = ''
}) => (
  <div className={`p-1.5 rounded-[20px] bg-[#141418] border border-white/[0.08] ${className}`}>
    <div className="rounded-[14px] bg-[#0e0e12] border border-white/[0.05] p-4 space-y-3.5">
      {children}
    </div>
  </div>
)

export const SettingsView: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const pythonStatus = useAppStore((s) => s.pythonStatus)
  const closeSettingsView = useAppStore((s) => s.closeSettingsView)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const migrateStorage = useAppStore((s) => s.migrateStorage)
  const refreshPythonStatus = useAppStore((s) => s.refreshPythonStatus)
  const showToast = useAppStore((s) => s.showToast)

  const [tab, setTab] = useState<SettingsTab>('defaults')

  // Multi-provider & Default Models state (Items #7, #12, #13, #14)
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [selectedProviderId, setSelectedProviderId] = useState<string>('')
  const [defaultTextProviderId, setDefaultTextProviderId] = useState<string>('')
  const [defaultTextModel, setDefaultTextModel] = useState<string>('')
  const [defaultImageProviderId, setDefaultImageProviderId] = useState<string>('')
  const [defaultImageModel, setDefaultImageModel] = useState<string>('')

  const [newModelId, setNewModelId] = useState<string>('')
  const [newModelKind, setNewModelKind] = useState<ProviderModelEntry['kind']>('text')
  const [modelProfiles, setModelProfiles] = useState<Record<string, ModelProfile>>({})
  const [editingProfileModel, setEditingProfileModel] = useState<string>('')

  // Auto-merge PSD & Context Compaction (Items #12 & #19)
  const [autoMergePsdInAutoMode, setAutoMergePsdInAutoMode] = useState(true)
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(true)
  const [compactionThresholdPercent, setCompactionThresholdPercent] = useState(90)

  // MCP & Adobe Tools (Items #5, #20, #21)
  const [enableAdobeTools, setEnableAdobeTools] = useState(true)
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([])
  const [selectedMcpId, setSelectedMcpId] = useState<string>('')
  const [mcpStates, setMcpStates] = useState<Record<string, McpServerRuntimeState>>({})
  const [availableShells, setAvailableShells] = useState<McpTerminalShell[]>([
    getDefaultMcpShell(window.aritsia.platform)
  ])
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null)
  const [importingMcpb, setImportingMcpb] = useState(false)
  const [copiedCmd, setCopiedCmd] = useState(false)

  // Appearance, Tray & Notifications (Items #16 & #17)
  const [localeDraft, setLocaleDraft] = useState<Locale>('zh_CN')
  const [stabEnabled, setStabEnabled] = useState(true)
  const [stabStrength, setStabStrength] = useState(55)
  const [applyStylesDefault, setApplyStylesDefault] = useState(true)
  const [minimizeToTray, setMinimizeToTray] = useState(true)
  const [enableSystemNotifications, setEnableSystemNotifications] = useState(true)

  const [fetching, setFetching] = useState(false)
  const [fetchInfo, setFetchInfo] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [migrating, setMigrating] = useState(false)
  const [migrateMsg, setMigrateMsg] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!settings) return
    const clonedProviders = structuredClone(settings.providers || [])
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
    const clonedMcp = structuredClone(settings.mcpServers || [])
    setMcpServers(clonedMcp)
    setSelectedMcpId((prev) =>
      prev && clonedMcp.some((m) => m.id === prev) ? prev : clonedMcp[0]?.id || ''
    )
    setLocaleDraft(settings.locale)
    setStabEnabled(settings.stabilizer.enabled)
    setStabStrength(settings.stabilizer.strength)
    setApplyStylesDefault(settings.applyPsdStylesByDefault)
    setMinimizeToTray(settings.minimizeToTray ?? true)
    setEnableSystemNotifications(settings.enableSystemNotifications ?? true)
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
  const pathSep = window.aritsia.platform === 'win32' ? '\\' : '/'
  const defaultPlatformShell = getDefaultMcpShell(window.aritsia.platform)

  const selectedProvider = providers.find((p) => p.id === selectedProviderId) || null
  const defaultTextProvider =
    providers.find((p) => p.id === defaultTextProviderId) || providers[0] || null
  const defaultImageProvider =
    providers.find((p) => p.id === defaultImageProviderId) || providers[0] || null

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
      apiKey: '',
      useCustomBaseUrl: preset ? preset.useCustomBaseUrl : false,
      customBaseUrl: preset ? preset.customBaseUrl : '',
      textApiType: preset ? preset.textApiType : 'responses',
      imageApiType: preset ? preset.imageApiType : 'images',
      models: []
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

  // Item #13: Fetch model list imports ALL returned models into this provider's model list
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
          customBaseUrl: prov.customBaseUrl.trim()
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
    setNewModelId('')
  }

  const activeProfile: ModelProfile | null = editingProfileModel
    ? resolveModelProfile(editingProfileModel, modelProfiles)
    : null

  const updateActiveProfile = (updater: (prev: ModelProfile) => ModelProfile) => {
    if (!editingProfileModel) return
    setModelProfiles((prev) => ({
      ...prev,
      [editingProfileModel]: updater(resolveModelProfile(editingProfileModel, prev))
    }))
  }

  // --- MCP helpers ---
  const selectedMcp = mcpServers.find((s) => s.id === selectedMcpId) || null
  const updateSelectedMcp = (updater: (prev: McpServerConfig) => McpServerConfig) => {
    if (!selectedMcpId) return
    setMcpServers((prev) => prev.map((s) => (s.id === selectedMcpId ? updater(s) : s)))
  }

  const handleImportMcpb = async () => {
    const filePath = await window.aritsia.dialog.pickMcpbFile()
    if (!filePath) return
    setImportingMcpb(true)
    try {
      const imported = await window.aritsia.mcp.importMcpb(filePath)
      setMcpServers((prev) => [...prev, imported])
      setSelectedMcpId(imported.id)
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
    setSelectedMcpId(id)
  }

  const handleDeleteMcp = (id: string) => {
    setMcpServers((prev) => {
      const next = prev.filter((s) => s.id !== id)
      if (selectedMcpId === id) setSelectedMcpId(next[0]?.id || '')
      return next
    })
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

  const handleCopyCmd = (cmd: string) => {
    void navigator.clipboard.writeText(cmd)
    setCopiedCmd(true)
    setTimeout(() => setCopiedCmd(false), 1600)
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

  // Item #6: Auto-save directly when clicking top-left Back button (no separate Save button!)
  const handleBackAndAutoSave = async () => {
    if (saving) return
    setSaving(true)
    try {
      const allEnabledText = Array.from(
        new Set(
          providers.flatMap((p) =>
            p.models
              .filter((m) => m.enabled && (m.kind === 'text' || m.kind === 'both'))
              .map((m) => m.id)
          )
        )
      )
      const allEnabledImg = Array.from(
        new Set(
          providers.flatMap((p) =>
            p.models
              .filter((m) => m.enabled && (m.kind === 'image' || m.kind === 'both'))
              .map((m) => m.id)
          )
        )
      )

      const defTextP = providers.find((p) => p.id === defaultTextProviderId) || providers[0]
      const defImgP = providers.find((p) => p.id === defaultImageProviderId) || providers[0]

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
        enableSystemNotifications
      })
    } finally {
      setSaving(false)
      closeSettingsView()
    }
  }

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'defaults', label: t(locale, 'settingsTabApi'), icon: <Sparkles className="w-4 h-4" /> },
    { id: 'providers', label: t(locale, 'settingsTabModels'), icon: <Server className="w-4 h-4" /> },
    { id: 'mcp', label: t(locale, 'settingsTabMcp'), icon: <Plug className="w-4 h-4" /> },
    { id: 'storage', label: t(locale, 'settingsTabStorage'), icon: <HardDrive className="w-4 h-4" /> },
    { id: 'editor', label: t(locale, 'settingsTabEditor'), icon: <Sliders className="w-4 h-4" /> },
    { id: 'runtime', label: t(locale, 'settingsTabRuntime'), icon: <Terminal className="w-4 h-4" /> }
  ]

  return (
    /* Item #5: Concentric Antigravity layout matching main interface */
    <div className="flex-1 flex flex-col min-h-0 bg-ag-sidebar p-2 pt-0.5 gap-2 animate-ag-fade-up">
      {/* Top Bar: Top-Left Back button auto-saves (Item #6 — no Save button, no extra hint text!) */}
      <header className="h-[46px] shrink-0 px-3 rounded-[14px] bg-ag-bg border border-white/[0.08] flex items-center gap-3">
        <button
          type="button"
          onClick={handleBackAndAutoSave}
          disabled={saving}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.07] transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{t(locale, 'settingsBack')}</span>
        </button>
        <div className="h-4 w-[1px] bg-white/[0.1]" />
        <h1 className="text-[14.5px] font-medium text-white">{t(locale, 'settingsTitle')}</h1>
      </header>

      {/* Body: Left Concentric Nav Card + Right Concentric Content Stage */}
      <div className="flex-1 flex gap-2 min-h-0 overflow-hidden">
        <nav className="w-[220px] shrink-0 rounded-[16px] bg-ag-bg border border-white/[0.08] p-2.5 space-y-1 overflow-y-auto">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => setTab(tb.id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-[10px] text-[13px] transition ${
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

        <div className="flex-1 rounded-[16px] bg-ag-bg border border-white/[0.08] overflow-y-auto px-6 py-5">
          <div className="max-w-[900px] mx-auto space-y-4">
            {/* TAB 1: 默认模型 (Items #12 & #19) */}
            {tab === 'defaults' && (
              <>
                <ConcentricSection>
                  <div className="text-[13px] font-medium text-white">
                    {t(locale, 'textDefaultSection')}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'defaultProviderLabel')}
                      </label>
                      <select
                        value={defaultTextProviderId}
                        onChange={(e) => {
                          const pid = e.target.value
                          setDefaultTextProviderId(pid)
                          const p = providers.find((x) => x.id === pid)
                          const firstText = p?.models.find(
                            (m) => m.enabled && (m.kind === 'text' || m.kind === 'both')
                          )
                          if (firstText) setDefaultTextModel(firstText.id)
                        }}
                        className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
                      >
                        {providers.length === 0 && <option value="">—</option>}
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'defaultTextModel')}
                      </label>
                      {enabledTextModelsForDefault.length > 0 ? (
                        <select
                          value={defaultTextModel}
                          onChange={(e) => setDefaultTextModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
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
                          className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
                        />
                      )}
                    </div>
                  </div>
                </ConcentricSection>

                <ConcentricSection>
                  <div className="text-[13px] font-medium text-white">
                    {t(locale, 'imageDefaultSection')}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'defaultProviderLabel')}
                      </label>
                      <select
                        value={defaultImageProviderId}
                        onChange={(e) => {
                          const pid = e.target.value
                          setDefaultImageProviderId(pid)
                          const p = providers.find((x) => x.id === pid)
                          const firstImg = p?.models.find(
                            (m) => m.enabled && (m.kind === 'image' || m.kind === 'both')
                          )
                          if (firstImg) setDefaultImageModel(firstImg.id)
                        }}
                        className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
                      >
                        {providers.length === 0 && <option value="">—</option>}
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'defaultImageModel')}
                      </label>
                      {enabledImageModelsForDefault.length > 0 ? (
                        <select
                          value={defaultImageModel}
                          onChange={(e) => setDefaultImageModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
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
                          className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
                        />
                      )}
                    </div>
                  </div>
                </ConcentricSection>

                <ConcentricSection>
                  <div className="flex items-center justify-between gap-4">
                    <div className="space-y-0.5">
                      <div className="text-[13px] font-medium text-white">
                        {t(locale, 'autoMergePsdToggle')}
                      </div>
                      <p className="text-[12px] text-ag-muted">{t(locale, 'autoMergePsdDesc')}</p>
                    </div>
                    <ToggleSwitch
                      checked={autoMergePsdInAutoMode}
                      onChange={setAutoMergePsdInAutoMode}
                    />
                  </div>
                </ConcentricSection>

                {/* Item #19: Context Compaction Threshold */}
                <ConcentricSection>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13px] font-medium text-white">
                      {t(locale, 'autoCompactionToggle')}
                    </span>
                    <ToggleSwitch
                      checked={autoCompactionEnabled}
                      onChange={setAutoCompactionEnabled}
                    />
                  </div>
                  {autoCompactionEnabled && (
                    <div className="flex items-center justify-between gap-4 pt-1 border-t border-white/[0.06]">
                      <label className="text-[12.5px] text-ag-secondary">
                        {t(locale, 'compactionThresholdLabel')}
                      </label>
                      <NumberInput
                        value={compactionThresholdPercent}
                        min={30}
                        max={99}
                        step={5}
                        size="sm"
                        onChange={setCompactionThresholdPercent}
                        className="w-[104px]"
                      />
                    </div>
                  )}
                </ConcentricSection>
              </>
            )}

            {/* TAB 2: 供应商与模型管理 (Items #7, #10, #13, #14 — NO vendor copyright notice!) */}
            {tab === 'providers' && (
              <>
                <ConcentricSection>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[13.5px] font-medium text-white">
                      {t(locale, 'providersTitle')}
                    </span>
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

                  {/* Provider Strip */}
                  <div className="flex flex-wrap gap-2">
                    {providers.map((p) => {
                      const selected = p.id === selectedProviderId
                      const enabledCount = p.models.filter((m) => m.enabled).length
                      return (
                        <div
                          key={p.id}
                          onClick={() => {
                            setSelectedProviderId(p.id)
                            setEditingProfileModel('')
                            setFetchInfo(null)
                          }}
                          className={`px-3 py-2 rounded-[11px] border cursor-pointer flex items-center gap-2.5 transition ${
                            selected
                              ? 'bg-white/[0.1] border-white/25 text-white'
                              : 'bg-ag-bg/70 border-white/[0.07] text-ag-secondary hover:bg-white/[0.05]'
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
                </ConcentricSection>

                {selectedProvider && (
                  <>
                    {/* Provider Endpoint Config */}
                    <ConcentricSection>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        <div>
                          <label className="block text-[11.5px] text-ag-secondary mb-1">
                            {t(locale, 'providerNameLabel')}
                          </label>
                          <input
                            type="text"
                            value={selectedProvider.name}
                            onChange={(e) =>
                              updateSelectedProvider((p) => ({ ...p, name: e.target.value }))
                            }
                            className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11.5px] text-ag-secondary mb-1">
                            {t(locale, 'apiKeyLabel')}
                          </label>
                          <input
                            type="password"
                            value={selectedProvider.apiKey}
                            onChange={(e) =>
                              updateSelectedProvider((p) => ({ ...p, apiKey: e.target.value }))
                            }
                            placeholder={t(locale, 'apiKeyPlaceholder')}
                            className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        <div>
                          <label className="block text-[11.5px] text-ag-secondary mb-1">
                            {t(locale, 'textApiSection')} · {t(locale, 'apiTypeLabel')}
                          </label>
                          <select
                            value={selectedProvider.textApiType}
                            onChange={(e) =>
                              updateSelectedProvider((p) => ({
                                ...p,
                                textApiType: e.target.value as TextApiType
                              }))
                            }
                            className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white"
                          >
                            <option value="responses">{t(locale, 'apiTypeResponses')}</option>
                            <option value="chat_completions">{t(locale, 'apiTypeChat')}</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11.5px] text-ag-secondary mb-1">
                            {t(locale, 'imageApiSection')} · {t(locale, 'apiTypeLabel')}
                          </label>
                          <select
                            value={selectedProvider.imageApiType}
                            onChange={(e) =>
                              updateSelectedProvider((p) => ({
                                ...p,
                                imageApiType: e.target.value as ImageApiType
                              }))
                            }
                            className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white"
                          >
                            <option value="images">{t(locale, 'apiTypeImages')}</option>
                            <option value="responses">{t(locale, 'apiTypeResponsesImage')}</option>
                            <option value="volcengine">{t(locale, 'apiTypeVolcengine')}</option>
                            <option value="bailian">{t(locale, 'apiTypeBailian')}</option>
                            <option value="scnet">{t(locale, 'apiTypeScnet')}</option>
                          </select>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <div className="flex items-center gap-2 text-[12px] text-ag-secondary">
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
                        <input
                          type="text"
                          value={selectedProvider.customBaseUrl}
                          onChange={(e) =>
                            updateSelectedProvider((p) => ({ ...p, customBaseUrl: e.target.value }))
                          }
                          placeholder={t(locale, 'customBaseUrlPlaceholder')}
                          className="w-full px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white"
                        />
                      )}
                    </ConcentricSection>

                    {/* Models List for Selected Provider (Items #13 & #14) */}
                    <ConcentricSection>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-[12.5px] font-medium text-white">
                          {t(locale, 'providerModelsHeading')}
                        </span>
                        <button
                          type="button"
                          disabled={fetching || !selectedProvider.apiKey.trim()}
                          onClick={() => handleFetchProviderModels(selectedProvider)}
                          className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1.5 disabled:opacity-40 transition"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin' : ''}`} />
                          <span>{t(locale, 'providerFetchAllBtn')}</span>
                        </button>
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

                      {/* Manual Add Model Row */}
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={newModelId}
                          onChange={(e) => setNewModelId(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleManualAddModel()
                          }}
                          placeholder={t(locale, 'providerAddModelPlaceholder')}
                          className="flex-1 px-3 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white placeholder:text-ag-muted"
                        />
                        <select
                          value={newModelKind}
                          onChange={(e) =>
                            setNewModelKind(e.target.value as ProviderModelEntry['kind'])
                          }
                          className="px-2.5 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12px] text-white"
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

                      {/* Scrollable Model Rows with Enable/Disable Switch, Profile Config & Remove */}
                      <div className="max-h-[260px] overflow-y-auto space-y-1.5 pr-1">
                        {selectedProvider.models.length === 0 ? (
                          <div className="py-6 text-center text-[12px] text-ag-muted">
                            {t(locale, 'noModelsFound')}
                          </div>
                        ) : (
                          selectedProvider.models.map((entry) => {
                            const isEditing = editingProfileModel === entry.id
                            return (
                              <div
                                key={entry.id}
                                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-[10px] border transition ${
                                  isEditing
                                    ? 'bg-white/[0.08] border-white/20'
                                    : 'bg-ag-bg/70 border-white/[0.06]'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <VendorIcon
                                    modelId={entry.id}
                                    isImage={entry.kind === 'image'}
                                    className="w-3.5 h-3.5"
                                  />
                                  <span
                                    className={`text-[12.5px] truncate ${
                                      entry.enabled ? 'text-white' : 'text-ag-muted line-through'
                                    }`}
                                  >
                                    {entry.id}
                                  </span>
                                  <select
                                    value={entry.kind}
                                    onChange={(e) => {
                                      const nextKind = e.target.value as ProviderModelEntry['kind']
                                      updateSelectedProvider((p) => ({
                                        ...p,
                                        models: p.models.map((m) =>
                                          m.id === entry.id ? { ...m, kind: nextKind } : m
                                        )
                                      }))
                                    }}
                                    className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[10.5px] text-ag-secondary border border-white/[0.06]"
                                  >
                                    <option value="text">{t(locale, 'providerAddModelKindText')}</option>
                                    <option value="image">{t(locale, 'providerAddModelKindImage')}</option>
                                    <option value="both">{t(locale, 'providerAddModelKindBoth')}</option>
                                  </select>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  {entry.kind !== 'image' && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingProfileModel((cur) =>
                                          cur === entry.id ? '' : entry.id
                                        )
                                      }
                                      className={`p-1 rounded-md transition ${
                                        isEditing
                                          ? 'bg-white/[0.14] text-white'
                                          : 'text-ag-muted hover:text-white hover:bg-white/[0.06]'
                                      }`}
                                      title={t(locale, 'modelMgmtTitle')}
                                    >
                                      <SlidersHorizontal className="w-3.5 h-3.5" />
                                    </button>
                                  )}

                                  {/* Item #14: Per-model manual enable/disable switch */}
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
                                      if (editingProfileModel === entry.id) {
                                        setEditingProfileModel('')
                                      }
                                    }}
                                    className="p-1 text-ag-muted hover:text-red-400 transition"
                                    title={t(locale, 'delete')}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            )
                          })
                        )}
                      </div>
                    </ConcentricSection>

                    {/* Selected Model Parameter Profile Editor */}
                    {activeProfile && (
                      <ConcentricSection>
                        <div className="flex items-center gap-2.5 pb-2 border-b border-white/[0.07]">
                          <VendorIcon modelId={activeProfile.modelId} className="w-4 h-4" />
                          <span className="text-[13px] font-medium text-white">
                            {activeProfile.modelId}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="space-y-2">
                            <label className="block text-[12px] text-ag-secondary">
                              {t(locale, 'contextLengthLabel')} (tokens)
                            </label>
                            <NumberInput
                              value={activeProfile.contextLength}
                              min={1024}
                              step={4096}
                              onChange={(val) =>
                                updateActiveProfile((p) => ({
                                  ...p,
                                  contextLength: Math.max(1024, val || 128_000)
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
                                    updateActiveProfile((p) => ({
                                      ...p,
                                      contextLength: preset.value
                                    }))
                                  }
                                  className={`px-2 py-0.5 rounded text-[11px] transition ${
                                    activeProfile.contextLength === preset.value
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
                              value={activeProfile.maxOutputTokens}
                              min={256}
                              step={1024}
                              onChange={(val) =>
                                updateActiveProfile((p) => ({
                                  ...p,
                                  maxOutputTokens: Math.max(256, val || 16_384)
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
                                    updateActiveProfile((p) => ({
                                      ...p,
                                      maxOutputTokens: preset.value
                                    }))
                                  }
                                  className={`px-2 py-0.5 rounded text-[11px] transition ${
                                    activeProfile.maxOutputTokens === preset.value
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
                          <div className="flex items-center justify-between">
                            <span className="text-[13px] text-white">
                              {t(locale, 'supportsReasoningLabel')}
                            </span>
                            <ToggleSwitch
                              checked={activeProfile.supportsReasoning}
                              onChange={(val) =>
                                updateActiveProfile((p) => ({ ...p, supportsReasoning: val }))
                              }
                            />
                          </div>

                          {activeProfile.supportsReasoning && (
                            <div className="space-y-2.5">
                              <div className="flex items-center justify-between">
                                <span className="text-[12px] text-ag-secondary">
                                  {t(locale, 'reasoningTiersLabel')}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateActiveProfile((p) => ({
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
                                {activeProfile.reasoningLevels.map((lvl, idx) => (
                                  <div
                                    key={lvl.id}
                                    className="grid grid-cols-12 gap-2 items-center"
                                  >
                                    <input
                                      type="text"
                                      value={lvl.label}
                                      onChange={(e) =>
                                        updateActiveProfile((p) => {
                                          const next = [...p.reasoningLevels]
                                          next[idx] = { ...next[idx], label: e.target.value }
                                          return { ...p, reasoningLevels: next }
                                        })
                                      }
                                      className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                                    />
                                    <input
                                      type="text"
                                      value={lvl.apiValue}
                                      onChange={(e) =>
                                        updateActiveProfile((p) => {
                                          const next = [...p.reasoningLevels]
                                          next[idx] = { ...next[idx], apiValue: e.target.value }
                                          return { ...p, reasoningLevels: next }
                                        })
                                      }
                                      className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
                                    />
                                    <button
                                      type="button"
                                      disabled={activeProfile.reasoningLevels.length <= 1}
                                      onClick={() =>
                                        updateActiveProfile((p) => ({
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
                      </ConcentricSection>
                    )}
                  </>
                )}
              </>
            )}

            {/* TAB 3: MCP工具 (Items #20 & #21) */}
            {tab === 'mcp' && (
              <>
                <ConcentricSection>
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-[13.5px] font-medium text-white">
                        <Wand2 className="w-4 h-4 text-ag-accent" />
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
                </ConcentricSection>

                <ConcentricSection>
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="text-[13.5px] font-medium text-white">
                      {t(locale, 'mcpTitle')}
                    </div>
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
                    <div className="py-8 text-center text-[12.5px] text-ag-muted border border-dashed border-white/[0.08] rounded-xl">
                      {t(locale, 'mcpNoServers')}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                      <div className="lg:col-span-4 space-y-1.5">
                        {mcpServers.map((srv) => {
                          const rt = mcpStates[srv.id]
                          const selected = srv.id === selectedMcpId
                          return (
                            <div
                              key={srv.id}
                              onClick={() => setSelectedMcpId(srv.id)}
                              className={`p-2.5 rounded-[10px] border cursor-pointer transition flex items-center justify-between gap-2 ${
                                selected
                                  ? 'bg-white/[0.08] border-white/[0.18] text-white'
                                  : 'bg-ag-bg/70 border-white/[0.06] text-ag-secondary hover:bg-white/[0.04]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                      rt?.connected
                                        ? 'bg-emerald-400'
                                        : rt?.error
                                          ? 'bg-red-400'
                                          : 'bg-ag-muted'
                                    }`}
                                  />
                                  <span className="text-[12.5px] font-medium truncate">
                                    {srv.displayName || srv.name}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 mt-0.5 text-[10.5px] text-ag-muted">
                                  <span className="uppercase">{srv.source}</span>
                                  <span>· {srv.terminalShell || defaultPlatformShell}</span>
                                  {rt?.connected && <span>· {rt.tools.length} tools</span>}
                                </div>
                              </div>

                              <div
                                className="flex items-center gap-1.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <ToggleSwitch
                                  size="sm"
                                  checked={srv.enabled}
                                  onChange={(val) =>
                                    setMcpServers((prev) =>
                                      prev.map((x) =>
                                        x.id === srv.id ? { ...x, enabled: val } : x
                                      )
                                    )
                                  }
                                />
                                <button
                                  type="button"
                                  onClick={() => handleDeleteMcp(srv.id)}
                                  className="p-1 text-ag-muted hover:text-red-400 transition"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>

                      {selectedMcp && (
                        <div className="lg:col-span-8 space-y-3.5 border-t lg:border-t-0 lg:border-l border-white/[0.07] pt-4 lg:pt-0 lg:pl-4">
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div>
                              <label className="block text-[11.5px] text-ag-secondary mb-1">
                                {t(locale, 'mcpServerName')}
                              </label>
                              <input
                                type="text"
                                value={selectedMcp.displayName || selectedMcp.name}
                                onChange={(e) =>
                                  updateSelectedMcp((s) => ({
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
                                value={selectedMcp.command}
                                onChange={(e) =>
                                  updateSelectedMcp((s) => ({ ...s, command: e.target.value }))
                                }
                                placeholder="npx / node / python / uvx"
                                className="w-full px-3 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
                              />
                            </div>
                            {/* Item #21: Per-MCP terminal selector */}
                            <div>
                              <label className="block text-[11.5px] text-ag-secondary mb-1">
                                {t(locale, 'mcpTerminalLabel')}
                              </label>
                              <select
                                value={selectedMcp.terminalShell || defaultPlatformShell}
                                onChange={(e) =>
                                  updateSelectedMcp((s) => ({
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

                          {selectedMcp.userConfigSchema &&
                            selectedMcp.userConfigSchema.length > 0 && (
                              <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                                <div className="text-[12px] font-medium text-ag-text">
                                  {t(locale, 'mcpUserConfigLabel')}
                                </div>
                                {selectedMcp.userConfigSchema.map((field) => (
                                  <div key={field.key} className="space-y-1">
                                    <label className="block text-[11.5px] text-ag-secondary">
                                      {field.title}
                                      {field.required && (
                                        <span className="text-red-400 ml-1">*</span>
                                      )}
                                    </label>
                                    <input
                                      type={field.sensitive ? 'password' : 'text'}
                                      value={selectedMcp.userConfigValues?.[field.key] ?? ''}
                                      onChange={(e) =>
                                        updateSelectedMcp((s) => ({
                                          ...s,
                                          userConfigValues: {
                                            ...(s.userConfigValues || {}),
                                            [field.key]: e.target.value
                                          }
                                        }))
                                      }
                                      placeholder={field.description || field.defaultValue || ''}
                                      className="w-full px-3 py-1.5 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white"
                                    />
                                  </div>
                                ))}
                              </div>
                            )}

                          {/* Options / Args split into TWO input boxes */}
                          <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-medium text-ag-text">
                                {t(locale, 'mcpArgsLabel')}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateSelectedMcp((s) => ({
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
                            {selectedMcp.args.map((arg, idx) => (
                              <div key={arg.id} className="grid grid-cols-12 gap-2 items-center">
                                <input
                                  type="text"
                                  value={arg.option}
                                  onChange={(e) =>
                                    updateSelectedMcp((s) => {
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
                                    updateSelectedMcp((s) => {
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
                                    updateSelectedMcp((s) => ({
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

                          {/* Env Vars */}
                          <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-medium text-ag-text">
                                {t(locale, 'mcpEnvLabel')}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateSelectedMcp((s) => ({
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
                            {selectedMcp.env.map((pair, idx) => (
                              <div key={pair.id} className="grid grid-cols-12 gap-2 items-center">
                                <input
                                  type="text"
                                  value={pair.key}
                                  onChange={(e) =>
                                    updateSelectedMcp((s) => {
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
                                    updateSelectedMcp((s) => {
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
                                    updateSelectedMcp((s) => ({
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

                          {/* Item #21: Read-only Startup Command Preview matching selected shell */}
                          <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-medium text-ag-text">
                                {t(locale, 'mcpPwshPreviewLabel')}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopyCmd(
                                    buildShellPreviewCommand(selectedMcp, defaultPlatformShell)
                                  )
                                }
                                className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-ag-secondary hover:text-white flex items-center gap-1"
                              >
                                {copiedCmd ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>{t(locale, 'copy')}</span>
                              </button>
                            </div>
                            <textarea
                              readOnly
                              rows={Math.min(
                                6,
                                Math.max(
                                  2,
                                  buildShellPreviewCommand(selectedMcp, defaultPlatformShell).split(
                                    '\n'
                                  ).length
                                )
                              )}
                              value={buildShellPreviewCommand(selectedMcp, defaultPlatformShell)}
                              className="w-full px-3 py-2 rounded-[10px] bg-[#09090c] border border-white/[0.08] text-[11.5px] font-mono text-[#a8c7fa] focus:outline-none select-text resize-none cursor-default"
                            />
                          </div>

                          <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                            <button
                              type="button"
                              disabled={testingMcpId === selectedMcp.id}
                              onClick={() => handleTestMcp(selectedMcp)}
                              className="px-3.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1.5 transition"
                            >
                              {testingMcpId === selectedMcp.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {testingMcpId === selectedMcp.id
                                  ? t(locale, 'mcpTesting')
                                  : t(locale, 'mcpTestBtn')}
                              </span>
                            </button>

                            {mcpStates[selectedMcp.id] && (
                              <span
                                className={`text-[12px] ${
                                  mcpStates[selectedMcp.id].connected
                                    ? 'text-emerald-300'
                                    : 'text-red-300'
                                }`}
                              >
                                {mcpStates[selectedMcp.id].connected
                                  ? t(locale, 'mcpConnectedTools', {
                                      count: mcpStates[selectedMcp.id].tools.length
                                    })
                                  : mcpStates[selectedMcp.id].error || t(locale, 'mcpDisconnected')}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </ConcentricSection>
              </>
            )}

            {/* TAB 4: 存储与路径 (Item #11 standalone warning line) */}
            {tab === 'storage' && (
              <ConcentricSection>
                <div className="text-[13.5px] font-medium text-white">
                  {t(locale, 'storageLocationLabel')}
                </div>
                <p className="text-[12px] text-ag-secondary leading-relaxed">
                  {t(locale, 'storageLocationDesc')}
                </p>
                <p className="text-[12px] text-amber-300/90 leading-relaxed">
                  {t(locale, 'storageLocationWarning')}
                </p>

                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    readOnly
                    value={settings.storageRoot}
                    className="flex-1 px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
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

                <div className="pt-1 text-[11.5px] font-mono text-ag-muted space-y-1">
                  <div>
                    {settings.storageRoot}
                    {pathSep}chat{pathSep}&lt;Workspace&gt;{pathSep}&lt;Session&gt;
                  </div>
                  <div>
                    {settings.storageRoot}
                    {pathSep}generated{pathSep}&lt;Workspace&gt;
                  </div>
                </div>
              </ConcentricSection>
            )}

            {/* TAB 5: 界面与绘制 (Items #16 & #17 Tray + Notifications) */}
            {tab === 'editor' && (
              <>
                <ConcentricSection>
                  <label className="block text-[13px] font-medium text-white">
                    {t(locale, 'languageLabel')}
                  </label>
                  <select
                    value={localeDraft}
                    onChange={(e) => setLocaleDraft(e.target.value as Locale)}
                    className="w-full max-w-[260px] px-3 py-2 rounded-[10px] bg-ag-bg border border-ag-border text-[13px] text-white"
                  >
                    <option value="zh_CN">简体中文 (zh_CN)</option>
                    <option value="en_US">English (en_US)</option>
                  </select>
                </ConcentricSection>

                <ConcentricSection>
                  <div className="flex items-center justify-between text-[13px] text-white">
                    <span>{t(locale, 'selStabilizer')}</span>
                    <ToggleSwitch checked={stabEnabled} onChange={setStabEnabled} />
                  </div>
                  <div>
                    <div className="flex justify-between text-[12px] text-ag-secondary mb-1">
                      <span>{t(locale, 'selStabilizerStrength')}</span>
                      <span>{stabStrength}%</span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      value={stabStrength}
                      onChange={(e) => setStabStrength(Number(e.target.value))}
                      className="w-full accent-white"
                    />
                  </div>
                </ConcentricSection>

                <ConcentricSection>
                  <div className="flex items-center justify-between text-[13px] text-white">
                    <span>{t(locale, 'psdApplyStyles')}</span>
                    <ToggleSwitch checked={applyStylesDefault} onChange={setApplyStylesDefault} />
                  </div>
                  <div className="flex items-center justify-between text-[13px] text-white pt-2 border-t border-white/[0.06]">
                    <span>{t(locale, 'minimizeToTrayLabel')}</span>
                    <ToggleSwitch checked={minimizeToTray} onChange={setMinimizeToTray} />
                  </div>
                  <div className="flex items-center justify-between text-[13px] text-white pt-2 border-t border-white/[0.06]">
                    <span>{t(locale, 'enableNotificationsLabel')}</span>
                    <ToggleSwitch
                      checked={enableSystemNotifications}
                      onChange={setEnableSystemNotifications}
                    />
                  </div>
                </ConcentricSection>
              </>
            )}

            {/* TAB 6: Python 环境 (Items #10 & #22 — "Python已就绪", no vendor logo copyright!) */}
            {tab === 'runtime' && (
              <ConcentricSection>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[13.5px] font-medium text-white">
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

                <div className="space-y-1.5 text-[12px] font-mono text-ag-secondary bg-ag-bg p-3 rounded-[10px] border border-white/[0.06]">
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
              </ConcentricSection>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
