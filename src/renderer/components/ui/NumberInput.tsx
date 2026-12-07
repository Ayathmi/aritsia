import React from 'react'
import { ChevronUp, ChevronDown } from 'lucide-react'

interface NumberInputProps {
  value: number
  onChange: (next: number) => void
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
  min,
  max,
  step = 1,
  className = '',
  inputClassName = '',
  placeholder,
  disabled = false,
  size = 'md'
}) => {
  const clamp = (n: number): number => {
    let v = n
    if (min !== undefined) v = Math.max(min, v)
    if (max !== undefined) v = Math.min(max, v)
    return v
  }

  const bump = (delta: number) => {
    if (disabled) return
    const base = Number.isFinite(value) ? value : min ?? 0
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

  const heightCls = size === 'sm' ? 'h-[30px]' : 'h-[36px]'
  const padCls = size === 'sm' ? 'pl-2.5 pr-1 text-[12px]' : 'pl-3 pr-1 text-[12.5px]'

  return (
    <div
      className={`inline-flex items-stretch rounded-lg bg-ag-bg border border-white/[0.1] focus-within:border-white/30 transition overflow-hidden ${heightCls} ${
        disabled ? 'opacity-50 pointer-events-none' : ''
      } ${className}`}
    >
      <input
        type="number"
        value={Number.isFinite(value) ? value : ''}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        placeholder={placeholder}
        onKeyDown={handleKeyDown}
        onChange={(e) => {
          const parsed = Number(e.target.value)
          if (Number.isFinite(parsed)) {
            onChange(parsed)
          } else if (e.target.value === '') {
            onChange(min ?? 0)
          }
        }}
        onBlur={() => {
          if (Number.isFinite(value)) {
            const clamped = clamp(value)
            if (clamped !== value) onChange(clamped)
          }
        }}
        className={`flex-1 min-w-0 bg-transparent text-white tabular-nums placeholder:text-ag-muted focus:outline-none ${padCls} ${inputClassName}`}
      />
      <div className="flex flex-col w-6 border-l border-white/[0.08] bg-white/[0.02] shrink-0">
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || (max !== undefined && value >= max)}
          onClick={() => bump(step)}
          className="flex-1 flex items-center justify-center text-ag-muted hover:text-white hover:bg-white/[0.09] active:bg-white/[0.14] transition disabled:opacity-30"
          aria-label="Increment"
        >
          <ChevronUp className="w-3 h-3 stroke-[2.2]" />
        </button>
        <div className="h-[1px] bg-white/[0.07]" />
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || (min !== undefined && value <= min)}
          onClick={() => bump(-step)}
          className="flex-1 flex items-center justify-center text-ag-muted hover:text-white hover:bg-white/[0.09] active:bg-white/[0.14] transition disabled:opacity-30"
          aria-label="Decrement"
        >
          <ChevronDown className="w-3 h-3 stroke-[2.2]" />
        </button>
      </div>
    </div>
  )
}
