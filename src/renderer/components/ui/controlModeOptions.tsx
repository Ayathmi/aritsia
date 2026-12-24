import { ShieldCheck, Shield, PenLine, Sparkles, Zap, Unlock } from 'lucide-react'
import type { ControlMode, Locale } from '@shared/types'
import { CONTROL_MODE_ORDER } from '@shared/agent-tools'
import { t } from '@shared/i18n'

const icons = {
  read_only: [Shield, 'text-ag-secondary'],
  fill_prompt: [PenLine, 'text-ag-text'],
  auto_generate: [Sparkles, 'text-ag-accent'],
  assisted_review: [ShieldCheck, 'text-ag-accent'],
  accelerate: [Zap, 'text-ag-warn'],
  unrestricted: [Unlock, 'text-ag-danger']
} as const

export function modeIcon(mode: ControlMode) {
  const [Icon, color] = icons[mode]
  return <Icon size={15} aria-hidden className={color} />
}

export function controlModeOptions(locale: Locale) {
  return CONTROL_MODE_ORDER.map((value) => ({
    value,
    label: t(locale, `mode_${value}_name`),
    detail: t(locale, `mode_${value}_desc`),
    icon: modeIcon(value)
  }))
}
