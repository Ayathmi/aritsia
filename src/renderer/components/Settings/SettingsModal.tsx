import React, { useEffect, useState } from 'react'
import {
  X,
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
  Trash2
} from 'lucide-react'
import type { ImageApiType, Locale, ModelProfile, TextApiType } from '@shared/types'
import { resolveModelProfile } from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { VendorIcon } from '../ui/VendorIcon'

type SettingsTab = 'api' | 'models' | 'storage' | 'editor' | 'runtime'

export const SettingsModal: React.FC = () => {
  const open = useAppStore((s) => s.settingsModalOpen)
  const settings = useAppStore((s) => s.settings)
  const pythonStatus = useAppStore((s) => s.pythonStatus)
  const setOpen = useAppStore((s) => s.setSettingsModalOpen)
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
  const [reasoningEffort, setReasoningEffort] = useState<string>('medium')

  // Model Management state (Item #22)
  const [modelProfiles, setModelProfiles] = useState<Record<string, ModelProfile>>({})
  const [selectedProfileModel, setSelectedProfileModel] = useState<string>('')
  const [newModelInput, setNewModelInput] = useState<string>('')

  const [localeDraft, setLocaleDraft] = useState<Locale>('zh_CN')
  const [stabEnabled, setStabEnabled] = useState(true)
  const [stabStrength, setStabStrength] = useState(55)
  const [applyStylesDefault, setApplyStylesDefault] = useState(true)

  const [fetching, setFetching] = useState(false)
  const [fetchInfo, setFetchInfo] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [migrating, setMigrating] = useState(false)
  const [migrateMsg, setMigrateMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !settings) return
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
    setReasoningEffort(settings.reasoningEffort || 'medium')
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
  }, [open, settings])

  if (!open || !settings) return null
  const locale = settings.locale
  const effectiveImageKey = useSameApiKey ? textKey : imageKey

  const managedTextModels = Array.from(
    new Set(
      [
        defaultTextModel,
        ...textModels,
        ...Object.keys(modelProfiles)
      ].filter(Boolean)
    )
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
        if (useSameApiKey && textUseCustom === imageUseCustom && textCustomUrl === imageCustomUrl) {
          nextImg = res.imageModels
        }
      }
      if (
        effectiveImageKey.trim() &&
        (!useSameApiKey || textUseCustom !== imageUseCustom || textCustomUrl !== imageCustomUrl)
      ) {
        const res = await window.aritsia.openai.fetchModels({
          apiKey: effectiveImageKey.trim(),
          useCustomBaseUrl: imageUseCustom,
          customBaseUrl: imageCustomUrl
        })
        nextImg = res.imageModels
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
        useCustomBaseUrl: imageUseCustom,
        customBaseUrl: imageCustomUrl.trim()
      },
      defaultTextModel: defaultTextModel.trim(),
      defaultImageModel: defaultImageModel.trim(),
      cachedTextModels: textModels,
      cachedImageModels: imageModels,
      modelProfiles,
      reasoningEffort,
      stabilizer: { enabled: stabEnabled, strength: stabStrength },
      applyPsdStylesByDefault: applyStylesDefault
    })
    showToast(t(localeDraft, 'savedToast'))
    setOpen(false)
  }

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'api', label: t(locale, 'settingsTabApi'), icon: <KeyRound className="w-4 h-4" /> },
    { id: 'models', label: t(locale, 'settingsTabModels'), icon: <Cpu className="w-4 h-4" /> },
    { id: 'storage', label: t(locale, 'settingsTabStorage'), icon: <HardDrive className="w-4 h-4" /> },
    { id: 'editor', label: t(locale, 'settingsTabEditor'), icon: <Sliders className="w-4 h-4" /> },
    { id: 'runtime', label: t(locale, 'settingsTabRuntime'), icon: <Terminal className="w-4 h-4" /> }
  ]

  return (
    <div className="fixed inset-0 z-50 bg-black/72 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[880px] h-[84vh] bg-[#141418] border border-white/[0.11] rounded-[24px] shadow-panel p-2 flex flex-col overflow-hidden animate-ag-fade-up">
        {/* Header */}
        <div className="px-4 py-2.5 flex items-center justify-between shrink-0">
          <h3 className="text-[15.5px] font-medium text-white">{t(locale, 'settingsTitle')}</h3>
          <button
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-[10px] text-ag-muted hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Left concentric nav rail + Right concentric inner card */}
        <div className="flex-1 flex gap-2 min-h-0">
          {/* Left Tab Nav */}
          <div className="w-[192px] shrink-0 rounded-[16px] bg-[#0e0e12] border border-white/[0.06] p-2 space-y-1">
            {tabs.map((tb) => (
              <button
                key={tb.id}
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
          </div>

          {/* Right Tab Content inside concentric rounded card */}
          <div className="flex-1 overflow-y-auto rounded-[16px] bg-[#0d0d10] border border-white/[0.06] p-5 space-y-4">
            {tab === 'api' && (
              <>
                <div
                  onClick={() => setUseSameApiKey((v) => !v)}
                  className="flex items-center justify-between px-4 py-3 rounded-xl bg-ag-bg/75 border border-ag-border cursor-pointer"
                >
                  <span className="text-[13px] text-white">{t(locale, 'useSameKey')}</span>
                  <ToggleSwitch checked={useSameApiKey} onChange={setUseSameApiKey} />
                </div>

                {/* Text Model API */}
                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
                  <div className="text-[12.5px] font-medium text-white">
                    {t(locale, 'textApiSection')}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'apiKeyLabel')}
                      </label>
                      <input
                        type="password"
                        value={textKey}
                        onChange={(e) => setTextKey(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white focus:outline-none focus:border-white/30"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'apiTypeLabel')}
                      </label>
                      <select
                        value={textApiType}
                        onChange={(e) => setTextApiType(e.target.value as TextApiType)}
                        className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white"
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
                      className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
                    />
                  )}
                </div>

                {/* Image Generation Model API */}
                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
                  <div className="text-[12.5px] font-medium text-white">
                    {t(locale, 'imageApiSection')}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {!useSameApiKey && (
                      <div>
                        <label className="block text-[11.5px] text-ag-secondary mb-1">
                          {t(locale, 'apiKeyLabel')}
                        </label>
                        <input
                          type="password"
                          value={imageKey}
                          onChange={(e) => setImageKey(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white"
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
                        className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white"
                      >
                        <option value="images">{t(locale, 'apiTypeImages')}</option>
                        <option value="responses">{t(locale, 'apiTypeResponsesImage')}</option>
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
                      checked={imageUseCustom}
                      onChange={setImageUseCustom}
                    />
                  </div>
                  {imageUseCustom && (
                    <input
                      type="text"
                      value={imageCustomUrl}
                      onChange={(e) => setImageCustomUrl(e.target.value)}
                      placeholder={t(locale, 'customBaseUrlPlaceholder')}
                      className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
                    />
                  )}
                </div>

                {/* Default Models */}
                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-medium text-white">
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

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {t(locale, 'defaultTextModel')}
                      </label>
                      {textModels.length > 0 ? (
                        <select
                          value={defaultTextModel}
                          onChange={(e) => setDefaultTextModel(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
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
                          className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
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
                          className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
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
                          className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
                        />
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* Item #22: Model Management (Context Budget, Max Output Length, Custom Reasoning Tiers & API Mapping) */}
            {tab === 'models' && (
              <div className="space-y-4">
                <div className="text-[14px] font-medium text-white">
                  {t(locale, 'modelMgmtTitle')}
                </div>

                {/* Model Selector + Add Custom Model */}
                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedProfileModel}
                      onChange={(e) => setSelectedProfileModel(e.target.value)}
                      className="flex-1 px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white"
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
                      className="flex-1 px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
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
                </div>

                {activeProfile && (
                  <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-5">
                    {/* Model Header with Auto-Detected Vendor Icon */}
                    <div className="flex items-center gap-2.5 pb-3 border-b border-ag-border">
                      <VendorIcon modelId={activeProfile.modelId} className="w-4 h-4" />
                      <span className="text-[13.5px] font-medium text-white">
                        {activeProfile.modelId}
                      </span>
                    </div>

                    {/* Context Length & Max Output Length */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="block text-[12px] text-ag-secondary">
                          {t(locale, 'contextLengthLabel')} (tokens)
                        </label>
                        <input
                          type="number"
                          min={1024}
                          step={1024}
                          value={activeProfile.contextLength}
                          onChange={(e) =>
                            updateActiveProfile((p) => ({
                              ...p,
                              contextLength: Math.max(1024, Number(e.target.value) || 128000)
                            }))
                          }
                          className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white tabular-nums"
                        />
                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                          {[
                            { label: '128K', val: 128_000 },
                            { label: '200K', val: 200_000 },
                            { label: '400K', val: 400_000 },
                            { label: '1M', val: 1_047_576 }
                          ].map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() =>
                                updateActiveProfile((p) => ({ ...p, contextLength: preset.val }))
                              }
                              className="px-2 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.11] text-[11px] text-ag-secondary hover:text-white transition"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[12px] text-ag-secondary">
                          {t(locale, 'maxOutputLengthLabel')} (tokens)
                        </label>
                        <input
                          type="number"
                          min={256}
                          step={1024}
                          value={activeProfile.maxOutputTokens}
                          onChange={(e) =>
                            updateActiveProfile((p) => ({
                              ...p,
                              maxOutputTokens: Math.max(256, Number(e.target.value) || 16384)
                            }))
                          }
                          className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white tabular-nums"
                        />
                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                          {[
                            { label: '8K', val: 8_192 },
                            { label: '16K', val: 16_384 },
                            { label: '32K', val: 32_768 },
                            { label: '64K', val: 65_536 },
                            { label: '128K', val: 128_000 }
                          ].map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() =>
                                updateActiveProfile((p) => ({ ...p, maxOutputTokens: preset.val }))
                              }
                              className="px-2 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.11] text-[11px] text-ag-secondary hover:text-white transition"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Custom Reasoning Effort Tiers & API Value Mapping */}
                    <div className="pt-3 border-t border-ag-border space-y-3">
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
                                  className="col-span-5 px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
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
                                  className="col-span-6 px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white font-mono"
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
                  </div>
                )}
              </div>
            )}

            {tab === 'storage' && (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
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
                      className="flex-1 px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white font-mono"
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
                    <div>{settings.storageRoot}\chat\&lt;Workspace&gt;\&lt;Session&gt;</div>
                    <div>{settings.storageRoot}\generated\&lt;Workspace&gt;</div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'editor' && (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
                  <label className="block text-[13px] font-medium text-white">
                    {t(locale, 'languageLabel')}
                  </label>
                  <select
                    value={localeDraft}
                    onChange={(e) => setLocaleDraft(e.target.value as Locale)}
                    className="w-full max-w-[260px] px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[13px] text-white"
                  >
                    <option value="zh_CN">简体中文 (zh_CN)</option>
                    <option value="en_US">English (en_US)</option>
                  </select>
                </div>

                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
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
                  <p className="text-[11.5px] text-ag-muted">{t(locale, 'selStabilizerNote')}</p>
                </div>

                <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border">
                  <div className="flex items-center justify-between text-[13px] text-white">
                    <span>{t(locale, 'psdApplyStyles')}</span>
                    <ToggleSwitch
                      checked={applyStylesDefault}
                      onChange={setApplyStylesDefault}
                    />
                  </div>
                </div>
              </div>
            )}

            {tab === 'runtime' && (
              <div className="p-4 rounded-xl bg-ag-bg/75 border border-ag-border space-y-3">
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

                <div className="space-y-1.5 text-[12px] font-mono text-ag-secondary bg-ag-surface p-3 rounded-lg border border-ag-border">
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
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-3 pt-2.5 pb-1 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="px-4 py-1.5 rounded-lg text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.06]"
          >
            {t(locale, 'cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[13px] hover:bg-white/90 transition"
          >
            {t(locale, 'saveSettings')}
          </button>
        </div>
      </div>
    </div>
  )
}
