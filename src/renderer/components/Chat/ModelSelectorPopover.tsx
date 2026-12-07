import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Check } from 'lucide-react'
import type { ComposerMode, ModelProfile } from '@shared/types'
import { resolveModelProfile } from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { VendorIcon } from '../ui/VendorIcon'

interface ModelSelectorPopoverProps {
  mode: ComposerMode
  models: string[]
  selectedModel: string
  selectedReasoningEffort: string
  modelProfiles: Record<string, ModelProfile>
  onSelect: (modelId: string, reasoningEffort?: string) => void
}

export const ModelSelectorPopover: React.FC<ModelSelectorPopoverProps> = ({
  mode,
  models,
  selectedModel,
  selectedReasoningEffort,
  modelProfiles,
  onSelect
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const [open, setOpen] = useState(false)
  const [hoveredModel, setHoveredModel] = useState<string | null>(null)
  const [hoveredRowTop, setHoveredRowTop] = useState<number>(0)
  const [canScrollUp, setCanScrollUp] = useState(false)
  const [canScrollDown, setCanScrollDown] = useState(false)

  const listRef = useRef<HTMLDivElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const submenuCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const updateScrollEdges = useCallback(() => {
    const el = listRef.current
    if (!el) return
    setCanScrollUp(el.scrollTop > 2)
    setCanScrollDown(el.scrollTop + el.clientHeight < el.scrollHeight - 2)
  }, [])

  useEffect(() => {
    if (!open) {
      setHoveredModel(null)
      return
    }
    const raf = requestAnimationFrame(updateScrollEdges)
    return () => cancelAnimationFrame(raf)
  }, [open, models, updateScrollEdges])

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

  const activeProfile =
    mode === 'text' ? resolveModelProfile(selectedModel, modelProfiles) : null

  const activeEffortLabel =
    activeProfile?.supportsReasoning && selectedReasoningEffort
      ? activeProfile.reasoningLevels.find((l) => l.apiValue === selectedReasoningEffort)?.label ||
        selectedReasoningEffort
      : null

  const hoveredProfile =
    mode === 'text' && hoveredModel ? resolveModelProfile(hoveredModel, modelProfiles) : null

  const handleRowEnter = (m: string, rowEl: HTMLElement) => {
    if (submenuCloseTimer.current) clearTimeout(submenuCloseTimer.current)
    setHoveredModel(m)
    if (containerRef.current) {
      const parentRect = containerRef.current.getBoundingClientRect()
      const rowRect = rowEl.getBoundingClientRect()
      // Relative top inside popover
      setHoveredRowTop(rowRect.top - parentRect.top)
    }
  }

  const scheduleClearHover = () => {
    if (submenuCloseTimer.current) clearTimeout(submenuCloseTimer.current)
    submenuCloseTimer.current = setTimeout(() => setHoveredModel(null), 160)
  }

  // Dynamic CSS mask: feather top ONLY when scrolled down, feather bottom ONLY when more below
  const maskStyle: React.CSSProperties =
    canScrollUp && canScrollDown
      ? {
          maskImage:
            'linear-gradient(to bottom, transparent 0px, black 22px, black calc(100% - 22px), transparent 100%)',
          WebkitMaskImage:
            'linear-gradient(to bottom, transparent 0px, black 22px, black calc(100% - 22px), transparent 100%)'
        }
      : canScrollUp
        ? {
            maskImage: 'linear-gradient(to bottom, transparent 0px, black 22px, black 100%)',
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0px, black 22px, black 100%)'
          }
        : canScrollDown
          ? {
              maskImage:
                'linear-gradient(to bottom, black 0px, black calc(100% - 22px), transparent 100%)',
              WebkitMaskImage:
                'linear-gradient(to bottom, black 0px, black calc(100% - 22px), transparent 100%)'
            }
          : {}

  return (
    <div ref={containerRef} className="relative shrink-0">
      {/* Trigger Pill matching Antigravity screenshot ("Icon ModelName Effort v") */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={t(locale, 'modelNextTurnHint')}
        className={`h-7 px-2 rounded-lg bg-transparent hover:bg-white/[0.07] text-[12px] text-ag-text flex items-center gap-1.5 transition ${
          mode === 'image' ? 'max-w-[156px]' : 'max-w-[230px]'
        }`}
      >
        <VendorIcon modelId={selectedModel} isImage={mode === 'image'} className="w-3.5 h-3.5" />
        <span className="truncate font-normal">{selectedModel || t(locale, 'modelMenuTitle')}</span>
        {activeEffortLabel && (
          <span className="text-ag-muted text-[11.5px] shrink-0">{activeEffortLabel}</span>
        )}
        <ChevronDown className="w-3 h-3 text-ag-muted shrink-0" />
      </button>

      {/* Clean single-layer Model Popover (Item #2) */}
      {open && (
        <div
          onMouseLeave={scheduleClearHover}
          className="absolute bottom-full left-0 mb-2 w-[274px] bg-[#16161b] border border-white/[0.11] rounded-xl shadow-panel p-1.5 z-50 animate-ag-fade-up"
        >
          <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-ag-muted tracking-wide">
            {t(locale, 'modelMenuTitle')}
          </div>

          <div
            ref={listRef}
            onScroll={updateScrollEdges}
            style={maskStyle}
            className="max-h-[260px] overflow-y-auto no-scrollbar space-y-0.5"
          >
            {models.length === 0 ? (
              <div className="px-2.5 py-3 text-[12px] text-ag-muted text-center">
                {t(locale, 'noModelsFound')}
              </div>
            ) : (
              models.map((m) => {
                const isSelected = m === selectedModel
                const profile = mode === 'text' ? resolveModelProfile(m, modelProfiles) : null
                const hasReasoning = Boolean(
                  mode === 'text' &&
                    profile?.supportsReasoning &&
                    profile.reasoningLevels.length > 0
                )

                return (
                  <button
                    key={m}
                    type="button"
                    onMouseEnter={(e) => handleRowEnter(m, e.currentTarget)}
                    onClick={() => {
                      onSelect(m, undefined)
                      setOpen(false)
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] text-left transition ${
                      isSelected
                        ? 'bg-white/[0.1] text-white'
                        : hoveredModel === m
                          ? 'bg-white/[0.06] text-white'
                          : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <VendorIcon modelId={m} isImage={mode === 'image'} className="w-3.5 h-3.5" />
                      <span className="truncate">{m}</span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isSelected && <Check className="w-3.5 h-3.5 text-white" />}
                      {hasReasoning && <ChevronRight className="w-3.5 h-3.5 text-ag-muted" />}
                    </div>
                  </button>
                )
              })
            )}
          </div>

          {/* Rightward Hover Flyout Popover for Text Model Reasoning Effort (Item #8: Unselected default option) */}
          {hoveredModel &&
            hoveredProfile &&
            hoveredProfile.supportsReasoning &&
            hoveredProfile.reasoningLevels.length > 0 && (
              <div
                onMouseEnter={() => {
                  if (submenuCloseTimer.current) clearTimeout(submenuCloseTimer.current)
                }}
                onMouseLeave={scheduleClearHover}
                style={{
                  bottom: Math.max(0, Math.min(200, -hoveredRowTop - 20))
                }}
                className="absolute left-full ml-1.5 w-[184px] bg-[#16161b] border border-white/[0.11] rounded-xl shadow-panel p-1.5 z-50"
              >
                <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-ag-muted">
                  {t(locale, 'reasoningMenuTitle')}
                </div>
                <div className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(hoveredModel, '')
                      setOpen(false)
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left transition ${
                      hoveredModel === selectedModel && !selectedReasoningEffort
                        ? 'bg-white/[0.11] text-white font-medium'
                        : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="truncate">{t(locale, 'reasoningEffortNone')}</span>
                    {hoveredModel === selectedModel && !selectedReasoningEffort && (
                      <Check className="w-3 h-3 text-white shrink-0" />
                    )}
                  </button>
                  {hoveredProfile.reasoningLevels.map((lvl) => {
                    const active =
                      hoveredModel === selectedModel &&
                      lvl.apiValue === selectedReasoningEffort
                    return (
                      <button
                        key={lvl.id}
                        type="button"
                        onClick={() => {
                          onSelect(hoveredModel, lvl.apiValue)
                          setOpen(false)
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left transition ${
                          active
                            ? 'bg-white/[0.11] text-white font-medium'
                            : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <span className="truncate">{lvl.label}</span>
                        {active && <Check className="w-3 h-3 text-white shrink-0" />}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
        </div>
      )}
    </div>
  )
}
