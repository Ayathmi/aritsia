import React from 'react'

interface RangeSliderProps {
  min: number
  max: number
  step?: number
  value: number
  onChange: (value: number) => void
  disabled?: boolean
  className?: string
  ariaLabel?: string
}

export const RangeSlider: React.FC<RangeSliderProps> = ({
  min,
  max,
  step = 1,
  value,
  onChange,
  disabled = false,
  className = '',
  ariaLabel
}) => {
  const span = Math.max(1e-6, max - min)
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100))

  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(e) => onChange(Number(e.target.value))}
      style={{ '--slider-pct': `${pct}%` } as React.CSSProperties}
      className={`ag-slider w-full ${className}`}
    />
  )
}
