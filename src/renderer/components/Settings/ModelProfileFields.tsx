import { Plus, Trash2, Save } from 'lucide-react'
import type { Locale, ModelProfile } from '@shared/types'
import { CONTEXT_LENGTH_PRESETS, MAX_OUTPUT_PRESETS } from '@shared/models'
import { t } from '@shared/i18n'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { NumberInput } from '../ui/NumberInput'

interface ModelProfileFieldsProps {
  locale: Locale
  profile: ModelProfile
  onChange: (updater: (profile: ModelProfile) => ModelProfile) => void
  onSave: () => void
}

export function ModelProfileFields({ locale, profile, onChange, onSave }: ModelProfileFieldsProps) {
  return (
    <div className="mt-2 mb-1 px-1 sm:px-3 py-2 space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label className="block text-[12px] text-ag-secondary">
            {t(locale, 'contextLengthLabel')} (tokens)
          </label>
          <NumberInput
            ariaLabel={t(locale, 'contextLengthLabel')}
            value={profile.contextLength}
            allowEmpty
            placeholder={t(locale, 'contextLengthPlaceholder')}
            min={1024}
            step={4096}
            onChange={(val) =>
              onChange((p) => ({
                ...p,
                contextLength:
                  val !== undefined ? Math.max(1024, val) : undefined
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
                  onChange((p) => ({
                    ...p,
                    contextLength: preset.value
                  }))
                }
                className="md-chip"
                aria-pressed={profile.contextLength === preset.value}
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
            ariaLabel={t(locale, 'maxOutputLengthLabel')}
            value={profile.maxOutputTokens}
            min={256}
            step={1024}
            onChange={(val) =>
              onChange((p) => ({
                ...p,
                maxOutputTokens: Math.max(256, val ?? 16_384)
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
                  onChange((p) => ({
                    ...p,
                    maxOutputTokens: preset.value
                  }))
                }
                className="md-chip"
                aria-pressed={profile.maxOutputTokens === preset.value}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="pt-3 border-t border-ag-border space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <label>
            <span className="block text-xs text-ag-muted mb-1">
              {locale === 'zh_CN' ? '输入单价 ($/1M tok)' : 'Input ($/1M tok)'}
            </span>
            <input
              type="number"
              step="0.01"
              min="0"
              value={profile.pricing?.inputPerMillion ?? ''}
              onChange={(e) => {
                const v = e.target.value === '' ? undefined : Number(e.target.value)
                onChange((p) => ({
                  ...p,
                  pricing: { ...(p.pricing || {}), inputPerMillion: v }
                }))
              }}
              placeholder="0.00"
              className="md-field w-full"
            />
          </label>
          <label>
            <span className="block text-xs text-ag-muted mb-1">
              {locale === 'zh_CN' ? '输出单价 ($/1M tok)' : 'Output ($/1M tok)'}
            </span>
            <input
              type="number"
              step="0.01"
              min="0"
              value={profile.pricing?.outputPerMillion ?? ''}
              onChange={(e) => {
                const v = e.target.value === '' ? undefined : Number(e.target.value)
                onChange((p) => ({
                  ...p,
                  pricing: { ...(p.pricing || {}), outputPerMillion: v }
                }))
              }}
              placeholder="0.00"
              className="md-field w-full"
            />
          </label>
          <label>
            <span className="block text-xs text-ag-muted mb-1">
              {locale === 'zh_CN' ? 'RPM 限流（次/分）' : 'Rate Limit (RPM)'}
            </span>
            <input
              type="number"
              min="1"
              value={profile.rpmLimit ?? ''}
              onChange={(e) => {
                const v = e.target.value === '' ? undefined : Number(e.target.value)
                onChange((p) => ({
                  ...p,
                  rpmLimit: v
                }))
              }}
              placeholder="Unlimited"
              className="md-field w-full"
            />
          </label>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-ag-text">
            {t(locale, 'supportsReasoningLabel')}
          </span>
          <ToggleSwitch
            ariaLabel={t(locale, 'supportsReasoningLabel')}
            size="sm"
            checked={profile.supportsReasoning}
            onChange={(val) =>
              onChange((p) => ({
                ...p,
                supportsReasoning: val
              }))
            }
          />
        </div>

        {profile.supportsReasoning && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
                {t(locale, 'reasoningTiersLabel')}
              </span>
              <button
                type="button"
                onClick={() =>
                  onChange((p) => ({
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
                className="md-button"
              >
                <Plus className="size-[18px]" />
                <span>{t(locale, 'reasoningTierAdd')}</span>
              </button>
            </div>

            <div className="space-y-1.5">
              {profile.reasoningLevels.map((lvl, idx) => (
                <div
                  key={lvl.id}
                  className="grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)_auto] items-center gap-2"
                >
                  <input
                    type="text"
                    aria-label={locale === 'zh_CN' ? `档位 ${idx + 1} 名称` : `Tier ${idx + 1} name`}
                    value={lvl.label}
                    onChange={(e) =>
                      onChange((p) => {
                        const next = [...p.reasoningLevels]
                        next[idx] = {
                          ...next[idx],
                          label: e.target.value
                        }
                        return { ...p, reasoningLevels: next }
                      })
                    }
                    className="md-field min-w-0"
                  />
                  <input
                    type="text"
                    aria-label={locale === 'zh_CN' ? `档位 ${idx + 1} 的 API 值` : `Tier ${idx + 1} API value`}
                    value={lvl.apiValue}
                    onChange={(e) =>
                      onChange((p) => {
                        const next = [...p.reasoningLevels]
                        next[idx] = {
                          ...next[idx],
                          apiValue: e.target.value
                        }
                        return { ...p, reasoningLevels: next }
                      })
                    }
                    className="md-field min-w-0 font-mono"
                  />
                  <button
                    type="button"
                    disabled={profile.reasoningLevels.length <= 1}
                    onClick={() =>
                      onChange((p) => ({
                        ...p,
                        reasoningLevels: p.reasoningLevels.filter(
                          (_, i) => i !== idx
                        )
                      }))
                    }
                    aria-label={t(locale, 'delete')}
                    className="md-icon-button md-danger"
                  >
                    <Trash2 className="size-[18px]" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="pt-2 flex justify-end">
        <button
          type="button"
          onClick={onSave}
          className="md-button md-filled"
        >
          <Save className="size-[18px]" />
          <span>{t(locale, 'saveBtn')}</span>
        </button>
      </div>
    </div>
  )
}
