import { useState } from 'react'
import { Wand2, ChevronDown, FileText } from 'lucide-react'
import type { AppSettings, Locale } from '@shared/types'
import { ADOBE_READ_TOOLS, ADOBE_WRITE_TOOLS, OFFICE_READ_TOOLS, OFFICE_WRITE_TOOLS } from '@shared/agent-tools'
import { t } from '@shared/i18n'
import { ToggleSwitch } from '../ui/ToggleSwitch'

function BuiltInTools({
  title, description, icon: Icon, tools, enabled, onChange, locale
}: {
  title: string
  description: string
  icon: typeof FileText
  tools: readonly string[]
  enabled: boolean
  onChange: (value: boolean) => void
  locale: Locale
}) {
  return (
    <div className="ag-builtin-tools flex items-start justify-between gap-4 py-4">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-medium text-ag-text">
          <Icon className="size-4 shrink-0 text-ag-secondary" aria-hidden="true" />
          {title}
        </h2>
        <p className="mt-1 text-[13px] text-ag-secondary">{description}</p>
        <details className="ag-settings-tools mt-1 text-xs text-ag-secondary">
          <summary className="md-button md-compact cursor-pointer">
            {locale === 'zh_CN' ? `查看工具（${tools.length}）` : `View tools (${tools.length})`}
            <ChevronDown size={16} aria-hidden />
          </summary>
          <ul className="grid sm:grid-cols-2 gap-x-5 gap-y-1 py-1 font-mono [overflow-wrap:anywhere]">
            {tools.map((name) => <li key={name}>{name}</li>)}
          </ul>
        </details>
      </div>
      <ToggleSwitch checked={enabled} onChange={onChange} ariaLabel={title} />
    </div>
  )
}

export function useBuiltInTools(settings: AppSettings) {
  const [enableAdobeTools, setEnableAdobeTools] = useState(settings.enableAdobeTools)
  const [enableOfficeTools, setEnableOfficeTools] = useState(settings.enableOfficeTools === true)
  return {
    values: { enableOfficeTools, enableAdobeTools },
    setEnableOfficeTools, setEnableAdobeTools
  }
}

export function BuiltInToolSettings({
  locale, tools
}: { locale: Locale; tools: ReturnType<typeof useBuiltInTools> }) {
  const { values: { enableOfficeTools, enableAdobeTools }, setEnableOfficeTools, setEnableAdobeTools } = tools
  return (
    <section className="divide-y divide-ag-border">
      <BuiltInTools
        title={t(locale, 'officeToolsSection')}
        description={t(locale, 'officeToolsDesc')}
        icon={FileText}
        tools={[...OFFICE_READ_TOOLS, ...OFFICE_WRITE_TOOLS]}
        enabled={enableOfficeTools}
        onChange={setEnableOfficeTools}
        locale={locale}
      />
      {(window.aritsia.platform === 'win32' || window.aritsia.platform === 'darwin') && (
        <BuiltInTools
          title={t(locale, 'adobeToolsSection')}
          description={t(locale, 'adobeToolsDesc')}
          icon={Wand2}
          tools={[...ADOBE_READ_TOOLS, ...ADOBE_WRITE_TOOLS]}
          enabled={enableAdobeTools}
          onChange={setEnableAdobeTools}
          locale={locale}
        />
      )}
    </section>
  )
}
