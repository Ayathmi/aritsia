import React, { useEffect, useState } from 'react'
import {
  ArrowLeft,
  KeyRound,
  Cpu,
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
  Wand2
} from 'lucide-react'
import type {
  ImageApiType,
  Locale,
  McpServerConfig,
  McpServerRuntimeState,
  ModelProfile,
  TextApiType
} from '@shared/types'
import {
  CONTEXT_LENGTH_PRESETS,
  getDefaultImageBaseUrl,
  MAX_OUTPUT_PRESETS,
  resolveModelProfile
} from '@shared/models'
import { buildPwshPreviewCommand } from '@shared/mcp-utils'
import { ADOBE_READ_TOOLS, ADOBE_WRITE_TOOLS } from '@shared/agent-tools'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { VendorIcon } from '../ui/VendorIcon'
import { NumberInput } from '../ui/NumberInput'

type SettingsTab = 'api' | 'models' | 'mcp' | 'storage' | 'editor' | 'runtime'

export const SettingsView: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const pythonStatus = useAppStore((s) => s.pythonStatus)
  const closeSettingsView = useAppStore((s) => s.closeSettingsView)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const migrateStorage = useAppStore((s) => s.migrateStorage)
  const refreshPythonStatus = useAppStore((s) => s.refreshPythonStatus)
  const showToast = useAppStore((s) => s.showToast)

  const [tab, setTab] = useState<SettingsTab>('api')
  const [useSameApiKey, setUseSameApiKey] = useState(true)
  const [textKey, setTextKey] = useState('')
  const [textApiType, setTextApiType] = useState<TextApiType>('responses')
  const [textUseCustom, setTextUseCustom] = useState(false)
  const [textCustomUrl, setTextCustomUrl] = useState('')

  const [imageKey, setImageKey] = useState('')
  const [imageApiType, setImageApiType] = useState<ImageApiType>('images')
  const [imageUseCustom, setImageUseCustom] = useState(false)
  const [imageCustomUrl, setImageCustomUrl] = useState('')

  const [defaultTextModel, setDefaultTextModel] = useState('')
  const [defaultImageModel, setDefaultImageModel] = useState('')
  const [textModels, setTextModels] = useState<string[]>([])
  const [imageModels, setImageModels] = useState<string[]>([])
  const [reasoningEffort, setReasoningEffort] = useState<string>('')
  const [autoMergePsdInAutoMode, setAutoMergePsdInAutoMode] = useState(true)

  // Model Management state
  const [modelProfiles, setModelProfiles] = useState<Record<string, ModelProfile>>({})
  const [selectedProfileModel, setSelectedProfileModel] = useState<string>('')
  const [newModelInput, setNewModelInput] = useState<string>('')

  // MCP & Adobe Tools state (Items #5 & #7)
  const [enableAdobeTools, setEnableAdobeTools] = useState(true)
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([])
  const [selectedMcpId, setSelectedMcpId] = useState<string>('')
  const [mcpStates, setMcpStates] = useState<Record<string, McpServerRuntimeState>>({})
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null)
  const [importingMcpb, setImportingMcpb] = useState(false)
  const [copiedPwsh, setCopiedPwsh] = useState(false)

  const [localeDraft, setLocaleDraft] = useState<Locale>('zh_CN')
  const [stabEnabled, setStabEnabled] = useState(true)
  const [stabStrength, setStabStrength] = useState(55)
  const [applyStylesDefault, setApplyStylesDefault] = useState(true)

  const [fetching, setFetching] = useState(false)
  const [fetchInfo, setFetchInfo] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [migrating, setMigrating] = useState(false)
  const [migrateMsg, setMigrateMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!settings) return
    setUseSameApiKey(settings.useSameApiKey)
    setTextKey(settings.textApi.apiKey)
    setTextApiType(settings.textApi.apiType)
    setTextUseCustom(settings.textApi.useCustomBaseUrl)
    setTextCustomUrl(settings.textApi.customBaseUrl)
    setImageKey(settings.imageApi.apiKey)
    setImageApiType(settings.imageApi.apiType)
    setImageUseCustom(settings.imageApi.useCustomBaseUrl)
    setImageCustomUrl(settings.imageApi.customBaseUrl)
    setDefaultTextModel(settings.defaultTextModel)
    setDefaultImageModel(settings.defaultImageModel)
    setTextModels(settings.cachedTextModels || [])
    setImageModels(settings.cachedImageModels || [])
    setReasoningEffort(settings.reasoningEffort ?? '')
    setAutoMergePsdInAutoMode(settings.autoMergePsdInAutoMode ?? true)
    setEnableAdobeTools(settings.enableAdobeTools ?? true)
    const servers = structuredClone(settings.mcpServers || [])
    setMcpServers(servers)
    setSelectedMcpId((prev) =>
      prev && servers.some((s) => s.id === prev) ? prev : servers[0]?.id || ''
    )
    setModelProfiles(structuredClone(settings.modelProfiles || {}))
    const initialModel =
      settings.defaultTextModel ||
      settings.cachedTextModels?.[0] ||
      Object.keys(settings.modelProfiles || {})[0] ||
      ''
    setSelectedProfileModel(initialModel)
    setNewModelInput('')
    setLocaleDraft(settings.locale)
    setStabEnabled(settings.stabilizer.enabled)
    setStabStrength(settings.stabilizer.strength)
    setApplyStylesDefault(settings.applyPsdStylesByDefault)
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
  }, [settings])

  if (!settings) return null
  const locale = settings.locale
  const pathSep = window.aritsia.platform === 'win32' ? '\\' : '/'
  const effectiveImageKey = useSameApiKey ? textKey : imageKey
  const effectiveImageUseCustom = useSameApiKey ? textUseCustom : imageUseCustom
  const effectiveImageCustomUrl = useSameApiKey ? textCustomUrl : imageCustomUrl
  const imageDefaultUrl = getDefaultImageBaseUrl(imageApiType)

  const handleToggleSameKey = (checked: boolean) => {
    setUseSameApiKey(checked)
    if (checked) {
      setImageUseCustom(textUseCustom)
      setImageCustomUrl(textCustomUrl)
    }
  }

  const managedTextModels = Array.from(
    new Set([defaultTextModel, ...textModels, ...Object.keys(modelProfiles)].filter(Boolean))
  )

  const activeProfile: ModelProfile | null = selectedProfileModel
    ? resolveModelProfile(selectedProfileModel, modelProfiles)
    : null

  const updateActiveProfile = (updater: (prev: ModelProfile) => ModelProfile) => {
    if (!selectedProfileModel) return
    setModelProfiles((prev) => {
      const base = resolveModelProfile(selectedProfileModel, prev)
      return {
        ...prev,
        [selectedProfileModel]: updater(base)
      }
    })
  }

  const handleAddCustomModel = () => {
    const id = newModelInput.trim()
    if (!id) return
    if (!textModels.includes(id)) {
      setTextModels((prev) => [id, ...prev])
    }
    setModelProfiles((prev) => ({
      ...prev,
      [id]: resolveModelProfile(id, prev)
    }))
    setSelectedProfileModel(id)
    setNewModelInput('')
  }

  const handleFetchModels = async () => {
    setFetching(true)
    setFetchInfo(null)
    try {
      let nextText: string[] = textModels
      let nextImg: string[] = imageModels

      if (textKey.trim()) {
        const res = await window.aritsia.openai.fetchModels({
          apiKey: textKey.trim(),
          useCustomBaseUrl: textUseCustom,
          customBaseUrl: textCustomUrl
        })
        nextText = res.textModels
        if (useSameApiKey && (imageApiType === 'images' || imageApiType === 'responses')) {
          nextImg = res.imageModels
        }
      }

      const needSeparateImgFetch =
        effectiveImageKey.trim() &&
        (!useSameApiKey || (imageApiType !== 'images' && imageApiType !== 'responses'))

      if (needSeparateImgFetch) {
        try {
          const res = await window.aritsia.openai.fetchModels(
            {
              apiKey: effectiveImageKey.trim(),
              useCustomBaseUrl: effectiveImageUseCustom,
              customBaseUrl: effectiveImageCustomUrl
            },
            imageDefaultUrl
          )
          nextImg = res.imageModels.length > 0 ? res.imageModels : res.all
        } catch {
          // Regional providers without /models endpoint allow direct model input
        }
      }

      setTextModels(nextText)
      setImageModels(nextImg)
      if (!selectedProfileModel && nextText.length > 0) {
        setSelectedProfileModel(nextText[0])
      }
      setFetchInfo({
        kind: 'ok',
        text: t(locale, 'fetchModelsSuccess', { text: nextText.length, image: nextImg.length })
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
      args: [{ id: `arg_${Date.now()}`, option: '-y', value: '' }],
      env: []
    }
    setMcpServers((prev) => [...prev, next])
    setSelectedMcpId(id)
  }

  const handleDeleteMcp = (id: string) => {
    setMcpServers((prev) => {
      const next = prev.filter((s) => s.id !== id)
      if (selectedMcpId === id) {
        setSelectedMcpId(next[0]?.id || '')
      }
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

  const handleCopyPwsh = (cmd: string) => {
    void navigator.clipboard.writeText(cmd)
    setCopiedPwsh(true)
    setTimeout(() => setCopiedPwsh(false), 1600)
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

  const handleSave = async () => {
    await updateSettings({
      locale: localeDraft,
      useSameApiKey,
      textApi: {
        apiKey: textKey.trim(),
        apiType: textApiType,
        useCustomBaseUrl: textUseCustom,
        customBaseUrl: textCustomUrl.trim()
      },
      imageApi: {
        apiKey: effectiveImageKey.trim(),
        apiType: imageApiType,
        useCustomBaseUrl: effectiveImageUseCustom,
        customBaseUrl: effectiveImageCustomUrl.trim()
      },
      defaultTextModel: defaultTextModel.trim(),
      defaultImageModel: defaultImageModel.trim(),
      cachedTextModels: textModels,
      cachedImageModels: imageModels,
      modelProfiles,
      reasoningEffort,
      autoMergePsdInAutoMode,
      enableAdobeTools,
      mcpServers,
      stabilizer: { enabled: stabEnabled, strength: stabStrength },
      applyPsdStylesByDefault: applyStylesDefault
    })
    showToast(t(localeDraft, 'savedToast'))
  }

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'api', label: t(locale, 'settingsTabApi'), icon: <KeyRound className="w-4 h-4" /> },
    { id: 'models', label: t(locale, 'settingsTabModels'), icon: <Cpu className="w-4 h-4" /> },
    { id: 'mcp', label: t(locale, 'settingsTabMcp'), icon: <Plug className="w-4 h-4" /> },
    { id: 'storage', label: t(locale, 'settingsTabStorage'), icon: <HardDrive className="w-4 h-4" /> },
    { id: 'editor', label: t(locale, 'settingsTabEditor'), icon: <Sliders className="w-4 h-4" /> },
    { id: 'runtime', label: t(locale, 'settingsTabRuntime'), icon: <Terminal className="w-4 h-4" /> }
  ]

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-ag-bg animate-ag-fade-up">
      {/* Full-Screen Settings Top Bar with Top-Left Back Button (Item #3) */}
      <header className="h-[52px] shrink-0 px-5 border-b border-white/[0.07] flex items-center justify-between gap-4 bg-ag-sidebar/70">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={closeSettingsView}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.07] transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t(locale, 'settingsBack')}</span>
          </button>
          <div className="h-4 w-[1px] bg-white/[0.1]" />
          <h1 className="text-[15px] font-medium text-white">{t(locale, 'settingsTitle')}</h1>
        </div>

        <button
          type="button"
          onClick={handleSave}
          className="px-5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[13px] hover:bg-white/90 transition"
        >
          {t(locale, 'saveSettings')}
        </button>
      </header>

      {/* Body: Flat Left Nav Rail + Flat Scrollable Content (No multi-layer nested boxes) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <nav className="w-[216px] shrink-0 border-r border-white/[0.06] bg-ag-sidebar/40 p-3 space-y-1 overflow-y-auto">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => setTab(tb.id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] transition ${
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

        <div className="flex-1 overflow-y-auto px-8 py-6">
          <div className="max-w-[880px] mx-auto space-y-5">
            {/* TAB 1: API & Default Models */}
            {tab === 'api' && (
              <>
                {/* Text Model API */}
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3.5">
                  <div className="text-[13px] font-medium text-white">
                    {t(locale, 'textApiSection')}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'apiKeyLabel')}
                      </label>
                      <input
                        type="password"
                        value={textKey}
                        onChange={(e) => setTextKey(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white focus:outline-none focus:border-white/30"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'apiTypeLabel')}
                      </label>
                      <select
                        value={textApiType}
                        onChange={(e) => setTextApiType(e.target.value as TextApiType)}
                        className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white"
                      >
                        <option value="responses">{t(locale, 'apiTypeResponses')}</option>
                        <option value="chat_completions">{t(locale, 'apiTypeChat')}</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <div className="flex items-center gap-2 text-[12px] text-ag-secondary">
                      <Globe className="w-3.5 h-3.5" />
                      <span>{t(locale, 'customBaseUrlToggle')}</span>
                    </div>
                    <ToggleSwitch size="sm" checked={textUseCustom} onChange={setTextUseCustom} />
                  </div>
                  {textUseCustom && (
                    <input
                      type="text"
                      value={textCustomUrl}
                      onChange={(e) => setTextCustomUrl(e.target.value)}
                      placeholder={t(locale, 'customBaseUrlPlaceholder')}
                      className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                    />
                  )}
                </section>

                {/* Image Generation Model API — Embedded "Use Text Model API Key" toggle (Items #1 & #15) */}
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3.5">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span className="text-[13px] font-medium text-white">
                      {t(locale, 'imageApiSection')}
                    </span>
                    <div
                      onClick={() => handleToggleSameKey(!useSameApiKey)}
                      className="flex items-center gap-2.5 cursor-pointer select-none"
                    >
                      <span className="text-[12px] text-ag-secondary">
                        {t(locale, 'useTextApiKey')}
                      </span>
                      <ToggleSwitch
                        size="sm"
                        checked={useSameApiKey}
                        onChange={handleToggleSameKey}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {!useSameApiKey && (
                      <div>
                        <label className="block text-[11.5px] text-ag-secondary mb-1">
                          {t(locale, 'apiKeyLabel')}
                        </label>
                        <input
                          type="password"
                          value={imageKey}
                          onChange={(e) => setImageKey(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white"
                        />
                      </div>
                    )}
                    <div className={useSameApiKey ? 'md:col-span-2' : ''}>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'apiTypeLabel')}
                      </label>
                      <select
                        value={imageApiType}
                        onChange={(e) => setImageApiType(e.target.value as ImageApiType)}
                        className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white"
                      >
                        <option value="images">{t(locale, 'apiTypeImages')}</option>
                        <option value="responses">{t(locale, 'apiTypeResponsesImage')}</option>
                        <option value="volcengine">{t(locale, 'apiTypeVolcengine')}</option>
                        <option value="bailian">{t(locale, 'apiTypeBailian')}</option>
                        <option value="scnet">{t(locale, 'apiTypeScnet')}</option>
                      </select>
                    </div>
                  </div>

                  {useSameApiKey ? (
                    <div className="text-[12px] text-ag-muted flex items-center gap-2">
                      <Globe className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {t(locale, 'useTextApiKeySyncedHint')} ·{' '}
                        {textUseCustom && textCustomUrl.trim()
                          ? textCustomUrl.trim()
                          : imageDefaultUrl}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between pt-1">
                        <div className="flex items-center gap-2 text-[12px] text-ag-secondary">
                          <Globe className="w-3.5 h-3.5" />
                          <span>{t(locale, 'customBaseUrlToggle')}</span>
                        </div>
                        <ToggleSwitch
                          size="sm"
                          checked={imageUseCustom}
                          onChange={setImageUseCustom}
                        />
                      </div>
                      {imageUseCustom ? (
                        <input
                          type="text"
                          value={imageCustomUrl}
                          onChange={(e) => setImageCustomUrl(e.target.value)}
                          placeholder={imageDefaultUrl}
                          className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                        />
                      ) : (
                        <p className="text-[11.5px] text-ag-muted">
                          {t(locale, 'providerEndpointHint', { url: imageDefaultUrl })}
                        </p>
                      )}
                    </>
                  )}
                </section>

                {/* Default Models */}
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-medium text-white">
                      {t(locale, 'defaultModelsSection')}
                    </span>
                    <button
                      type="button"
                      onClick={handleFetchModels}
                      disabled={fetching}
                      className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-[12px] text-white flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin' : ''}`} />
                      <span>{t(locale, 'fetchModelsBtn')}</span>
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

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'defaultTextModel')}
                      </label>
                      {textModels.length > 0 ? (
                        <select
                          value={defaultTextModel}
                          onChange={(e) => setDefaultTextModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                        >
                          {!textModels.includes(defaultTextModel) && defaultTextModel && (
                            <option value={defaultTextModel}>{defaultTextModel}</option>
                          )}
                          {textModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={defaultTextModel}
                          onChange={(e) => setDefaultTextModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                        />
                      )}
                    </div>

                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'defaultImageModel')}
                      </label>
                      {imageModels.length > 0 ? (
                        <select
                          value={defaultImageModel}
                          onChange={(e) => setDefaultImageModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                        >
                          {!imageModels.includes(defaultImageModel) && defaultImageModel && (
                            <option value={defaultImageModel}>{defaultImageModel}</option>
                          )}
                          {imageModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={defaultImageModel}
                          onChange={(e) => setDefaultImageModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                        />
                      )}
                    </div>
                  </div>
                </section>

                {/* Auto-Generate Auto-Merge PSD Copy Toggle (Item #12) */}
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] flex items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-medium text-white">
                      {t(locale, 'autoMergePsdToggle')}
                    </div>
                    <p className="text-[12px] text-ag-muted">
                      {t(locale, 'autoMergePsdDesc')}
                    </p>
                  </div>
                  <ToggleSwitch
                    checked={autoMergePsdInAutoMode}
                    onChange={setAutoMergePsdInAutoMode}
                  />
                </section>
              </>
            )}

            {/* TAB 2: Model Management (Items #6, #8, #9) */}
            {tab === 'models' && (
              <div className="space-y-4">
                <div className="text-[14px] font-medium text-white">
                  {t(locale, 'modelMgmtTitle')}
                </div>

                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3">
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedProfileModel}
                      onChange={(e) => setSelectedProfileModel(e.target.value)}
                      className="flex-1 px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white"
                    >
                      {managedTextModels.length === 0 && (
                        <option value="">{t(locale, 'modelMgmtSelect')}</option>
                      )}
                      {managedTextModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newModelInput}
                      onChange={(e) => setNewModelInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleAddCustomModel()
                      }}
                      placeholder={t(locale, 'modelMgmtAddCustom')}
                      className="flex-1 px-3 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomModel}
                      className="px-3.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12.5px] text-white flex items-center gap-1 transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t(locale, 'modelMgmtAddBtn')}</span>
                    </button>
                  </div>
                </section>

                {activeProfile && (
                  <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-5">
                    <div className="flex items-center gap-2.5 pb-3 border-b border-white/[0.07]">
                      <VendorIcon modelId={activeProfile.modelId} className="w-4 h-4" />
                      <span className="text-[13.5px] font-medium text-white">
                        {activeProfile.modelId}
                      </span>
                    </div>

                    {/* Context Length & Max Output Length with Custom NumberInput & Updated Presets */}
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

                    {/* Custom Reasoning Effort Tiers */}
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

                          <div className="grid grid-cols-12 gap-2 px-1 text-[11px] text-ag-muted">
                            <div className="col-span-5">{t(locale, 'reasoningTierDisplay')}</div>
                            <div className="col-span-6">{t(locale, 'reasoningTierApiValue')}</div>
                            <div className="col-span-1" />
                          </div>

                          <div className="space-y-1.5">
                            {activeProfile.reasoningLevels.map((lvl, idx) => (
                              <div key={lvl.id} className="grid grid-cols-12 gap-2 items-center">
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
                                  placeholder="Low / Medium / High"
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
                                  placeholder="none / minimal / low / medium / high / xhigh"
                                  className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
                                />
                                <button
                                  type="button"
                                  disabled={activeProfile.reasoningLevels.length <= 1}
                                  onClick={() =>
                                    updateActiveProfile((p) => ({
                                      ...p,
                                      reasoningLevels: p.reasoningLevels.filter((_, i) => i !== idx)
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
                  </section>
                )}

                <p className="text-[11.5px] text-ag-muted px-1">
                  {t(locale, 'vendorLogoCopyright')}
                </p>
              </div>
            )}

            {/* TAB 3: MCP Integration & Built-in Adobe Tools (Items #5 & #7) */}
            {tab === 'mcp' && (
              <div className="space-y-5">
                {/* Built-in Adobe Photoshop & Illustrator Tools */}
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-[13.5px] font-medium text-white">
                        <Wand2 className="w-4 h-4 text-ag-accent" />
                        <span>{t(locale, 'adobeToolsSection')}</span>
                      </div>
                      <p className="text-[12px] text-ag-muted leading-relaxed">
                        {t(locale, 'adobeToolsDesc')}
                      </p>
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

                {/* MCP Server Manager */}
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-4">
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
                      {/* Server List */}
                      <div className="lg:col-span-4 space-y-1.5">
                        {mcpServers.map((srv) => {
                          const rt = mcpStates[srv.id]
                          const selected = srv.id === selectedMcpId
                          return (
                            <div
                              key={srv.id}
                              onClick={() => setSelectedMcpId(srv.id)}
                              className={`p-2.5 rounded-lg border cursor-pointer transition flex items-center justify-between gap-2 ${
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
                                  {rt?.connected && (
                                    <span>· {rt.tools.length} tools</span>
                                  )}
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
                                  title={t(locale, 'delete')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>

                      {/* Selected Server Editor */}
                      {selectedMcp && (
                        <div className="lg:col-span-8 space-y-4 border-t lg:border-t-0 lg:border-l border-white/[0.07] pt-4 lg:pt-0 lg:pl-4">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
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
                                className="w-full px-3 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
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
                                className="w-full px-3 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
                              />
                            </div>
                          </div>

                          {selectedMcp.description && (
                            <p className="text-[11.5px] text-ag-muted">{selectedMcp.description}</p>
                          )}

                          {/* MCPB user_config fields */}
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
                                      className="w-full px-3 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white"
                                    />
                                  </div>
                                ))}
                              </div>
                            )}

                          {/* Options / Arguments — Split into TWO Input Boxes (Option + Value) per Item #5 */}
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

                            {selectedMcp.args.length > 0 && (
                              <div className="space-y-1.5">
                                {selectedMcp.args.map((arg, idx) => (
                                  <div
                                    key={arg.id}
                                    className="grid grid-cols-12 gap-2 items-center"
                                  >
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
                            )}
                          </div>

                          {/* Environment Variables */}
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

                            {selectedMcp.env.length > 0 && (
                              <div className="space-y-1.5">
                                {selectedMcp.env.map((pair, idx) => (
                                  <div
                                    key={pair.id}
                                    className="grid grid-cols-12 gap-2 items-center"
                                  >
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
                            )}
                          </div>

                          {/* Real-Time Non-Editable PowerShell (pwsh) Command Preview (Item #5) */}
                          <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-medium text-ag-text">
                                {t(locale, 'mcpPwshPreviewLabel')}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopyPwsh(buildPwshPreviewCommand(selectedMcp))
                                }
                                className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-ag-secondary hover:text-white flex items-center gap-1"
                              >
                                {copiedPwsh ? (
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
                                Math.max(2, buildPwshPreviewCommand(selectedMcp).split('\n').length)
                              )}
                              value={buildPwshPreviewCommand(selectedMcp)}
                              className="w-full px-3 py-2 rounded-lg bg-[#09090c] border border-white/[0.08] text-[11.5px] font-mono text-[#a8c7fa] focus:outline-none select-text resize-none cursor-default"
                            />
                          </div>

                          {/* Test & Discover Tools */}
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

                          {mcpStates[selectedMcp.id]?.tools?.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {mcpStates[selectedMcp.id].tools.map((tl) => (
                                <span
                                  key={tl.qualifiedName}
                                  title={tl.description}
                                  className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-mono text-emerald-300"
                                >
                                  {tl.name}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* TAB 4: Storage & Paths */}
            {tab === 'storage' && (
              <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3">
                <div className="text-[13.5px] font-medium text-white">
                  {t(locale, 'storageLocationLabel')}
                </div>
                <p className="text-[12px] text-ag-secondary leading-relaxed">
                  {t(locale, 'storageLocationDesc')}
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={settings.storageRoot}
                    className="flex-1 px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[12.5px] text-white font-mono"
                  />
                  <button
                    type="button"
                    disabled={migrating}
                    onClick={handleChangeStorage}
                    className="px-3.5 py-2 rounded-lg bg-white text-[#09090b] font-medium text-[12.5px] hover:bg-white/90 disabled:opacity-50 flex items-center gap-1.5 shrink-0"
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
            )}

            {/* TAB 5: Interface & Drawing (Item #4: stabilizer note removed!) */}
            {tab === 'editor' && (
              <div className="space-y-4">
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3">
                  <label className="block text-[13px] font-medium text-white">
                    {t(locale, 'languageLabel')}
                  </label>
                  <select
                    value={localeDraft}
                    onChange={(e) => setLocaleDraft(e.target.value as Locale)}
                    className="w-full max-w-[260px] px-3 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white"
                  >
                    <option value="zh_CN">简体中文 (zh_CN)</option>
                    <option value="en_US">English (en_US)</option>
                  </select>
                </section>

                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3">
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
                </section>

                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08]">
                  <div className="flex items-center justify-between text-[13px] text-white">
                    <span>{t(locale, 'psdApplyStyles')}</span>
                    <ToggleSwitch
                      checked={applyStylesDefault}
                      onChange={setApplyStylesDefault}
                    />
                  </div>
                </section>
              </div>
            )}

            {/* TAB 6: Python Environment */}
            {tab === 'runtime' && (
              <div className="space-y-4">
                <section className="p-4 rounded-xl bg-[#111216] border border-white/[0.08] space-y-3">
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

                  <div className="space-y-1.5 text-[12px] font-mono text-ag-secondary bg-ag-bg p-3 rounded-lg border border-white/[0.06]">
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

                <p className="text-[11.5px] text-ag-muted px-1">
                  {t(locale, 'vendorLogoCopyright')}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
