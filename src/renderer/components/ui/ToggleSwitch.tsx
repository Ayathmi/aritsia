import React from 'react'

interface ToggleSwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  size?: 'sm' | 'md'
  ariaLabel?: string
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  size = 'md',
  ariaLabel
}) => {
  const trackCls = size === 'sm' ? 'w-7 h-4' : 'w-9 h-5'
  const thumbCls = size === 'sm' ? 'w-3 h-3' : 'w-3.5 h-3.5'
  const translateCls =
    size === 'sm'
      ? checked
        ? 'translate-x-3.5'
        : 'translate-x-0.5'
      : checked
        ? 'translate-x-[18px]'
        : 'translate-x-[3px]'

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        if (!disabled) onChange(!checked)
      }}
      className={`relative inline-flex items-center shrink-0 rounded-full transition-colors duration-200 focus:outline-none disabled:opacity-45 ${trackCls} ${
        checked
          ? 'bg-white'
          : 'bg-white/[0.14] hover:bg-white/[0.20] border border-white/[0.08]'
      }`}
    >
      <span
        className={`inline-block rounded-full transition-transform duration-200 shadow-sm ${thumbCls} ${translateCls} ${
          checked ? 'bg-[#09090b]' : 'bg-white/85'
        }`}
      />
    </button>
  )
}
