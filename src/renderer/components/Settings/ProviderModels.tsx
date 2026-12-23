import { RefreshCw, Plus, Trash2, SlidersHorizontal, Activity } from 'lucide-react'
import type { Locale, ProviderConfig, ProviderModelEntry } from '@shared/types'
import { resolveModelProfile } from '@shared/models'
import { validateEndpointBaseUrl } from '@shared/security'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { ModelIdInput, VendorIcon } from '../ui/VendorIcon'
import { providerRelay } from '@shared/model-vendors'
import { MenuSelect } from '../ui/MenuSelect'
import type { ProviderDraft, SaveSettings } from './useProviderDraft'
import { ModelProfileFields } from './ModelProfileFields'

interface ProviderModelsProps {
  locale: Locale
  selectedProvider: ProviderConfig
  updateSelectedProvider: ProviderDraft['editor']['updateSelectedProvider']
  models: ProviderDraft['editor']['models']
  saveDraft: SaveSettings
}

export function ProviderModels({ locale, selectedProvider, updateSelectedProvider, models, saveDraft }: ProviderModelsProps) {
  const showToast = useAppStore((s) => s.showToast)
  const relay = providerRelay(selectedProvider)
  const {
    newModelId, setNewModelId, newModelKind, setNewModelKind, expandedModelId, setExpandedModelId,
    checkingHealth, fetching, fetchInfo, handleCheckProviderHealth, handleFetchProviderModels,
    handleManualAddModel, modelProfiles, updateModelProfileById
  } = models
  const modelKindLabel = locale === 'zh_CN' ? '模型类型' : 'Model Type'
  const modelKinds = [
    { value: 'text', label: t(locale, 'providerAddModelKindText') },
    { value: 'image', label: t(locale, 'providerAddModelKindImage') },
    { value: 'both', label: t(locale, 'providerAddModelKindBoth') }
  ]

  const handleSaveModelProfile = async (modelId: string) => {
    const resolved = resolveModelProfile(modelId, modelProfiles)
    const nextProfiles = { ...modelProfiles, [modelId]: resolved }
    if (await saveDraft(nextProfiles)) showToast(t(locale, 'savedToast'))
  }

  return (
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
            className="md-button"
          >
            <Activity className={`size-[18px] ${checkingHealth ? 'animate-pulse text-ag-accent' : ''}`} />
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
            className="md-button md-tonal"
          >
            <RefreshCw className={`size-[18px] ${fetching ? 'animate-spin' : ''}`} />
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
        <ModelIdInput
          relay={relay}
          isImage={newModelKind === 'image'}
          type="text"
          aria-label={t(locale, 'providerAddModelPlaceholder')}
          value={newModelId}
          onChange={(e) => setNewModelId(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleManualAddModel()
          }}
          placeholder={t(locale, 'providerAddModelPlaceholder')}
          className="col-span-2 sm:col-span-1 min-w-0"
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
          className="md-button md-tonal"
        >
          <Plus className="size-[18px]" />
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
                    className="ag-settings-disclosure col-span-2 sm:col-span-1"
                  >
                    <VendorIcon modelId={entry.id} relay={relay} isImage={entry.kind === 'image'} />
                    <span
                      className={`text-sm sm:truncate ${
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
                        className="md-icon-button"
                        title={t(locale, 'modelMgmtTitle')}
                      >
                        <SlidersHorizontal className="size-[18px]" />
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
                      className="md-icon-button md-danger"
                      title={t(locale, 'delete')}
                    >
                      <Trash2 className="size-[18px]" />
                    </button>
                  </div>
                </div>

                {isExpanded && profile && (
                  <ModelProfileFields
                    locale={locale}
                    profile={profile}
                    onChange={(updater) => updateModelProfileById(entry.id, updater)}
                    onSave={() => void handleSaveModelProfile(entry.id)}
                  />
                )}
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
