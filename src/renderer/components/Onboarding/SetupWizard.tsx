import React, { useState } from 'react'
import { RefreshCw, CheckCircle2, AlertCircle, Globe, ArrowLeft } from 'lucide-react'
import type { ImageApiType, TextApiType } from '@shared/types'
import { autoPopulateModelProfiles, getDefaultImageBaseUrl } from '@shared/models'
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
  const effectiveImageUseCustomUrl = useSameApiKey ? textUseCustomUrl : imageUseCustomUrl
  const effectiveImageCustomUrl = useSameApiKey ? textCustomUrl : imageCustomUrl

  const handleToggleSameKey = (checked: boolean) => {
    setUseSameApiKey(checked)
    if (checked) {
      setImageUseCustomUrl(textUseCustomUrl)
      setImageCustomUrl(textCustomUrl)
    }
  }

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
        if (useSameApiKey && (imageApiType === 'images' || imageApiType === 'responses')) {
          fetchedImage = resText.imageModels
        }
      }

      const needSeparateImageFetch =
        effectiveImageKey.trim() &&
        (!useSameApiKey || (imageApiType !== 'images' && imageApiType !== 'responses'))

      if (needSeparateImageFetch) {
        try {
          const resImg = await window.aritsia.openai.fetchModels(
            {
              apiKey: effectiveImageKey.trim(),
              useCustomBaseUrl: effectiveImageUseCustomUrl,
              customBaseUrl: effectiveImageCustomUrl
            },
            getDefaultImageBaseUrl(imageApiType)
          )
          fetchedImage = resImg.imageModels.length > 0 ? resImg.imageModels : resImg.all
        } catch {
          // Some regional image providers (e.g. DashScope) do not expose /models; allow manual entry
        }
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
          fetchedImage.find((m) => m.includes('seedream')) ||
          fetchedImage.find((m) => m.includes('wan')) ||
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

    const populatedProfiles = autoPopulateModelProfiles(
      [...textModels, defaultTextModel.trim()],
      settings.modelProfiles || {}
    )

    try {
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
          useCustomBaseUrl: effectiveImageUseCustomUrl,
          customBaseUrl: effectiveImageCustomUrl.trim()
        },
        defaultTextModel: defaultTextModel.trim(),
        defaultImageModel: defaultImageModel.trim(),
        cachedTextModels: textModels,
        cachedImageModels: imageModels,
        modelProfiles: populatedProfiles
      }, { verifySecrets: true })
      onComplete()
    } catch (err) {
      setValidationErr(err instanceof Error ? err.message : String(err))
    }
  }

  const imageDefaultUrl = getDefaultImageBaseUrl(imageApiType)
  const imageModelPlaceholder =
    imageApiType === 'volcengine'
      ? 'doubao-seedream-4-0-250828'
      : imageApiType === 'bailian'
        ? 'wan2.6-image / wanx2.1-t2i-turbo'
        : imageApiType === 'scnet'
          ? 'Qwen-Image / FLUX.1-dev'
          : imageApiType === 'gemini'
            ? 'gemini-2.5-flash-image / gemini-3-pro-image-preview'
            : 'gpt-image-1 / gpt-image-1.5'

  return (
    <div className="flex-1 w-full overflow-y-auto bg-ag-bg flex flex-col">
      <div className="w-full max-w-[840px] m-auto px-4 sm:px-8 py-5 animate-ag-fade-up">
        <div className="mb-4">
          <h2 className="text-[22px] font-medium text-white tracking-tight">
            {t(locale, 'wizardTitle')}
          </h2>
        </div>

        <div className="divide-y divide-ag-border">
          <div className="py-5 space-y-3">
            <div className="text-sm font-medium text-ag-text">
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
                  placeholder={t(locale, 'apiKeyPlaceholder')}
                  className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                />
              </div>

              <div>
                <label className="block text-[11.5px] text-ag-secondary mb-1">
                  {t(locale, 'apiTypeLabel')}
                </label>
                <select
                  value={textApiType}
                  onChange={(e) => setTextApiType(e.target.value as TextApiType)}
                  className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text focus:outline-none focus:border-ag-accent"
                >
                  <option value="responses">{t(locale, 'apiTypeResponses')}</option>
                  <option value="chat_completions">{t(locale, 'apiTypeChat')}</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 text-[12px] text-ag-secondary shrink-0">
                <Globe className="w-3.5 h-3.5 opacity-70" />
                <span>{t(locale, 'customBaseUrlToggle')}</span>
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
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                />
              ) : (
                <span className="text-[11.5px] text-ag-muted truncate">
                  {t(locale, 'officialEndpointHint')}
                </span>
              )}
            </div>
          </div>

          <div className="py-5 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="text-sm font-medium text-ag-text">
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
                    placeholder={t(locale, 'apiKeyPlaceholder')}
                    className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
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
                  className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text focus:outline-none focus:border-ag-accent"
                >
                  <option value="images">{t(locale, 'apiTypeImages')}</option>
                  <option value="responses">{t(locale, 'apiTypeResponsesImage')}</option>
                  <option value="volcengine">{t(locale, 'apiTypeVolcengine')}</option>
                  <option value="bailian">{t(locale, 'apiTypeBailian')}</option>
                  <option value="scnet">{t(locale, 'apiTypeScnet')}</option>
                  <option value="gemini">{t(locale, 'apiTypeGemini')}</option>
                </select>
              </div>
            </div>

            {useSameApiKey ? (
              <div className="flex items-center gap-2 text-[11.5px] text-ag-muted">
                <Globe className="w-3.5 h-3.5 opacity-60 shrink-0" />
                <span className="truncate">
                  {t(locale, 'useTextApiKeySyncedHint')} ·{' '}
                  {textUseCustomUrl && textCustomUrl.trim()
                    ? textCustomUrl.trim()
                    : imageDefaultUrl}
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 text-[12px] text-ag-secondary shrink-0">
                  <Globe className="w-3.5 h-3.5 opacity-70" />
                  <span>{t(locale, 'customBaseUrlToggle')}</span>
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
                    placeholder={imageDefaultUrl}
                    className="flex-1 min-w-0 px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                  />
                ) : (
                  <span className="text-[11.5px] text-ag-muted truncate">
                    {t(locale, 'providerEndpointHint', { url: imageDefaultUrl })}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="py-5 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="text-[12.5px] font-medium text-white">
                {t(locale, 'defaultModelsSection')}
              </span>
              <button
                onClick={handleFetchModels}
                disabled={fetching}
                className="ag-toolbar-action"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin' : ''}`} />
                <span>{fetching ? t(locale, 'fetchingModels') : t(locale, 'fetchModelsBtn')}</span>
              </button>
            </div>

            {fetchMsg && (
              <div
                className={`flex items-center gap-2 text-xs [overflow-wrap:anywhere] ${
                  fetchMsg.kind === 'ok'
                    ? 'text-ag-success'
                    : 'text-ag-danger'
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

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11.5px] text-ag-secondary mb-1">
                  {t(locale, 'defaultTextModel')}
                </label>
                {textModels.length > 0 ? (
                  <select
                    value={defaultTextModel}
                    onChange={(e) => setDefaultTextModel(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text focus:outline-none focus:border-ag-accent"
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
                    className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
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
                    className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text focus:outline-none focus:border-ag-accent"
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
                    placeholder={imageModelPlaceholder}
                    className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        {validationErr && (
          <div className="mt-3 flex items-center gap-2 text-[13px] text-ag-danger [overflow-wrap:anywhere]">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{validationErr}</span>
          </div>
        )}

        <div className="mt-4 flex items-center justify-between pt-3 border-t border-ag-border">
          <button
            onClick={onBack}
            className="ag-toolbar-action"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t(locale, 'wizardBack')}</span>
          </button>

          <button
            onClick={handleSubmit}
            className="ag-primary-button px-6 py-2 rounded-lg font-medium text-[13px]"
          >
            {t(locale, 'wizardComplete')}
          </button>
        </div>
      </div>
    </div>
  )
}
