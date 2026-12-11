import React, { useEffect, useRef, useState } from 'react'
import { Shield, PenLine, Sparkles, Zap, Unlock, ChevronDown, Check, AlertTriangle } from 'lucide-react'
import type { ControlMode } from '@shared/types'
import { CONTROL_MODE_ORDER } from '@shared/agent-tools'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface ControlModeSelectorProps {
  value: ControlMode
  onChange: (mode: ControlMode) => void
}

function renderModeIcon(mode: ControlMode, className = 'w-3.5 h-3.5') {
  switch (mode) {
    case 'read_only':
      return <Shield className={`${className} text-ag-secondary shrink-0`} />
    case 'fill_prompt':
      return <PenLine className={`${className} text-ag-text shrink-0`} />
    case 'auto_generate':
      return <Sparkles className={`${className} text-ag-accent shrink-0`} />
    case 'accelerate':
      return <Zap className={`${className} text-amber-300 shrink-0`} />
    case 'unrestricted':
      return <Unlock className={`${className} text-rose-300 shrink-0`} />
  }
}

const HIGH_RISK_MODES = new Set<ControlMode>(['auto_generate', 'accelerate', 'unrestricted'])

export const ControlModeSelector: React.FC<ControlModeSelectorProps> = ({ value, onChange }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const [open, setOpen] = useState(false)
  const [pendingConfirmMode, setPendingConfirmMode] = useState<ControlMode | null>(null)
  const confirmedSessionModesRef = useRef<Set<ControlMode>>(new Set())
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onOutside)
    return () => window.removeEventListener('mousedown', onOutside)
  }, [open])

  const activeNameKey = `mode_${value}_name` as TranslationKey
  const isZh = locale === 'zh_CN'

  const handleSelectMode = (mode: ControlMode) => {
    setOpen(false)
    if (mode === value) return
    // S03: Explicit confirmation gate before escalating to high-risk modes (always confirm for 'unrestricted')
    if (
      HIGH_RISK_MODES.has(mode) &&
      (mode === 'unrestricted' || !confirmedSessionModesRef.current.has(mode))
    ) {
      setPendingConfirmMode(mode)
      return
    }
    onChange(mode)
  }

  return (
    <div ref={containerRef} className="relative shrink-0">
      {/* Compact borderless trigger pill (displays ONLY mode name) */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`h-7 px-2.5 rounded-lg text-[12px] flex items-center gap-1.5 transition whitespace-nowrap ${
          value === 'unrestricted'
            ? 'bg-rose-500/12 hover:bg-rose-500/18 text-rose-300'
            : value === 'accelerate'
              ? 'bg-amber-400/12 hover:bg-amber-400/18 text-amber-200'
              : value === 'auto_generate'
                ? 'bg-ag-accent/12 hover:bg-ag-accent/18 text-ag-accent'
                : 'bg-transparent hover:bg-white/[0.07] text-ag-secondary hover:text-white'
        }`}
      >
        {renderModeIcon(value, 'w-3.5 h-3.5')}
        <span>{t(locale, activeNameKey)}</span>
        <ChevronDown className="w-3 h-3 opacity-65 shrink-0" />
      </button>

      {/* Clean single-layer popover: ascending tiers from top (只读) to bottom (解除限制) */}
      {open && (
        <div className="absolute bottom-full right-0 mb-2 w-[min(276px,86vw)] bg-[#16161b] border border-white/[0.11] rounded-xl shadow-panel p-1.5 z-50 animate-ag-fade-up">
          <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-ag-muted tracking-wide">
            {t(locale, 'controlModeMenuTitle')}
          </div>
          <div className="space-y-0.5">
            {CONTROL_MODE_ORDER.map((mode) => {
              const active = mode === value
              const nameKey = `mode_${mode}_name` as TranslationKey
              const descKey = `mode_${mode}_desc` as TranslationKey
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => handleSelectMode(mode)}
                  className={`w-full text-left px-2.5 py-2 rounded-lg flex items-start justify-between gap-2 transition ${
                    active
                      ? 'bg-white/[0.1] text-white'
                      : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <div className="mt-0.5">{renderModeIcon(mode, 'w-3.5 h-3.5')}</div>
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium leading-tight text-white">
                        {t(locale, nameKey)}
                      </div>
                      <div className="text-[11px] text-ag-muted mt-0.5 leading-snug">
                        {t(locale, descKey)}
                      </div>
                    </div>
                  </div>
                  {active && <Check className="w-3.5 h-3.5 text-white shrink-0 mt-0.5" />}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* S03: Explicit High-Risk Mode Confirmation Modal */}
      {pendingConfirmMode && (
        <div className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-ag-elevated border border-ag-borderStrong shadow-panel p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-xl shrink-0 ${
                  pendingConfirmMode === 'unrestricted'
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'bg-amber-400/15 text-amber-300'
                }`}
              >
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h3 className="text-sm font-semibold text-white">
                  {isZh
                    ? `确认切换至「${t(locale, `mode_${pendingConfirmMode}_name` as TranslationKey)}」？`
                    : `Switch to "${t(locale, `mode_${pendingConfirmMode}_name` as TranslationKey)}"?`}
                </h3>
                <p className="text-xs text-ag-secondary leading-relaxed">
                  {pendingConfirmMode === 'unrestricted'
                    ? isZh
                      ? '「解除限制」允许 AI 工具按系统默认用户权限读取工作区之外的本地文件与目录，并自动调用生图、Adobe 与外部 MCP 工具。应用重启后将默认自动降回「只读」模式。'
                      : '"Unrestricted" allows AI tools to access local files and directories outside your active workspace using standard OS permissions, plus autonomous image generation, Adobe, and MCP tools. Resets to Read-Only on restart by default.'
                    : pendingConfirmMode === 'accelerate'
                      ? isZh
                        ? '「加速模式」允许模型自主设定迭代目标并调用生图模型、Adobe 与已启用 MCP 工具（每轮生图后暂停交你审阅）。'
                        : '"Accelerate" allows autonomous iteration goals, image generation, Adobe, and enabled MCP tools (pauses each round for review).'
                      : isZh
                        ? '「自动生成」允许模型直接调用生图模型、Adobe 与已启用 MCP 工具，无需每次手动点击发送。'
                        : '"Auto Generate" allows direct autonomous image generation, Adobe, and enabled MCP tool execution without manual send.'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingConfirmMode(null)}
                className="px-3.5 py-1.5 rounded-lg text-xs text-ag-secondary hover:text-white hover:bg-white/[0.07] transition"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = pendingConfirmMode
                  confirmedSessionModesRef.current.add(next)
                  setPendingConfirmMode(null)
                  onChange(next)
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                  pendingConfirmMode === 'unrestricted'
                    ? 'bg-rose-500 hover:bg-rose-600 text-white'
                    : 'bg-white text-[#09090b] hover:bg-white/90'
                }`}
              >
                {isZh ? '确认切换' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
