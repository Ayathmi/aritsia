import { Plus, Trash2, ChevronDown, ChevronUp } from 'lucide-react'
import type { Locale, ProviderConfig } from '@shared/types'
import { t } from '@shared/i18n'
import { ModelIdInput, VendorIcon } from '../ui/VendorIcon'
import { providerRelay } from '@shared/model-vendors'
import { MenuCombo, MenuSelect } from '../ui/MenuSelect'
import type { GeneralDraft } from './useGeneralDraft'
import type { ProviderDraft } from './useProviderDraft'
import { enabledModelIds, type ModelKind } from './provider-data'
import { providerOptions } from './provider-options'

function modelOptions(ids: string[], kind: ModelKind, provider?: ProviderConfig | null) {
  const relay = providerRelay(provider)
  return ids.map((id) => ({
    value: id,
    label: id,
    icon: <VendorIcon modelId={id} relay={relay} isImage={kind === 'image'} />
  }))
}

function DefaultModelFields({
  kind, locale, providers, provider, model, onProviderChange, onModelChange
}: {
  kind: ModelKind
  locale: Locale
  providers: ProviderConfig[]
  provider: ProviderConfig | null
  model: string
  onProviderChange: (id: string) => void
  onModelChange: (id: string) => void
}) {
  const title = t(locale, kind === 'text' ? 'textDefaultSection' : 'imageDefaultSection')
  const modelLabel = t(locale, kind === 'text' ? 'defaultTextModel' : 'defaultImageModel')
  const providerLabel = t(locale, 'defaultProviderLabel')
  const ids = enabledModelIds(provider, kind)
  if (ids.length && model && !ids.includes(model)) ids.unshift(model)

  return (
    <section className="space-y-3">
      <h2 className="text-[14px] font-medium text-ag-text">{title}</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="text-[12px] text-ag-secondary">{providerLabel}</div>
          <MenuSelect
            label={`${title} · ${providerLabel}`}
            value={provider?.id || ''}
            options={providerOptions(providers, locale)}
            disabled={!providers.length}
            placeholder="—"
            onChange={(id) => {
              onProviderChange(id)
              const [first] = enabledModelIds(providers.find((p) => p.id === id), kind)
              if (first) onModelChange(first)
            }}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <div className="text-[12px] text-ag-secondary">{modelLabel}</div>
          {ids.length ? (
            <MenuSelect
              label={modelLabel}
              value={model}
              searchable={false}
              options={modelOptions(ids, kind, provider)}
              onChange={onModelChange}
            />
          ) : (
            <ModelIdInput
              relay={providerRelay(provider)}
              isImage={kind === 'image'}
              type="text"
              aria-label={modelLabel}
              value={model}
              onChange={(e) => onModelChange(e.target.value)}
              placeholder={locale === 'zh_CN' ? '输入模型 ID' : 'Enter a model ID'}
            />
          )}
        </div>
      </div>
    </section>
  )
}

interface ModelSettingsProps {
  locale: Locale
  defaults: ProviderDraft['defaults']
}

export function DefaultModels({ locale, defaults }: ModelSettingsProps) {
  const {
    textEligibleProviders, imageEligibleProviders, defaultTextProvider, defaultImageProvider,
    defaultTextModel, defaultImageModel, setDefaultTextProviderId, setDefaultImageProviderId,
    setDefaultTextModel, setDefaultImageModel
  } = defaults
  return (
    <>
      <DefaultModelFields
        kind="text"
        locale={locale}
        providers={textEligibleProviders}
        provider={defaultTextProvider}
        model={defaultTextModel}
        onProviderChange={setDefaultTextProviderId}
        onModelChange={setDefaultTextModel}
      />
      <DefaultModelFields
        kind="image"
        locale={locale}
        providers={imageEligibleProviders}
        provider={defaultImageProvider}
        model={defaultImageModel}
        onProviderChange={setDefaultImageProviderId}
        onModelChange={setDefaultImageModel}
      />
    </>
  )
}

export function FailoverSettings({
  locale, defaults, routing
}: ModelSettingsProps & { routing: GeneralDraft['routing'] }) {
  const { providers, textEligibleProviders, imageEligibleProviders, defaultTextProvider, defaultImageProvider } = defaults
  const { taskRouting, setTaskRouting } = routing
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

  return (
    <section className="space-y-5">
      <h2 className="text-[14px] font-medium text-ag-text">
        {locale === 'zh_CN' ? '故障转移设置' : 'Failover Settings'}
      </h2>

      {(['text', 'image'] as const).map((kind) => {
        const list =
          kind === 'text'
            ? taskRouting.failoverTextList || []
            : taskRouting.failoverImageList || []
        const eligibleProvs =
          kind === 'text' ? textEligibleProviders : imageEligibleProviders
        const backupLabel = kind === 'text'
          ? locale === 'zh_CN' ? '备用文本模型' : 'Backup Text Models'
          : locale === 'zh_CN' ? '备用图像模型' : 'Backup Image Models'
        const providerChoices = providerOptions(eligibleProvs, locale)
        return (
          <div key={kind} className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-ag-text">{backupLabel}</h3>
              <button
                type="button"
                onClick={() => addFailoverEntry(kind)}
                aria-label={`${locale === 'zh_CN' ? '添加' : 'Add '}${backupLabel}`}
                className="md-button"
              >
                <Plus className="size-[18px]" />
                <span>{locale === 'zh_CN' ? '添加' : 'Add'}</span>
              </button>
            </div>

            {list.length > 0 && (
              <div className="divide-y divide-ag-border">
                {list.map((entry, idx) => {
                  const rowProv = providers.find((p) => p.id === entry.providerId)
                  const rowLabel = `${backupLabel} ${idx + 1}`
                  return (
                    <div
                      key={`${kind}_${idx}`}
                      className="grid grid-cols-[1rem_minmax(0,1fr)_auto] sm:grid-cols-[1rem_minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2 py-2"
                    >
                      <span className="text-[12px] text-ag-muted tabular-nums text-center">
                        {idx + 1}
                      </span>
                      <MenuSelect
                        label={`${rowLabel} · ${locale === 'zh_CN' ? '供应商' : 'Provider'}`}
                        value={entry.providerId ?? ''}
                        options={providerChoices}
                        disabled={!providerChoices.length}
                        placeholder="—"
                        onChange={(providerId) => updateFailoverEntry(kind, idx, { providerId })}
                      />
                      <div className="col-start-2 col-end-4 row-start-2 sm:col-start-3 sm:row-start-1 min-w-0">
                        <MenuCombo
                          label={rowLabel}
                          placeholder={locale === 'zh_CN' ? '选择或输入模型 ID' : 'Select or enter model ID'}
                          value={entry.model ?? ''}
                          searchable={false}
                          options={modelOptions(enabledModelIds(rowProv, kind), kind, rowProv)}
                          onChange={(model) => updateFailoverEntry(kind, idx, { model })}
                        />
                      </div>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveFailoverEntry(kind, idx, -1)}
                          className="md-icon-button md-compact"
                          title={locale === 'zh_CN' ? '上移顺位' : 'Move up'}
                        >
                          <ChevronUp className="size-[18px]" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === list.length - 1}
                          onClick={() => moveFailoverEntry(kind, idx, 1)}
                          className="md-icon-button md-compact"
                          title={locale === 'zh_CN' ? '下移顺位' : 'Move down'}
                        >
                          <ChevronDown className="size-[18px]" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeFailoverEntry(kind, idx)}
                          className="md-icon-button md-compact md-danger"
                          title={t(locale, 'delete')}
                        >
                          <Trash2 className="size-[18px]" />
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
  )
}
