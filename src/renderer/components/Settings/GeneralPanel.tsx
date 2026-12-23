import type { Locale } from '@shared/types'
import { t } from '@shared/i18n'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { RangeSlider } from '../ui/RangeSlider'
import { NumberInput } from '../ui/NumberInput'
import { MenuSelect } from '../ui/MenuSelect'
import { GeneralAgentSettings } from './GeneralAgentSettings'
import type { GeneralDraft } from './useGeneralDraft'
import type { ProviderDraft } from './useProviderDraft'
import { DefaultModels, FailoverSettings } from './ModelRouting'

interface GeneralPanelProps {
  draft: GeneralDraft
  defaults: ProviderDraft['defaults']
  enableOfficeTools: boolean
}

export function GeneralPanel({ draft, defaults, enableOfficeTools }: GeneralPanelProps) {
  const { locale, setLocaleDraft, edit, fields } = draft
  const {
    stabEnabled, stabStrength, applyStylesDefault, minimizeToTray, enableSystemNotifications,
    autoMergePsdInAutoMode, autoCompactionEnabled, compactionThresholdPercent
  } = fields
  const isAndroid = window.aritsia.platform === 'android'
  return (
    <>
      <section className="flex flex-wrap items-center gap-3 justify-between">
        <h2 className="text-[14px] font-medium text-ag-text">{t(locale, 'languageLabel')}</h2>
        <div className="w-[170px] max-w-full">
          <MenuSelect
            label={t(locale, 'languageLabel')}
            value={locale}
            onChange={(value) => setLocaleDraft(value as Locale)}
            options={[
              { value: 'zh_CN', label: '简体中文' },
              { value: 'en_US', label: 'English' }
            ]}
          />
        </div>
      </section>

      <section className="space-y-4">
        <h2>{locale === 'zh_CN' ? '绘制与图层' : 'Drawing and layers'}</h2>
        <div className="flex items-center justify-between gap-3 text-sm text-ag-text">
          <span>{t(locale, 'selStabilizer')}</span>
          <ToggleSwitch ariaLabel={t(locale, 'selStabilizer')} checked={stabEnabled} onChange={(value) => edit({ stabEnabled: value })} />
        </div>
        <div>
          <div className="flex justify-between text-[12px] text-ag-secondary mb-1.5">
            <span>{t(locale, 'selStabilizerStrength')}</span>
            <span>{stabStrength}%</span>
          </div>
          <RangeSlider
            ariaLabel={t(locale, 'selStabilizerStrength')}
            min={5}
            max={95}
            value={stabStrength}
            onChange={(value) => edit({ stabStrength: value })}
          />
        </div>

        <div className="flex items-center justify-between gap-3 text-sm text-ag-text">
          <span>{t(locale, 'psdApplyStyles')}</span>
          <ToggleSwitch ariaLabel={t(locale, 'psdApplyStyles')} checked={applyStylesDefault} onChange={(value) => edit({ applyStylesDefault: value })} />
        </div>
      </section>

      <section className="space-y-4">
        <h2>{locale === 'zh_CN' ? '应用行为' : 'App behavior'}</h2>
        <div className="flex items-center justify-between gap-3 text-sm text-ag-text">
          <span>{t(locale, 'expandMessageDetails')}</span>
          <ToggleSwitch
            ariaLabel={t(locale, 'expandMessageDetails')} checked={fields.expandMessageDetails}
            onChange={(value) => edit({ expandMessageDetails: value })}
          />
        </div>
        {!isAndroid && (
          <div className="flex items-center justify-between gap-3 text-sm text-ag-text">
            <span>{t(locale, 'minimizeToTrayLabel')}</span>
            <ToggleSwitch ariaLabel={t(locale, 'minimizeToTrayLabel')} checked={minimizeToTray} onChange={(value) => edit({ minimizeToTray: value })} />
          </div>
        )}
        <div className="flex items-center justify-between gap-3 text-sm text-ag-text">
          <span>{t(locale, 'enableNotificationsLabel')}</span>
          <ToggleSwitch
            ariaLabel={t(locale, 'enableNotificationsLabel')} checked={enableSystemNotifications}
            onChange={(value) => edit({ enableSystemNotifications: value })}
          />
        </div>
      </section>

      <DefaultModels locale={locale} defaults={defaults} />

      <section className="space-y-5">
        <h2>{locale === 'zh_CN' ? '会话自动化' : 'Chat automation'}</h2>
        {!isAndroid && (
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-medium text-ag-text">
                {t(locale, 'autoMergePsdToggle')}
              </div>
              <p className="text-[12px] text-ag-muted">{t(locale, 'autoMergePsdDesc')}</p>
            </div>
            <ToggleSwitch
              ariaLabel={t(locale, 'autoMergePsdToggle')} checked={autoMergePsdInAutoMode}
              onChange={(value) => edit({ autoMergePsdInAutoMode: value })}
            />
          </div>
        )}

        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium text-ag-text">
              {t(locale, 'autoCompactionToggle')}
            </span>
            <ToggleSwitch
              ariaLabel={t(locale, 'autoCompactionToggle')} checked={autoCompactionEnabled}
              onChange={(value) => edit({ autoCompactionEnabled: value })}
            />
          </div>
          {autoCompactionEnabled && (
            <div className="flex items-center justify-between gap-4 pt-1">
              <label className="text-sm text-ag-secondary">
                {t(locale, 'compactionThresholdLabel')}
              </label>
              <NumberInput
                ariaLabel={t(locale, 'compactionThresholdLabel')}
                value={compactionThresholdPercent}
                min={30}
                max={99}
                step={5}
                size="sm"
                onChange={(val) => edit({ compactionThresholdPercent: val ?? 90 })}
                className="w-[104px]"
              />
            </div>
          )}
        </div>
      </section>

      <FailoverSettings locale={locale} defaults={defaults} routing={draft.routing} />
      <GeneralAgentSettings locale={locale} enableOfficeTools={enableOfficeTools} />
    </>
  )
}
