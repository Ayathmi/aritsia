import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Check, ArrowUpAZ, ArrowDownZA } from 'lucide-react'
import type { ComposerMode, ModelProfile, ProviderConfig } from '@shared/types'
import { resolveModelProfile } from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { VendorIcon } from '../ui/VendorIcon'

interface ModelOptionEntry {
  key: string
  modelId: string
  providerId: string
  providerName: string
}

interface ModelSelectorPopoverProps {
  mode: ComposerMode
  providers: ProviderConfig[]
  currentProviderId: string
  selectedModel: string
  selectedReasoningEffort: string
  modelProfiles: Record<string, ModelProfile>
  onSelect: (modelId: string, reasoningEffort?: string, providerId?: string) => void
}

export const ModelSelectorPopover: React.FC<ModelSelectorPopoverProps> = ({
  mode,
  providers,
  currentProviderId,
  selectedModel,
  selectedReasoningEffort,
  modelProfiles,
  onSelect
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const isAndroid = window.aritsia.platform === 'android'
  const [open, setOpen] = useState(false)
  const [otherExpanded, setOtherExpanded] = useState(false)
  const [sortBy, setSortBy] = useState<'model' | 'provider'>('model')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [hoveredEntry, setHoveredEntry] = useState<ModelOptionEntry | null>(null)
  const [expandedTouchKey, setExpandedTouchKey] = useState<string | null>(null)
  const [hoveredRowTop, setHoveredRowTop] = useState<number>(0)
  const [canScrollUp, setCanScrollUp] = useState(false)
  const [canScrollDown, setCanScrollDown] = useState(false)

  const listRef = useRef<HTMLDivElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const submenuCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const eligibleProviders = useMemo(
    () =>
      providers.filter((p) =>
        mode === 'text' ? p.enableTextModels !== false : p.enableImageModels !== false
      ),
    [providers, mode]
  )

  const activeProvider = useMemo(
    () => eligibleProviders.find((p) => p.id === currentProviderId) || eligibleProviders[0] || null,
    [eligibleProviders, currentProviderId]
  )

  const { currentEntries, otherEntries } = useMemo(() => {
    const matchesMode = (kind: 'text' | 'image' | 'both') =>
      mode === 'text' ? kind === 'text' || kind === 'both' : kind === 'image' || kind === 'both'

    const cmp = (a: ModelOptionEntry, b: ModelOptionEntry) => {
      const dir = sortDir === 'asc' ? 1 : -1
      if (sortBy === 'provider') {
        const pCmp = a.providerName.localeCompare(b.providerName, undefined, { sensitivity: 'base' })
        if (pCmp !== 0) return pCmp * dir
        return a.modelId.localeCompare(b.modelId, undefined, { sensitivity: 'base' }) * dir
      }
      const mCmp = a.modelId.localeCompare(b.modelId, undefined, { sensitivity: 'base' })
      if (mCmp !== 0) return mCmp * dir
      return a.providerName.localeCompare(b.providerName, undefined, { sensitivity: 'base' }) * dir
    }

    const curr: ModelOptionEntry[] = []
    const other: ModelOptionEntry[] = []

    for (const p of eligibleProviders) {
      const isCurrent = activeProvider ? p.id === activeProvider.id : false
      const list = p.models
        .filter((m) => m.enabled && matchesMode(m.kind))
        .map((m) => ({
          key: `${p.id}::${m.id}`,
          modelId: m.id,
          providerId: p.id,
          providerName: p.name || p.id
        }))
      if (isCurrent) {
        curr.push(...list)
      } else {
        other.push(...list)
      }
    }

    // Include selectedModel only if it isn't explicitly disabled in activeProvider
    if (
      selectedModel &&
      activeProvider &&
      !curr.some((e) => e.modelId === selectedModel) &&
      !activeProvider.models.some((m) => m.id === selectedModel && !m.enabled)
    ) {
      curr.push({
        key: `${activeProvider.id}::${selectedModel}`,
        modelId: selectedModel,
        providerId: activeProvider.id,
        providerName: activeProvider.name || activeProvider.id
      })
    }

    curr.sort(cmp)
    other.sort(cmp)

    return { currentEntries: curr, otherEntries: other }
  }, [eligibleProviders, activeProvider, mode, selectedModel, sortBy, sortDir])

  const updateScrollEdges = useCallback(() => {
    const el = listRef.current
    if (!el) return
    setCanScrollUp(el.scrollTop > 2)
    setCanScrollDown(el.scrollTop + el.clientHeight < el.scrollHeight - 2)
  }, [])

  useEffect(() => {
    if (!open) {
      setHoveredEntry(null)
      return
    }
    const raf = requestAnimationFrame(updateScrollEdges)
    return () => cancelAnimationFrame(raf)
  }, [open, currentEntries, otherEntries, otherExpanded, updateScrollEdges])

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
    mode === 'text' && hoveredEntry ? resolveModelProfile(hoveredEntry.modelId, modelProfiles) : null

  const handleRowEnter = (entry: ModelOptionEntry, rowEl: HTMLElement) => {
    if (submenuCloseTimer.current) clearTimeout(submenuCloseTimer.current)
    setHoveredEntry(entry)
    if (containerRef.current) {
      const parentRect = containerRef.current.getBoundingClientRect()
      const rowRect = rowEl.getBoundingClientRect()
      setHoveredRowTop(rowRect.top - parentRect.top)
    }
  }

  const scheduleClearHover = () => {
    if (submenuCloseTimer.current) clearTimeout(submenuCloseTimer.current)
    submenuCloseTimer.current = setTimeout(() => setHoveredEntry(null), 160)
  }

  const maskStyle: React.CSSProperties =
    canScrollUp && canScrollDown
      ? {
          maskImage:
            'linear-gradient(to bottom, transparent 0px, black 20px, black calc(100% - 20px), transparent 100%)',
          WebkitMaskImage:
            'linear-gradient(to bottom, transparent 0px, black 20px, black calc(100% - 20px), transparent 100%)'
        }
      : canScrollUp
        ? {
            maskImage: 'linear-gradient(to bottom, transparent 0px, black 20px, black 100%)',
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0px, black 20px, black 100%)'
          }
        : canScrollDown
          ? {
              maskImage:
                'linear-gradient(to bottom, black 0px, black calc(100% - 20px), transparent 100%)',
              WebkitMaskImage:
                'linear-gradient(to bottom, black 0px, black calc(100% - 20px), transparent 100%)'
            }
          : {}

  const renderModelRow = (entry: ModelOptionEntry, showProviderBadge: boolean) => {
    const isSelected =
      entry.modelId === selectedModel &&
      (!currentProviderId || entry.providerId === currentProviderId)
    const profile = mode === 'text' ? resolveModelProfile(entry.modelId, modelProfiles) : null
    const hasReasoning = Boolean(
      mode === 'text' && profile?.supportsReasoning && profile.reasoningLevels.length > 0
    )

    const isTouchExpanded = isAndroid && expandedTouchKey === entry.key

    return (
      <div key={entry.key} className="space-y-0.5">
        <div
          onMouseEnter={(e) => !isAndroid && handleRowEnter(entry, e.currentTarget)}
          className={`w-full flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-lg text-[12.5px] text-left transition ${
            isSelected
              ? 'bg-white/[0.1] text-white'
              : hoveredEntry?.key === entry.key
                ? 'bg-white/[0.06] text-white'
                : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              onSelect(entry.modelId, undefined, entry.providerId)
              setOpen(false)
            }}
            className="flex items-center gap-2 min-w-0 flex-1 text-left"
          >
            <VendorIcon modelId={entry.modelId} isImage={mode === 'image'} className="w-3.5 h-3.5" />
            <div className="min-w-0 flex-1">
              <div className="truncate leading-snug">{entry.modelId}</div>
              {showProviderBadge && (
                <div className="text-[10px] text-ag-muted truncate leading-tight">
                  {entry.providerName}
                </div>
              )}
            </div>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            {isSelected && <Check className="w-3.5 h-3.5 text-white" />}
            {hasReasoning &&
              (isAndroid ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setExpandedTouchKey((prev) => (prev === entry.key ? null : entry.key))
                  }}
                  className="p-1 rounded-md hover:bg-white/[0.1] text-ag-muted hover:text-white"
                  aria-label="Reasoning Effort"
                >
                  {isTouchExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-ag-muted" />
              ))}
          </div>
        </div>

        {/* Inline touch-friendly reasoning effort picker on Android */}
        {isTouchExpanded && profile && profile.reasoningLevels.length > 0 && (
          <div className="ml-4 pl-2 border-l border-white/[0.08] py-1 flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => {
                onSelect(entry.modelId, '', entry.providerId)
                setOpen(false)
              }}
              className={`px-2 py-1 rounded-md text-[11px] transition ${
                isSelected && !selectedReasoningEffort
                  ? 'bg-white text-[#09090b] font-medium'
                  : 'bg-white/[0.06] text-ag-secondary'
              }`}
            >
              {t(locale, 'reasoningEffortNone')}
            </button>
            {profile.reasoningLevels.map((lvl) => {
              const active = isSelected && lvl.apiValue === selectedReasoningEffort
              return (
                <button
                  key={lvl.id}
                  type="button"
                  onClick={() => {
                    onSelect(entry.modelId, lvl.apiValue, entry.providerId)
                    setOpen(false)
                  }}
                  className={`px-2 py-1 rounded-md text-[11px] transition ${
                    active
                      ? 'bg-white text-[#09090b] font-medium'
                      : 'bg-white/[0.06] text-ag-secondary'
                  }`}
                >
                  {lvl.label}
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={t(locale, 'modelNextTurnHint')}
        className={`h-7 px-2 rounded-lg bg-transparent hover:bg-white/[0.07] text-[12px] text-ag-text flex items-center gap-1.5 transition ${
          mode === 'image' ? 'max-w-[164px]' : 'max-w-[240px]'
        }`}
      >
        <VendorIcon modelId={selectedModel} isImage={mode === 'image'} className="w-3.5 h-3.5" />
        <span className="truncate font-normal">
          {selectedModel || t(locale, 'modelMenuTitle')}
        </span>
        {activeEffortLabel && (
          <span className="text-ag-muted text-[11.5px] shrink-0">{activeEffortLabel}</span>
        )}
        <ChevronDown className="w-3 h-3 text-ag-muted shrink-0" />
      </button>

      {open && (
        <div
          onMouseLeave={scheduleClearHover}
          className="absolute bottom-full left-0 mb-2 w-[min(312px,88vw)] bg-[#16161b] border border-white/[0.11] rounded-xl shadow-panel p-1.5 z-50 animate-ag-fade-up"
        >
          {/* Header + Sort Controls (Item #15: sort by model/provider, asc/desc) */}
          <div className="px-2 pt-1 pb-1.5 flex items-center justify-between gap-2 border-b border-white/[0.06] mb-1">
            <span className="text-[11px] font-medium text-ag-muted truncate">
              {activeProvider?.name || t(locale, 'modelMenuTitle')}
            </span>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setSortBy((prev) => (prev === 'model' ? 'provider' : 'model'))}
                className="px-1.5 py-0.5 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10.5px] text-ag-secondary hover:text-white transition"
                title={sortBy === 'model' ? t(locale, 'sortByModel') : t(locale, 'sortByProvider')}
              >
                {sortBy === 'model' ? t(locale, 'sortByModel') : t(locale, 'sortByProvider')}
              </button>
              <button
                type="button"
                onClick={() => setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                className="px-1.5 py-0.5 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10.5px] text-ag-secondary hover:text-white flex items-center gap-0.5 transition"
                title={sortDir === 'asc' ? t(locale, 'sortAsc') : t(locale, 'sortDesc')}
              >
                {sortDir === 'asc' ? (
                  <>
                    <ArrowUpAZ className="w-3 h-3" />
                    <span>{t(locale, 'sortAsc')}</span>
                  </>
                ) : (
                  <>
                    <ArrowDownZA className="w-3 h-3" />
                    <span>{t(locale, 'sortDesc')}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div
            ref={listRef}
            onScroll={updateScrollEdges}
            style={maskStyle}
            className="max-h-[300px] overflow-y-auto no-scrollbar space-y-0.5"
          >
            {currentEntries.length === 0 ? (
              <div className="px-2.5 py-3 text-[12px] text-ag-muted text-center">
                {t(locale, 'noModelsFound')}
              </div>
            ) : (
              currentEntries.map((entry) => renderModelRow(entry, false))
            )}

            {/* Item #6: Other providers title + content inside ONE unified rounded rectangle, NO horizontal divider above */}
            {otherEntries.length > 0 && (
              <div className="mt-1.5 rounded-lg bg-white/[0.03] border border-white/[0.06] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setOtherExpanded((v) => !v)}
                  className="w-full px-2.5 py-1.5 hover:bg-white/[0.04] flex items-center justify-between text-[11.5px] text-ag-secondary hover:text-white transition"
                >
                  <span className="flex items-center gap-1.5">
                    {otherExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 text-ag-muted" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-ag-muted" />
                    )}
                    <span>{t(locale, 'otherProvidersBlock', { count: otherEntries.length })}</span>
                  </span>
                </button>

                {otherExpanded && (
                  <div className="px-1 pb-1 space-y-0.5">
                    {otherEntries.map((entry) => renderModelRow(entry, true))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Rightward Hover Flyout Popover for Text Model Reasoning Effort (Desktop) */}
          {!isAndroid &&
            hoveredEntry &&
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
                      onSelect(hoveredEntry.modelId, '', hoveredEntry.providerId)
                      setOpen(false)
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left transition ${
                      hoveredEntry.modelId === selectedModel &&
                      hoveredEntry.providerId === currentProviderId &&
                      !selectedReasoningEffort
                        ? 'bg-white/[0.11] text-white font-medium'
                        : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="truncate">{t(locale, 'reasoningEffortNone')}</span>
                    {hoveredEntry.modelId === selectedModel &&
                      hoveredEntry.providerId === currentProviderId &&
                      !selectedReasoningEffort && (
                        <Check className="w-3 h-3 text-white shrink-0" />
                      )}
                  </button>
                  {hoveredProfile.reasoningLevels.map((lvl) => {
                    const active =
                      hoveredEntry.modelId === selectedModel &&
                      hoveredEntry.providerId === currentProviderId &&
                      lvl.apiValue === selectedReasoningEffort
                    return (
                      <button
                        key={lvl.id}
                        type="button"
                        onClick={() => {
                          onSelect(hoveredEntry.modelId, lvl.apiValue, hoveredEntry.providerId)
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
