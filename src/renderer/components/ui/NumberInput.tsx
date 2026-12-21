import React from 'react'
import { Minus, Plus } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'

interface NumberInputProps {
  value: number | undefined
  onChange: (next: number | undefined) => void
  ariaLabel?: string
  allowEmpty?: boolean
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
  const hasNum = typeof value === 'number' && Number.isFinite(value)

  const clamp = (n: number): number => {
    let v = n
    if (min !== undefined) v = Math.max(min, v)
    if (max !== undefined) v = Math.min(max, v)
    return v
  }

  const bump = (delta: number) => {
    if (disabled) return
    const base = hasNum ? value! : min ?? 0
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
    const atLimit = increase ? max !== undefined && value! >= max : min !== undefined && value! <= min
    return (
      <button
        type="button"
        className="md-icon-button"
        tabIndex={-1}
        aria-label={ariaLabel ? `${label} ${ariaLabel}` : label}
        disabled={disabled || (hasNum && atLimit)}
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
        value={hasNum ? value : ''}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        placeholder={placeholder}
        onKeyDown={handleKeyDown}
        onChange={(e) => {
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
          if (hasNum) {
            const clamped = clamp(value!)
            if (clamped !== value) onChange(clamped)
          }
        }}
        className={inputClassName}
      />
      {stepButton(true)}
    </div>
  )
}
