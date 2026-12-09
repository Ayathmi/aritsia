import React from 'react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface FormalWelcomeProps {
  onEnter: () => void
}

export const FormalWelcome: React.FC<FormalWelcomeProps> = ({ onEnter }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')

  return (
    <div className="flex-1 flex flex-col items-center justify-center relative overflow-hidden bg-[#09090b] select-none">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle 420px at 50% 45%, rgba(255,255,255,0.045) 0%, transparent 72%)'
        }}
      />

      <div className="z-10 flex flex-col items-center animate-ag-fade-up -mt-8 px-4 text-center">
        <div className="mb-7 w-14 h-14 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center shadow-[0_0_36px_rgba(255,255,255,0.1)] text-ag-text">
          <svg width="30" height="30" viewBox="0 0 32 32" fill="none">
            <path
              d="M3 16C7.5 8 12.5 8 16 16C19.5 24 24.5 24 29 16"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
            <path
              d="M3 16C7.5 24 12.5 24 16 16C19.5 8 24.5 8 29 16"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              opacity="0.6"
            />
          </svg>
        </div>

        <h1 className="text-[26px] sm:text-[34px] font-medium tracking-tight text-white mb-12">
          {t(locale, 'formalWelcomeTitle')}
        </h1>

        {/* Abstract icon/glyph ONLY, no text prompt */}
        <button
          onClick={onEnter}
          aria-label="Enter Aritsia"
          className="group w-14 h-14 rounded-full bg-white/[0.06] hover:bg-white text-white hover:text-[#09090b] border border-white/20 hover:border-white flex items-center justify-center transition-all duration-250 shadow-[0_0_24px_rgba(255,255,255,0.1)] hover:shadow-[0_0_36px_rgba(255,255,255,0.34)] active:scale-95"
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
