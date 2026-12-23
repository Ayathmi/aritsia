import { MenuIndicator } from '../ui/MenuSelect'
import React, { useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Check, ArrowUpAZ, ArrowDownZA } from 'lucide-react'
import type { ComposerMode, ProviderConfig } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { AnchoredPopover, navigateMenuRows } from '../ui/AnchoredPopover'
import { VendorIcon } from '../ui/VendorIcon'
import { providerRelay, type RelayVendor } from '@shared/model-vendors'

interface ModelOptionEntry {
  key: string
  modelId: string
  providerId: string
  providerName: string
  relay?: RelayVendor
}

interface ModelSelectorPopoverProps {
  mode: ComposerMode
  providers: ProviderConfig[]
  currentProviderId: string
  selectedModel: string
  onSelect: (modelId: string, providerId: string) => void
}

export const ModelSelectorPopover: React.FC<ModelSelectorPopoverProps> = ({
  mode,
  providers,
  currentProviderId,
  selectedModel,
  onSelect
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const [open, setOpen] = useState(false)
  const [otherExpanded, setOtherExpanded] = useState(false)
  const [sortBy, setSortBy] = useState<'model' | 'provider'>('model')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const trigger = useRef<HTMLButtonElement>(null)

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
      const relay = providerRelay(p)
      const list = p.models
        .filter((m) => m.enabled && matchesMode(m.kind))
        .map((m) => ({
          key: `${p.id}::${m.id}`,
          modelId: m.id,
          providerId: p.id,
          relay,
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
      activeProvider && (!currentProviderId || activeProvider.id === currentProviderId) &&
      !curr.some((e) => e.modelId === selectedModel) &&
      !activeProvider.models.some((m) => m.id === selectedModel && !m.enabled)
    ) {
      curr.push({
        key: `${activeProvider.id}::${selectedModel}`,
        modelId: selectedModel,
        providerId: activeProvider.id,
        relay: providerRelay(activeProvider),
        providerName: activeProvider.name || activeProvider.id
      })
    }

    curr.sort(cmp)
    other.sort(cmp)

    return { currentEntries: curr, otherEntries: other }
  }, [eligibleProviders, activeProvider, currentProviderId, mode, selectedModel, sortBy, sortDir])

  function close() {
    setOpen(false)
  }

  function renderModelRow(entry: ModelOptionEntry, showProvider: boolean) {
    const selected = selectedModel === entry.modelId && entry.providerId === currentProviderId
    return (
      <button
        type="button"
        key={entry.key}
        className="ag-menu-item"
        data-selected={selected || undefined}
        data-menu-initial={selected || undefined}
        data-menu-row
        aria-pressed={selected}
        onClick={() => {
          close()
          trigger.current!.focus({ preventScroll: true })
          onSelect(entry.modelId, entry.providerId)
        }}
      >
        <VendorIcon modelId={entry.modelId} relay={entry.relay} isImage={mode === 'image'} className="size-4" />
        <span className="min-w-0">
          {entry.modelId}
          {showProvider && <span className="ag-menu-detail">{entry.providerName}</span>}
        </span>
        {selected && <Check className="ag-menu-check" size={15} aria-hidden />}
      </button>
    )
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => open ? close() : setOpen(true)}
        title={selectedModel || t(locale, 'modelMenuTitle')}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="ag-select ag-toolbar-action max-w-[min(260px,100%)]"
      >
        <VendorIcon modelId={selectedModel} relay={providerRelay(activeProvider)} isImage={mode === 'image'} className="size-4" />
        <span className="truncate">{selectedModel || t(locale, 'modelMenuTitle')}</span>
        <MenuIndicator />
      </button>

      {open && (
        <AnchoredPopover
          anchorRef={trigger}
          onClose={close}
          label={t(locale, 'modelMenuTitle')}
          width={336}
          minHeight={160}
          side="top"
          className="ag-menu-frame"
          onKeyDown={navigateMenuRows}
        >
          <div className="ag-menu-heading">
            <span className="truncate" title={activeProvider?.name}>{activeProvider?.name || t(locale, 'modelMenuTitle')}</span>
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
          <div className="ag-menu-list">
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
        </AnchoredPopover>
      )}
    </>
  )
}
