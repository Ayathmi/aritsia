import { Globe, Plus, Trash2, Save, AlertTriangle } from 'lucide-react'
import type { ImageApiType, Locale, TextApiType } from '@shared/types'
import { validateEndpointBaseUrl } from '@shared/security'
import { protocolOptions } from './protocolOptions'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { MenuCombo, MenuSelect } from '../ui/MenuSelect'
import { PROVIDER_PRESETS } from './provider-data'
import { providerOptions } from './provider-options'
import type { ProviderDraft, SaveSettings } from './useProviderDraft'
import { ProviderModels } from './ProviderModels'
import { ProviderChecks } from './ProviderChecks'

interface ProviderPanelProps {
  locale: Locale
  editor: ProviderDraft['editor']
  saveDraft: SaveSettings
  saving: boolean
}

export function ProviderPanel({ locale, editor, saveDraft, saving }: ProviderPanelProps) {
  const showToast = useAppStore((s) => s.showToast)
  const {
    providers, selectedProvider, selectedProviderId, selectProvider, handleAddProvider, handleDeleteProvider,
    providerNameMenuOpen, setProviderNameMenuOpen, handleApplyProviderPreset, setApiKey, updateSelectedProvider
  } = editor
  return (
    <>
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-[14px] font-medium text-ag-text">
            {locale === 'zh_CN' ? '供应商' : 'Providers'}
            <span className="ml-2 text-[12px] tabular-nums text-ag-secondary">{providers.length}</span>
          </h2>
          <div className="flex flex-wrap gap-1">
            <button type="button" onClick={handleAddProvider} className="md-button">
              <Plus className="size-4" aria-hidden />
              <span>{t(locale, 'addProviderBtn')}</span>
            </button>
            <button
              type="button"
              onClick={async () => { if (await saveDraft()) showToast(t(locale, 'savedToast')) }}
              disabled={saving || !providers.length}
              className="md-button md-filled"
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
              onChange={selectProvider}
            />
          </div>
          {selectedProvider && providers.length > 1 && (
            <button
              type="button"
              onClick={() => handleDeleteProvider(selectedProvider.id)}
              className="md-icon-button md-danger"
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
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={t(locale, 'apiKeyPlaceholder')}
                  className="md-field w-full"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
              <div className="min-w-0 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-ag-text">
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
                  <span className="text-sm text-ag-text">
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
                {selectedProvider.enableImageModels !== false &&
                  ['images', 'responses', 'gemini', 'volcengine'].includes(selectedProvider.imageApiType) && (
                  <MenuSelect
                    label={locale === 'zh_CN' ? '图像返回方式' : 'Image response mode'}
                    width={320}
                    value={selectedProvider.imageDelivery || 'auto'}
                    onChange={(value) => updateSelectedProvider((p) => ({
                      ...p, imageDelivery: value === 'stream' || value === 'json' ? value : 'auto'
                    }))}
                    options={[
                      { value: 'auto', label: locale === 'zh_CN' ? '自动' : 'Automatic' },
                      { value: 'stream', label: locale === 'zh_CN' ? '流式（SSE）' : 'Streaming (SSE)' },
                      { value: 'json', label: locale === 'zh_CN' ? '非流式（JSON）' : 'Buffered (JSON)' }
                    ]}
                  />
                )}
              </div>
            </div>

            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm text-ag-secondary">
                  <Globe className="size-[18px]" />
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
                    className="md-field w-full"
                  />
                  {selectedProvider.customBaseUrl.trim() && (() => {
                    const check = validateEndpointBaseUrl(selectedProvider.customBaseUrl.trim())
                    if (!check.ok) {
                      return (
                        <div className="text-xs text-ag-danger flex items-center gap-1.5">
                          <AlertTriangle className="size-[18px] shrink-0" />
                          <span>{check.error}</span>
                        </div>
                      )
                    }
                    if (check.isLocalLoopback) {
                      return (
                        <div className="text-xs text-ag-success">
                          {locale === 'zh_CN'
                            ? '本地回环地址（允许 HTTP 离线直连，数据不出本机）'
                            : 'Local loopback endpoint (offline HTTP permitted, zero cloud upload)'}
                        </div>
                      )
                    }
                    return (
                      <div className="text-xs text-ag-warn">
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

          <ProviderChecks
            key={selectedProvider.id}
            locale={locale}
            provider={selectedProvider}
            updateProvider={updateSelectedProvider}
          />
          <ProviderModels
            locale={locale}
            selectedProvider={selectedProvider}
            updateSelectedProvider={updateSelectedProvider}
            models={editor.models}
            saveDraft={saveDraft}
          />
        </>
      )}
    </>
  )
}
