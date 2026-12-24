import React from 'react'
import { Minus, Plus } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'

interface NumberInputProps {
  value: number | undefined
  onChange: (next: number | undefined) => void
  ariaLabel?: string
  allowEmpty?: boolean
  /** Keep typed edits local until blur. Stepping still commits immediately. */
  commitOnBlur?: boolean
  min?: number
  max?: number
  step?: number
  className?: string
  inputClassName?: string
  placeholder?: string
  disabled?: boolean
  size?: 'sm' | 'md'
}

export const NumberInput: React.FC<NumberInputProps> = ({
  value,
  onChange,
  ariaLabel,
  allowEmpty = false,
  commitOnBlur = false,
  min,
  max,
  step = 1,
  className = '',
  inputClassName = '',
  placeholder,
  disabled = false,
  size = 'md'
}) => {
  const zh = useAppStore((s) => s.settings?.locale !== 'en_US')
  const [draft, setDraft] = React.useState<number | '' | null>(null)
  const current = draft ?? value
  const hasNum = typeof current === 'number' && Number.isFinite(current)

  const clamp = (n: number): number => {
    let v = n
    if (min !== undefined) v = Math.max(min, v)
    if (max !== undefined) v = Math.min(max, v)
    return v
  }

  const bump = (delta: number) => {
    if (disabled) return
    const base = hasNum ? current : min ?? 0
    if (commitOnBlur) setDraft(null)
    onChange(clamp(base + delta))
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      bump(step)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      bump(-step)
    }
  }

  const stepButton = (increase: boolean) => {
    const Icon = increase ? Plus : Minus
    const label = increase ? (zh ? '增加' : 'Increase') : (zh ? '减少' : 'Decrease')
    const atLimit = hasNum && (increase ? max !== undefined && current >= max : min !== undefined && current <= min)
    return (
      <button
        type="button"
        className="md-icon-button"
        tabIndex={-1}
        aria-label={ariaLabel ? `${label} ${ariaLabel}` : label}
        disabled={disabled || atLimit}
        onMouseDown={commitOnBlur ? (e) => e.preventDefault() : undefined}
        onClick={() => bump(increase ? step : -step)}
      >
        <Icon aria-hidden size={16} />
      </button>
    )
  }

  return (
    <div className={`ag-number ${size === 'sm' ? 'md-compact' : ''} ${className}`} aria-disabled={disabled}>
      {stepButton(false)}
      <input
        aria-label={ariaLabel}
        type="number"
        value={hasNum ? current : ''}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        placeholder={placeholder}
        onKeyDown={handleKeyDown}
        onChange={(e) => {
          if (commitOnBlur) {
            setDraft(e.target.value === '' ? '' : e.target.valueAsNumber)
            return
          }
          if (e.target.value === '') {
            onChange(allowEmpty ? undefined : (min ?? 0))
            return
          }
          const parsed = Number(e.target.value)
          if (Number.isFinite(parsed)) {
            onChange(parsed)
          }
        }}
        onBlur={() => {
          if (draft !== null) {
            setDraft(null)
            onChange(draft === '' ? undefined : clamp(draft))
          } else if (hasNum) {
            const clamped = clamp(current)
            if (clamped !== current) onChange(clamped)
          }
        }}
        className={inputClassName}
      />
      {stepButton(true)}
    </div>
  )
}
