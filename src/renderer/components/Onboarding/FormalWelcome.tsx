import iconUrl from '../../../../build/icon.png'
import React from 'react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface FormalWelcomeProps {
  onEnter: () => void
}

export const FormalWelcome: React.FC<FormalWelcomeProps> = ({ onEnter }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')

  return (
    <div className="flex-1 flex flex-col items-center justify-center relative overflow-hidden bg-ag-bg select-none">
      <div className="pointer-events-none absolute inset-0 dark:hidden bg-[radial-gradient(circle_at_center,rgb(var(--ag-accent-rgb)/0.1),transparent_65%)]" />
      <div className="z-10 flex flex-col items-center animate-ag-fade-up -mt-8 px-4 text-center">
        <img src={iconUrl} width="64" height="64" alt="" className="mb-6" draggable={false} />

        <h1 className="text-[26px] sm:text-[34px] font-medium tracking-tight text-ag-text mb-10">
          {t(locale, 'formalWelcomeTitle')}
        </h1>

        {/* Abstract icon/glyph ONLY, no text prompt */}
        <button
          onClick={onEnter}
          aria-label={locale === 'zh_CN' ? '进入 Aritsia' : 'Enter Aritsia'}
          className="md-icon-button md-filled group !size-14"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            className="transition-transform duration-200 group-hover:translate-x-0.5"
          >
            <path d="M4 12H18.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <path
              d="M12.5 6C14.2 8.8 16.4 10.7 19.5 12C16.4 13.3 14.2 15.2 12.5 18"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="4" cy="12" r="1.4" fill="currentColor" />
          </svg>
        </button>
      </div>
    </div>
  )
}
