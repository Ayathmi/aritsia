import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Check, ArrowUpAZ, ArrowDownZA } from 'lucide-react'
import type { ComposerMode, ModelProfile, ProviderConfig } from '@shared/types'
import { resolveModelProfile } from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { AnchoredPopover, navigateMenuRows, useMenuPlacement } from '../ui/AnchoredPopover'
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

function ReasoningFlyout({ anchor, children, onEnter, onLeave }: {
  anchor: HTMLElement
  children: React.ReactNode
  onEnter: () => void
  onLeave: () => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const row = useMemo(() => ({ current: anchor }), [anchor])
  useMenuPlacement(row, panel, { side: 'right', width: 196, maxHeight: 320 })
  return (
    <div ref={panel} onMouseEnter={onEnter} onMouseLeave={onLeave} className="ag-popover fixed overflow-y-auto overscroll-contain p-1.5">
      {children}
    </div>
  )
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
  const [hovered, setHovered] = useState<{ entry: ModelOptionEntry; row: HTMLElement } | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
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

  const activeProfile =
    mode === 'text' ? resolveModelProfile(selectedModel, modelProfiles) : null

  const activeEffortLabel =
    activeProfile?.supportsReasoning && selectedReasoningEffort
      ? activeProfile.reasoningLevels.find((l) => l.apiValue === selectedReasoningEffort)?.label ||
        selectedReasoningEffort
      : null

  const isSelected = (entry: ModelOptionEntry) =>
    selectedModel === entry.modelId && entry.providerId === activeProvider?.id
  const cancelClose = () => {
    if (submenuCloseTimer.current) clearTimeout(submenuCloseTimer.current)
  }
  useEffect(() => cancelClose, [])

  function close() {
    cancelClose()
    setOpen(false)
    setHovered(null)
    setExpanded(null)
  }

  function select(entry: ModelOptionEntry, effort?: string) {
    close()
    trigger.current!.focus({ preventScroll: true })
    onSelect(entry.modelId, effort, entry.providerId)
  }

  function reasoningOptions(entry: ModelOptionEntry) {
    const profile = resolveModelProfile(entry.modelId, modelProfiles)
    const levels = [{ apiValue: '', label: t(locale, 'reasoningEffortNone') }, ...profile.reasoningLevels]
    return (
      <div role="group" aria-label={t(locale, 'reasoningMenuTitle')}>
        <div className="ag-menu-heading">{t(locale, 'reasoningMenuTitle')}</div>
        {levels.map(({ apiValue, label }) => {
          const checked = isSelected(entry) && selectedReasoningEffort === apiValue
          return (
            <button
              key={apiValue}
              type="button"
              data-menu-row
              aria-pressed={checked}
              data-selected={checked || undefined}
              className="ag-menu-item"
              onClick={() => select(entry, apiValue)}
            >
              {label}
              {checked && <Check className="ag-menu-check" size={15} aria-hidden />}
            </button>
          )
        })}
      </div>
    )
  }

  function renderModelRow(entry: ModelOptionEntry, showProvider: boolean) {
    const selected = isSelected(entry)
    const profile = mode === 'text' ? resolveModelProfile(entry.modelId, modelProfiles) : null
    const hasReasoning = profile?.supportsReasoning && profile.reasoningLevels.length > 0
    const inline = expanded === entry.key
    const flying = hovered?.entry.key === entry.key
    const toggleReasoning = () => {
      setHovered(null)
      setExpanded(inline ? null : entry.key)
    }
    return (
      <div key={entry.key}>
        <div
          className="ag-menu-item ag-model-row"
          data-selected={selected || undefined}
          data-active={flying || undefined}
          onMouseEnter={(event) => {
            cancelClose()
            const row = event.currentTarget
            const flyout = !isAndroid && !expanded && hasReasoning && window.visualViewport!.width >= 740
            setHovered(flyout ? { entry, row } : null)
          }}
          onMouseLeave={() => {
            cancelClose()
            submenuCloseTimer.current = setTimeout(() => setHovered(null), 180)
          }}
        >
          <button
            type="button"
            className="flex flex-1 items-center gap-2 self-stretch text-left min-w-0 px-2.5 py-1.5"
            data-menu-initial={selected || undefined}
            data-menu-row
            aria-pressed={selected}
            onClick={() => select(entry)}
            onKeyDown={(event) => {
              if (hasReasoning && event.key === 'ArrowRight' && !inline) toggleReasoning()
              if (event.key === 'ArrowLeft' && inline) toggleReasoning()
            }}
          >
            <VendorIcon modelId={entry.modelId} isImage={mode === 'image'} className="size-3.5 shrink-0" />
            <span className="min-w-0">
              {entry.modelId}
              {showProvider && <span className="ag-menu-detail">{entry.providerName}</span>}
            </span>
            {selected && <Check className="ag-menu-check" size={15} aria-hidden />}
          </button>
          {hasReasoning && (
            <button
              type="button"
              aria-label={entry.modelId + ' · ' + t(locale, 'reasoningMenuTitle')}
              className="ag-menu-tool self-stretch"
              aria-expanded={inline || flying}
              onClick={toggleReasoning}
            >
              {inline ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          )}
        </div>
        {inline && (
          <div className="ml-4 pl-2 py-1 border-l border-ag-border">
            {reasoningOptions(entry)}
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => open ? close() : setOpen(true)}
        title={t(locale, 'modelNextTurnHint')}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="ag-toolbar-action max-w-[min(260px,100%)]"
      >
        <VendorIcon modelId={selectedModel} isImage={mode === 'image'} className="size-3.5 shrink-0" />
        <span className="truncate">{selectedModel || t(locale, 'modelMenuTitle')}</span>
        {activeEffortLabel && (
          <span className="text-ag-muted text-[11.5px] shrink-0">{activeEffortLabel}</span>
        )}
        <ChevronDown className="size-3 text-ag-muted shrink-0" />
      </button>

      {open && (
        <AnchoredPopover
          anchorRef={trigger}
          onClose={close}
          label={t(locale, 'modelMenuTitle')}
          width={312}
          minHeight={160}
          side="top"
          className="ag-menu-frame"
          onKeyDown={navigateMenuRows}
        >
          <div className="ag-menu-heading">
            <span className="truncate">{activeProvider?.name || t(locale, 'modelMenuTitle')}</span>
            <div className="flex items-center shrink-0">
              <button
                type="button"
                onClick={() => setSortBy((prev) => prev === 'model' ? 'provider' : 'model')}
                className="ag-menu-tool"
              >
                {t(locale, sortBy === 'model' ? 'sortByModel' : 'sortByProvider')}
              </button>
              <button
                type="button"
                onClick={() => setSortDir((prev) => prev === 'asc' ? 'desc' : 'asc')}
                className="ag-menu-tool"
              >
                {sortDir === 'asc' ? <ArrowUpAZ size={14} /> : <ArrowDownZA size={14} />}
                {t(locale, sortDir === 'asc' ? 'sortAsc' : 'sortDesc')}
              </button>
            </div>
          </div>
          <div onScroll={() => setHovered(null)} className="ag-menu-list">
            {!currentEntries.length && !otherEntries.length && (
              <div className="px-2.5 py-3 text-xs text-ag-muted text-center">{t(locale, 'noModelsFound')}</div>
            )}
            {currentEntries.map((entry) => renderModelRow(entry, false))}
            {!!otherEntries.length && (
              <button
                type="button"
                data-menu-row
                onClick={() => setOtherExpanded((v) => !v)}
                aria-expanded={otherExpanded}
                className="ag-menu-item mt-1"
              >
                {otherExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {t(locale, 'otherProvidersBlock', { count: otherEntries.length })}
              </button>
            )}
            {otherExpanded && otherEntries.map((entry) => renderModelRow(entry, true))}
          </div>
          {hovered && (
            <ReasoningFlyout
              anchor={hovered.row}
              onEnter={cancelClose}
              onLeave={() => setHovered(null)}
            >
              {reasoningOptions(hovered.entry)}
            </ReasoningFlyout>
          )}
        </AnchoredPopover>
      )}
    </>
  )
}
