import React, { useState } from 'react'
import { RefreshCw, CheckCircle2, AlertCircle, Globe, ArrowLeft } from 'lucide-react'
import type { ImageApiType, TextApiType } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'

interface SetupWizardProps {
  onBack: () => void
  onComplete: () => void
}

export const SetupWizard: React.FC<SetupWizardProps> = ({ onBack, onComplete }) => {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const locale = settings.locale

  const [useSameApiKey, setUseSameApiKey] = useState(settings.useSameApiKey)
  const [textKey, setTextKey] = useState(settings.textApi.apiKey)
  const [textApiType, setTextApiType] = useState<TextApiType>(settings.textApi.apiType)
  const [textUseCustomUrl, setTextUseCustomUrl] = useState(settings.textApi.useCustomBaseUrl)
  const [textCustomUrl, setTextCustomUrl] = useState(settings.textApi.customBaseUrl)

  const [imageKey, setImageKey] = useState(settings.imageApi.apiKey)
  const [imageApiType, setImageApiType] = useState<ImageApiType>(settings.imageApi.apiType)
  const [imageUseCustomUrl, setImageUseCustomUrl] = useState(settings.imageApi.useCustomBaseUrl)
  const [imageCustomUrl, setImageCustomUrl] = useState(settings.imageApi.customBaseUrl)

  const [textModels, setTextModels] = useState<string[]>(settings.cachedTextModels || [])
  const [imageModels, setImageModels] = useState<string[]>(settings.cachedImageModels || [])
  const [defaultTextModel, setDefaultTextModel] = useState(settings.defaultTextModel)
  const [defaultImageModel, setDefaultImageModel] = useState(settings.defaultImageModel)

  const [fetching, setFetching] = useState(false)
  const [fetchMsg, setFetchMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [validationErr, setValidationErr] = useState<string | null>(null)

  const effectiveImageKey = useSameApiKey ? textKey : imageKey

  const handleFetchModels = async () => {
    setValidationErr(null)
    if (!textKey.trim() && !effectiveImageKey.trim()) {
      setValidationErr(t(locale, 'wizardNeedKeys'))
      return
    }
    setFetching(true)
    setFetchMsg(null)
    try {
      let fetchedText: string[] = []
      let fetchedImage: string[] = []

      if (textKey.trim()) {
        const resText = await window.aritsia.openai.fetchModels({
          apiKey: textKey.trim(),
          useCustomBaseUrl: textUseCustomUrl,
          customBaseUrl: textCustomUrl
        })
        fetchedText = resText.textModels
        if (
          useSameApiKey &&
          textUseCustomUrl === imageUseCustomUrl &&
          textCustomUrl === imageCustomUrl
        ) {
          fetchedImage = resText.imageModels
        }
      }

      if (
        effectiveImageKey.trim() &&
        (!useSameApiKey || textUseCustomUrl !== imageUseCustomUrl || textCustomUrl !== imageCustomUrl)
      ) {
        const resImg = await window.aritsia.openai.fetchModels({
          apiKey: effectiveImageKey.trim(),
          useCustomBaseUrl: imageUseCustomUrl,
          customBaseUrl: imageCustomUrl
        })
        fetchedImage = resImg.imageModels
      }

      setTextModels(fetchedText)
      setImageModels(fetchedImage)
      if (!defaultTextModel && fetchedText.length > 0) {
        const preferred =
          fetchedText.find((m) => m.includes('gpt-5')) ||
          fetchedText.find((m) => m.includes('gpt-4.1')) ||
          fetchedText.find((m) => m.includes('gpt-4o')) ||
          fetchedText[0]
        setDefaultTextModel(preferred)
      }
      if (!defaultImageModel && fetchedImage.length > 0) {
        const preferredImg =
          fetchedImage.find((m) => m.includes('gpt-image-1.5')) ||
          fetchedImage.find((m) => m.includes('gpt-image-1')) ||
          fetchedImage[0]
        setDefaultImageModel(preferredImg)
      }

      setFetchMsg({
        kind: 'ok',
        text: t(locale, 'fetchModelsSuccess', {
          text: fetchedText.length,
          image: fetchedImage.length
        })
      })
    } catch (err) {
      setFetchMsg({
        kind: 'err',
        text: t(locale, 'fetchModelsError', {
          error: err instanceof Error ? err.message : String(err)
        })
      })
    } finally {
      setFetching(false)
    }
  }

  const handleSubmit = async () => {
    setValidationErr(null)
    if (!textKey.trim() || !effectiveImageKey.trim()) {
      setValidationErr(t(locale, 'wizardNeedKeys'))
      return
    }
    if (!defaultTextModel.trim() || !defaultImageModel.trim()) {
      setValidationErr(t(locale, 'wizardNeedModels'))
      return
    }

    await updateSettings({
      useSameApiKey,
      textApi: {
        apiKey: textKey.trim(),
        apiType: textApiType,
        useCustomBaseUrl: textUseCustomUrl,
        customBaseUrl: textCustomUrl.trim()
      },
      imageApi: {
        apiKey: effectiveImageKey.trim(),
        apiType: imageApiType,
        useCustomBaseUrl: imageUseCustomUrl,
        customBaseUrl: imageCustomUrl.trim()
      },
      defaultTextModel: defaultTextModel.trim(),
      defaultImageModel: defaultImageModel.trim(),
      cachedTextModels: textModels,
      cachedImageModels: imageModels
    })

    onComplete()
  }

  return (
    <div className="flex-1 w-full overflow-y-auto bg-ag-bg">
      <div className="max-w-[820px] mx-auto px-8 py-10 animate-ag-fade-up">
        {/* Fullscreen Header (no floating card, no key icon plate, no subtitle) */}
        <div className="mb-8">
          <h2 className="text-[26px] font-medium text-white tracking-tight">
            {t(locale, 'wizardTitle')}
          </h2>
        </div>

        {/* Same API Key Switch — Concentric outer rounded-[18px] -> inner rounded-[13px] */}
        <div className="p-1.5 rounded-[18px] bg-[#141418] border border-white/[0.08] mb-5">
          <div
            onClick={() => setUseSameApiKey((v) => !v)}
            className="flex items-center justify-between px-4 py-3 rounded-[13px] bg-[#0e0e12] border border-white/[0.05] cursor-pointer hover:border-white/[0.11] transition"
          >
            <span className="text-[13.5px] text-ag-text">{t(locale, 'useSameKey')}</span>
            <ToggleSwitch checked={useSameApiKey} onChange={setUseSameApiKey} />
          </div>
        </div>

        {/* Text Model Section */}
        <div className="p-2 rounded-[22px] bg-[#141418] border border-white/[0.08] mb-5">
          <div className="space-y-4 p-4 rounded-[15px] bg-[#0e0e12] border border-white/[0.05]">
          <div className="text-[13px] font-medium text-white tracking-wide">
            {t(locale, 'textApiSection')}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] text-ag-secondary mb-1.5">
                {t(locale, 'apiKeyLabel')}
              </label>
              <input
                type="password"
                value={textKey}
                onChange={(e) => setTextKey(e.target.value)}
                placeholder={t(locale, 'apiKeyPlaceholder')}
                className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
              />
            </div>

            <div>
              <label className="block text-[12px] text-ag-secondary mb-1.5">
                {t(locale, 'apiTypeLabel')}
              </label>
              <select
                value={textApiType}
                onChange={(e) => setTextApiType(e.target.value as TextApiType)}
                className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white focus:outline-none focus:border-white/30"
              >
                <option value="responses">{t(locale, 'apiTypeResponses')}</option>
                <option value="chat_completions">{t(locale, 'apiTypeChat')}</option>
              </select>
            </div>
          </div>

          <div className="pt-1 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[12.5px] text-ag-secondary">
                <Globe className="w-3.5 h-3.5 opacity-70" />
                <span>{t(locale, 'customBaseUrlToggle')}</span>
              </div>
              <ToggleSwitch
                size="sm"
                checked={textUseCustomUrl}
                onChange={setTextUseCustomUrl}
              />
            </div>
            {textUseCustomUrl ? (
              <input
                type="text"
                value={textCustomUrl}
                onChange={(e) => setTextCustomUrl(e.target.value)}
                placeholder={t(locale, 'customBaseUrlPlaceholder')}
                className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
              />
            ) : (
              <p className="text-[11.5px] text-ag-muted">{t(locale, 'officialEndpointHint')}</p>
            )}
          </div>
          </div>
        </div>

        {/* Image Generation Model Section */}
        <div className="p-2 rounded-[22px] bg-[#141418] border border-white/[0.08] mb-5">
          <div className="space-y-4 p-4 rounded-[15px] bg-[#0e0e12] border border-white/[0.05]">
          <div className="text-[13px] font-medium text-white tracking-wide">
            {t(locale, 'imageApiSection')}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {!useSameApiKey && (
              <div>
                <label className="block text-[12px] text-ag-secondary mb-1.5">
                  {t(locale, 'apiKeyLabel')}
                </label>
                <input
                  type="password"
                  value={imageKey}
                  onChange={(e) => setImageKey(e.target.value)}
                  placeholder={t(locale, 'apiKeyPlaceholder')}
                  className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
                />
              </div>
            )}

            <div className={useSameApiKey ? 'md:col-span-2' : ''}>
              <label className="block text-[12px] text-ag-secondary mb-1.5">
                {t(locale, 'apiTypeLabel')}
              </label>
              <select
                value={imageApiType}
                onChange={(e) => setImageApiType(e.target.value as ImageApiType)}
                className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white focus:outline-none focus:border-white/30"
              >
                <option value="images">{t(locale, 'apiTypeImages')}</option>
                <option value="responses">{t(locale, 'apiTypeResponsesImage')}</option>
              </select>
            </div>
          </div>

          <div className="pt-1 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[12.5px] text-ag-secondary">
                <Globe className="w-3.5 h-3.5 opacity-70" />
                <span>{t(locale, 'customBaseUrlToggle')}</span>
              </div>
              <ToggleSwitch
                size="sm"
                checked={imageUseCustomUrl}
                onChange={setImageUseCustomUrl}
              />
            </div>
            {imageUseCustomUrl ? (
              <input
                type="text"
                value={imageCustomUrl}
                onChange={(e) => setImageCustomUrl(e.target.value)}
                placeholder={t(locale, 'customBaseUrlPlaceholder')}
                className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
              />
            ) : (
              <p className="text-[11.5px] text-ag-muted">{t(locale, 'officialEndpointHint')}</p>
            )}
          </div>
          </div>
        </div>

        {/* Default Models Section */}
        <div className="p-2 rounded-[22px] bg-[#141418] border border-white/[0.08]">
          <div className="p-4 rounded-[15px] bg-[#0e0e12] border border-white/[0.05] space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[13px] font-medium text-white">
              {t(locale, 'defaultModelsSection')}
            </span>
            <button
              onClick={handleFetchModels}
              disabled={fetching}
              className="px-3.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] border border-white/10 text-[12.5px] text-white flex items-center gap-2 transition disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin' : ''}`} />
              <span>{fetching ? t(locale, 'fetchingModels') : t(locale, 'fetchModelsBtn')}</span>
            </button>
          </div>

          {fetchMsg && (
            <div
              className={`flex items-center gap-2 text-[12px] px-3 py-2 rounded-lg border ${
                fetchMsg.kind === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                  : 'bg-red-500/10 border-red-500/25 text-red-300'
              }`}
            >
              {fetchMsg.kind === 'ok' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="break-all">{fetchMsg.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] text-ag-secondary mb-1.5">
                {t(locale, 'defaultTextModel')}
              </label>
              {textModels.length > 0 ? (
                <select
                  value={defaultTextModel}
                  onChange={(e) => setDefaultTextModel(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white focus:outline-none focus:border-white/30"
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
                  placeholder="gpt-5 / gpt-4.1 / gpt-4o"
                  className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
                />
              )}
            </div>

            <div>
              <label className="block text-[12px] text-ag-secondary mb-1.5">
                {t(locale, 'defaultImageModel')}
              </label>
              {imageModels.length > 0 ? (
                <select
                  value={defaultImageModel}
                  onChange={(e) => setDefaultImageModel(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white focus:outline-none focus:border-white/30"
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
                  placeholder="gpt-image-1 / gpt-image-1.5"
                  className="w-full px-3.5 py-2 rounded-lg bg-ag-bg border border-ag-border text-[13px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
                />
              )}
            </div>
          </div>
          </div>
        </div>

        {validationErr && (
          <div className="mt-5 flex items-center gap-2 text-[12.5px] text-red-300 bg-red-500/10 border border-red-500/25 rounded-lg px-3.5 py-2.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{validationErr}</span>
          </div>
        )}

        <div className="mt-8 flex items-center justify-between pt-4 border-t border-ag-border">
          <button
            onClick={onBack}
            className="px-4 py-2 rounded-lg text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.05] flex items-center gap-1.5 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t(locale, 'wizardBack')}</span>
          </button>

          <button
            onClick={handleSubmit}
            className="px-7 py-2.5 rounded-full bg-white text-[#09090b] font-medium text-[13.5px] hover:bg-white/90 transition shadow-[0_0_24px_rgba(255,255,255,0.16)]"
          >
            {t(locale, 'wizardComplete')}
          </button>
        </div>
      </div>
    </div>
  )
}
