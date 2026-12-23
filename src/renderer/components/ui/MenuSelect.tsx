import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, Search } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import { AnchoredPopover } from './AnchoredPopover'

export interface MenuOption {
  value: string
  label: string
  detail?: string
  icon?: React.ReactNode
  disabled?: boolean
}

interface FieldProps {
  label: string
  value: string
  options: readonly MenuOption[]
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  searchable?: boolean
  className?: string
}

interface SelectProps extends FieldProps {
  compact?: boolean
  width?: number
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  triggerIcon?: React.ReactNode
  compactLabel?: React.ReactNode
  valueClassName?: string
}

interface ComboProps extends FieldProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onSelect?: (value: string) => void
}

export function MenuIndicator({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg aria-hidden className={`ag-select-indicator ${className}`} viewBox="0 0 24 24" width={size} height={size}>
      <path d="M6 9l6 6 6-6z" fill="currentColor" />
    </svg>
  )
}

export function MenuSelect(props: SelectProps) {
  return <MenuField {...props} />
}

export function MenuCombo(props: ComboProps) {
  return <MenuField {...props} editable />
}

function MenuSearch({ value, onChange, ...props }: {
  value: string
  onChange: (query: string) => void
  'aria-controls': string
  'aria-activedescendant'?: string
}) {
  const zh = useAppStore((s) => s.settings?.locale !== 'en_US')
  const label = zh ? '搜索选项' : 'Search options'
  return (
    <div className="ag-menu-search">
      <Search aria-hidden size={18} />
      <input
        {...props}
        type="search"
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-label={label}
        placeholder={label}
        data-menu-initial={window.matchMedia('(pointer: fine)').matches || undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )
}

function MenuField({
  label, value, options, onChange, placeholder, disabled, className = '',
  editable, compact, searchable = editable || options.length > 10, width = compact ? 200 : 236,
  side, align, triggerIcon, compactLabel, valueClassName = 'truncate',
  onSelect, open: controlledOpen, onOpenChange
}: SelectProps & ComboProps & { editable?: boolean }) {
  const zh = useAppStore((s) => s.settings?.locale !== 'en_US')
  const [localOpen, setLocalOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const combo = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const open = !disabled && (controlledOpen ?? localOpen)
  const selected = options.find((option) => option.value === value)
  const display = selected?.label ?? (value || placeholder || '—')
  const term = query.trim().toLowerCase()
  const matches = term ? options.filter((option) =>
    [option.label, option.detail, option.value].some((s) => s?.toLowerCase().includes(term))
  ) : options
  const enabled = matches.filter((option) => !option.disabled)
  const current = enabled.find((option) => option.value === cursor) ?? (editable ? undefined : enabled[0])
  const index = current ? matches.indexOf(current) : -1
  const activeId = index >= 0 ? listId + '-' + index : undefined

  useLayoutEffect(() => {
    if (editable && controlledOpen && window.matchMedia('(pointer: fine)').matches) {
      input.current!.focus({ preventScroll: true })
    }
  }, [editable, controlledOpen])

  useLayoutEffect(() => {
    if (!open) return
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [open, index, query])

  function setOpen(next: boolean, filter = '') {
    setQuery(filter)
    setCursor(editable || filter ? null : value)
    if (onOpenChange) onOpenChange(next)
    else setLocalOpen(next)
  }

  function choose(option: MenuOption) {
    setOpen(false)
    const trigger = editable ? input.current : button.current
    trigger?.focus({ preventScroll: true })
    if (onSelect) onSelect(option.value)
    else onChange(option.value)
  }

  function navigate(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    const typing = event.target instanceof HTMLInputElement
    const key = event.key
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const down = key === 'ArrowDown'
      const start = current ? enabled.indexOf(current) : down ? -1 : 0
      if (enabled.length) {
        const next = (start + (down ? 1 : -1) + enabled.length) % enabled.length
        setCursor(enabled[next].value)
      }
    } else if (!typing && (key === 'Home' || key === 'End')) {
      setCursor(enabled[key === 'Home' ? 0 : enabled.length - 1]?.value ?? null)
    } else if (key === 'Enter' || (!typing && key === ' ')) {
      if (current) choose(current)
      else if (editable) setOpen(false)
    } else {
      return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  const expanded = { 'aria-expanded': open, 'aria-controls': open ? listId : undefined }
  return (
    <>
      {editable ? (
        <div ref={combo} aria-disabled={disabled} className={`md-field ag-select ag-combo ${className}`}>
          {selected?.icon}
          <input
            {...expanded}
            ref={input}
            role="combobox"
            autoComplete="off"
            aria-label={label}
            aria-autocomplete={searchable ? 'list' : 'none'}
            aria-activedescendant={open ? activeId : undefined}
            disabled={disabled}
            value={value}
            placeholder={placeholder}
            onClick={() => { if (!open) setOpen(true) }}
            onChange={(e) => {
              onChange(e.target.value)
              if (searchable) setOpen(true, e.target.value)
              else if (open) setOpen(false)
            }}
            onKeyDown={(event) => {
              if (open) navigate(event)
              else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                setOpen(true)
              }
            }}
          />
          <button
            {...expanded}
            type="button"
            tabIndex={-1}
            className="ag-menu-tool"
            aria-label={label}
            aria-haspopup="listbox"
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              input.current!.focus()
              setOpen(!open)
            }}
          >
            <MenuIndicator size={compact ? 16 : 20} />
          </button>
        </div>
      ) : (
        <button
          {...expanded}
          ref={button}
          type="button"
          aria-label={label + ' · ' + display}
          title={label + ' · ' + display}
          aria-haspopup="listbox"
          disabled={disabled}
          className={`ag-select ${compact ? 'ag-toolbar-action' : 'md-field'} ${className}`}
          onClick={() => setOpen(!open)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setOpen(true)
            }
          }}
        >
          {triggerIcon ?? (!compact && selected?.icon)}
          {compactLabel}
          <span className={valueClassName}>{display}</span>
          <MenuIndicator size={compact ? 16 : 20} />
        </button>
      )}
      {open && (
        <AnchoredPopover
          anchorRef={editable ? combo : button}
          role="presentation"
          label={label}
          className="ag-menu-frame"
          width={width}
          matchWidth={!compact}
          minHeight={editable ? undefined : searchable ? 200 : 140}
          side={side}
          align={align}
          autoFocus={!editable}
          onClose={() => setOpen(false)}
          onKeyDown={navigate}
        >
          <div className="ag-menu-heading"><span className="truncate" title={label}>{label}</span></div>
          {!editable && searchable && (
            <MenuSearch
              value={query}
              onChange={(s) => { setQuery(s); setCursor(null) }}
              aria-controls={listId}
              aria-activedescendant={activeId}
            />
          )}
          <div
            id={listId}
            ref={list}
            role="listbox"
            tabIndex={editable ? -1 : 0}
            data-editable={editable || undefined}
            data-menu-initial
            aria-label={label}
            aria-activedescendant={activeId}
            className="ag-menu-list"
          >
            {matches.map((option, i) => (
              <div
                key={option.value}
                id={listId + '-' + i}
                role="option"
                aria-selected={option.value === value}
                aria-disabled={option.disabled}
                data-active={index === i || undefined}
                className="ag-menu-item"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { if (!option.disabled) choose(option) }}
              >
                {option.icon}
                <span className="min-w-0">
                  {option.label}
                  {option.detail && <span className="ag-menu-detail">{option.detail}</span>}
                </span>
                {option.value === value && <Check aria-hidden size={18} className="ag-menu-check" />}
              </div>
            ))}
            {!matches.length && (
              <div className="px-2.5 py-3 text-center text-ag-muted" role="status">
                {zh ? '没有匹配项' : 'No matching options'}
              </div>
            )}
          </div>
        </AnchoredPopover>
      )}
    </>
  )
}
