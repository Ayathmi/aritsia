import React, { useLayoutEffect, useRef, useState } from 'react'
import { RefreshCw, CheckCircle2, AlertCircle, Globe, ArrowLeft } from 'lucide-react'
import type { ImageApiType, TextApiType } from '@shared/types'
import { autoPopulateModelProfiles, getDefaultImageBaseUrl, getDefaultTextBaseUrl } from '@shared/models'
import { protocolOptions } from '../Settings/protocolOptions'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { MenuSelect } from '../ui/MenuSelect'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { VendorIcon } from '../ui/VendorIcon'

interface SetupWizardProps {
  onBack: () => void
  onComplete: () => void
}

function modelOptions(models: string[], current: string, isImage: boolean) {
  const choices = current && !models.includes(current) ? [current, ...models] : models
  return choices.map((value) => ({
    value,
    label: value,
    icon: <VendorIcon modelId={value} isImage={isImage} />
  }))
}

export const SetupWizard: React.FC<SetupWizardProps> = ({ onBack, onComplete }) => {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const locale = settings.locale

  const [shareCredentials, setShareCredentials] = useState(settings.useSameApiKey)
  const [textKey, setTextKey] = useState(settings.textApi.apiKey)
  const [textApiType, setTextApiType] = useState<TextApiType>(settings.textApi.apiType)
  const [textUseCustomUrl, setTextUseCustomUrl] = useState(settings.textApi.useCustomBaseUrl)
  const [textCustomUrl, setTextCustomUrl] = useState(settings.textApi.customBaseUrl)

  const [imageKey, setImageKey] = useState(settings.useSameApiKey ? '' : settings.imageApi.apiKey)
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

  const textDefaultUrl = getDefaultTextBaseUrl(textApiType)
  const imageDefaultUrl = getDefaultImageBaseUrl(imageApiType)
  const canShareKey = textDefaultUrl === imageDefaultUrl || (textUseCustomUrl && !!textCustomUrl.trim())
  const useSameApiKey = shareCredentials && canShareKey
  const effectiveImageKey = useSameApiKey ? textKey : imageKey
  const effectiveImageUseCustomUrl = useSameApiKey ? textUseCustomUrl : imageUseCustomUrl
  const effectiveImageCustomUrl = useSameApiKey ? textCustomUrl : imageCustomUrl

  const connectionVersion = useRef(0)
  useLayoutEffect(() => {
    connectionVersion.current++
    setFetching(false)
    setFetchMsg(null)
  }, [textKey, textUseCustomUrl, textCustomUrl, textApiType, useSameApiKey,
    effectiveImageKey, effectiveImageUseCustomUrl, effectiveImageCustomUrl, imageApiType])

  const handleTextProtocol = (next: TextApiType) => {
    setTextApiType(next)
    // Keep a shared official key on its provider when moving between Google and OpenAI.
    if (useSameApiKey && !textUseCustomUrl) {
      if (next === 'gemini') setImageApiType('gemini')
      else if (imageApiType === 'gemini') setImageApiType('images')
    }
  }

  const handleFetchModels = async () => {
    setValidationErr(null)
    if (!textKey.trim() && !effectiveImageKey.trim()) {
      setValidationErr(t(locale, 'wizardNeedKeys'))
      return
    }
    const version = connectionVersion.current
    setFetching(true)
    setFetchMsg(null)
    try {
      let fetchedText: string[] = []
      let fetchedImage: string[] = []

      const sharedCatalog = useSameApiKey && textDefaultUrl === imageDefaultUrl
      if (textKey.trim()) {
        const resText = await window.aritsia.openai.fetchModels({
          apiKey: textKey.trim(),
          useCustomBaseUrl: textUseCustomUrl,
          customBaseUrl: textCustomUrl
        }, textDefaultUrl)
        if (version !== connectionVersion.current) return
        fetchedText = resText.textModels
        if (sharedCatalog) fetchedImage = resText.imageModels
      }

      const needSeparateImageFetch = effectiveImageKey.trim() && !sharedCatalog
      if (needSeparateImageFetch) {
        try {
          const resImg = await window.aritsia.openai.fetchModels(
            {
              apiKey: effectiveImageKey.trim(),
              useCustomBaseUrl: effectiveImageUseCustomUrl,
              customBaseUrl: effectiveImageCustomUrl
            },
            imageDefaultUrl
          )
          fetchedImage = resImg.imageModels.length > 0 ? resImg.imageModels : resImg.all
        } catch {
          // Some regional image providers (e.g. DashScope) do not expose /models; allow manual entry
        }
      }

      if (version !== connectionVersion.current) return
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
      if (version !== connectionVersion.current) return
      setFetchMsg({
        kind: 'err',
        text: t(locale, 'fetchModelsError', {
          error: err instanceof Error ? err.message : String(err)
        })
      })
    } finally {
      if (version === connectionVersion.current) setFetching(false)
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

  const modelHint = locale === 'zh_CN' ? '输入模型 ID' : 'Enter a model ID'

  return (
    <div className="ag-settings flex-1 w-full overflow-y-auto bg-ag-bg flex flex-col">
      <div className="w-full max-w-[760px] m-auto px-5 sm:px-8 py-7 sm:py-10">
        <div className="mb-4">
          <h2 className="text-[24px] sm:text-[28px] font-medium text-ag-text tracking-tight">
            {t(locale, 'wizardTitle')}
          </h2>
        </div>

        <div className="divide-y divide-ag-border">
          <div className="py-5 space-y-3">
            <div className="text-[16px] font-medium text-ag-text">
              {t(locale, 'textApiSection')}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] text-ag-secondary mb-1.5">
                  {t(locale, 'apiKeyLabel')}
                </label>
                <input
                  type="password"
                  value={textKey}
                  onChange={(e) => setTextKey(e.target.value)}
                  aria-label={t(locale, 'apiKeyLabel')}
                  className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                />
              </div>

              <div className="min-w-0">
                <span className="block text-[12.5px] text-ag-secondary mb-1.5">
                  {t(locale, 'apiTypeLabel')}
                </span>
                <MenuSelect
                  label={`${t(locale, 'textApiSection')} · ${t(locale, 'apiTypeLabel')}`}
                  value={textApiType}
                  onChange={(value) => handleTextProtocol(value as TextApiType)}
                  options={protocolOptions(locale, 'text')}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2 text-[12px] text-ag-secondary shrink-0">
                <Globe className="w-3.5 h-3.5 opacity-70" />
                <span>{t(locale, 'customBaseUrlToggle')}</span>
                <ToggleSwitch
                  ariaLabel={t(locale, 'customBaseUrlToggle')}
                  checked={textUseCustomUrl}
                  onChange={setTextUseCustomUrl}
                />
              </div>
              {textUseCustomUrl && (
                <input
                  type="text"
                  value={textCustomUrl}
                  onChange={(e) => setTextCustomUrl(e.target.value)}
                  aria-label={t(locale, 'customBaseUrlToggle')}
                  className="flex-1 min-w-[160px] px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                />
              )}
            </div>
          </div>

          <div className="py-5 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="text-[16px] font-medium text-ag-text">
                {t(locale, 'imageApiSection')}
              </span>
              {canShareKey ? (
                <label className="flex items-center gap-2.5 cursor-pointer select-none">
                  <span className="text-[12px] text-ag-secondary">{t(locale, 'useTextApiKey')}</span>
                  <ToggleSwitch
                    ariaLabel={t(locale, 'useTextApiKey')}
                    checked={useSameApiKey}
                    onChange={setShareCredentials}
                  />
                </label>
              ) : (
                <span className="text-[12px] text-ag-secondary">
                  {locale === 'zh_CN' ? '不同供应商请分别填写 API 密钥' : 'Use a separate API key for each provider'}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {!useSameApiKey && (
                <div>
                  <label className="block text-[12.5px] text-ag-secondary mb-1.5">
                    {t(locale, 'apiKeyLabel')}
                  </label>
                  <input
                    type="password"
                    value={imageKey}
                    onChange={(e) => setImageKey(e.target.value)}
                    aria-label={t(locale, 'apiKeyLabel')}
                    className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                  />
                </div>
              )}

              <div className={`min-w-0 ${useSameApiKey ? 'md:col-span-2' : ''}`}>
                <span className="block text-[12.5px] text-ag-secondary mb-1.5">
                  {t(locale, 'apiTypeLabel')}
                </span>
                <MenuSelect
                  label={`${t(locale, 'imageApiSection')} · ${t(locale, 'apiTypeLabel')}`}
                  value={imageApiType}
                  onChange={(value) => setImageApiType(value as ImageApiType)}
                  options={protocolOptions(locale, 'image')}
                />
              </div>
            </div>

            {useSameApiKey ? (
              <div className="flex items-center gap-2 text-[11.5px] text-ag-muted">
                <Globe className="w-3.5 h-3.5 opacity-60 shrink-0" />
                <span>{t(locale, 'useTextApiKeySyncedHint')}</span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2 text-[12px] text-ag-secondary shrink-0">
                  <Globe className="w-3.5 h-3.5 opacity-70" />
                  <span>{t(locale, 'customBaseUrlToggle')}</span>
                  <ToggleSwitch
                    ariaLabel={t(locale, 'customBaseUrlToggle')}
                    checked={imageUseCustomUrl}
                    onChange={setImageUseCustomUrl}
                  />
                </div>
                {imageUseCustomUrl && (
                  <input
                    type="text"
                    value={imageCustomUrl}
                    onChange={(e) => setImageCustomUrl(e.target.value)}
                    aria-label={t(locale, 'customBaseUrlToggle')}
                    className="flex-1 min-w-[160px] px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                  />
                )}
              </div>
            )}
          </div>

          <div className="py-5 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="text-[12.5px] font-medium text-ag-text">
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
              <div className="min-w-0">
                <span className="block text-[12.5px] text-ag-secondary mb-1.5">
                  {t(locale, 'defaultTextModel')}
                </span>
                {textModels.length > 0 ? (
                  <MenuSelect
                    searchable={false}
                    label={t(locale, 'defaultTextModel')}
                    value={defaultTextModel}
                    onChange={setDefaultTextModel}
                    options={modelOptions(textModels, defaultTextModel, false)}
                  />
                ) : (
                  <input
                    type="text"
                    aria-label={t(locale, 'defaultTextModel')}
                    value={defaultTextModel}
                    onChange={(e) => setDefaultTextModel(e.target.value)}
                    placeholder={modelHint}
                    className="w-full px-3 py-1.5 rounded-md bg-ag-surface border border-ag-border text-[13px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent"
                  />
                )}
              </div>

              <div className="min-w-0">
                <span className="block text-[12.5px] text-ag-secondary mb-1.5">
                  {t(locale, 'defaultImageModel')}
                </span>
                {imageModels.length > 0 ? (
                  <MenuSelect
                    searchable={false}
                    label={t(locale, 'defaultImageModel')}
                    value={defaultImageModel}
                    onChange={setDefaultImageModel}
                    options={modelOptions(imageModels, defaultImageModel, true)}
                  />
                ) : (
                  <input
                    type="text"
                    aria-label={t(locale, 'defaultImageModel')}
                    value={defaultImageModel}
                    onChange={(e) => setDefaultImageModel(e.target.value)}
                    placeholder={modelHint}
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

        <div className="mt-1 flex flex-wrap gap-2 items-center justify-between pt-4 border-t border-ag-border">
          <button
            onClick={onBack}
            className="ag-toolbar-action"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t(locale, 'wizardBack')}</span>
          </button>

          <button
            onClick={handleSubmit}
            className="ag-primary-button min-h-11 px-6 py-2 rounded-full font-medium text-sm"
          >
            {t(locale, 'wizardComplete')}
          </button>
        </div>
      </div>
    </div>
  )
}
