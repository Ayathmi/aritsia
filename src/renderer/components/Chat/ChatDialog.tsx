import React, { useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X, type LucideIcon } from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface ChatDialogProps {
  role?: 'dialog' | 'alertdialog'
  icon: LucideIcon
  title: string
  detail?: string
  toolbar?: React.ReactNode
  className: string
  immersive?: boolean
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>
  onClose: () => void
  children: React.ReactNode
}

export function ChatDialog({
  role = 'dialog', icon: Icon, title, detail, toolbar, className, immersive, onKeyDown, onClose, children
}: ChatDialogProps) {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const heading = useId()
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const previous = document.activeElement
    panel.current!.focus({ preventScroll: true })
    return () => {
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const dialog = event.currentTarget
    // Dropdowns render in their own portal and handle their own keyboard navigation.
    if (!dialog.contains(event.target as Node) || event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    } else if (event.key === 'Tab') {
      const controls = dialog.querySelectorAll<HTMLElement>(':is(button, input, textarea):enabled:not([tabindex="-1"]), [tabindex="0"]')
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.target === dialog || event.target === (event.shiftKey ? first : last)) {
        event.preventDefault()
        const target = event.shiftKey ? last : first
        target.focus()
      }
    } else onKeyDown?.(event)
  }

  return createPortal(
    <div
      className={`fixed inset-0 flex items-center justify-center ${immersive ? 'bg-black/85 backdrop-blur-md' : 'bg-black/50'} ${role === 'alertdialog' ? 'z-[120]' : 'z-50'}`}
      data-no-sidebar-swipe="true"
      style={{
        padding: 'max(12px, var(--aritsia-inset-top)) max(12px, var(--aritsia-inset-right)) max(12px, var(--aritsia-inset-bottom)) max(12px, var(--aritsia-inset-left))'
      }}
    >
      <div
        ref={panel}
        role={role}
        aria-modal="true"
        aria-labelledby={heading}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={`flex w-full max-h-full flex-col outline-none ${immersive ? 'relative h-full' : 'md-dialog overflow-y-auto animate-ag-fade-up'} ${className}`}
      >
        <header className={immersive
          ? 'absolute right-0 top-0 z-10 flex items-center rounded-full bg-ag-elevated/95 text-ag-text shadow-md'
          : 'flex shrink-0 flex-wrap items-center gap-2 px-4 py-3 sm:px-6 sm:py-4'}>
          <div className={immersive ? 'sr-only' : 'flex min-w-0 flex-1 items-center gap-3'}>
            <Icon className={`size-5 shrink-0 ${role === 'alertdialog' ? 'text-ag-warn' : 'text-ag-accent'}`} aria-hidden />
            <div className="min-w-0">
              <h3 id={heading} className="text-base font-medium text-ag-text [overflow-wrap:anywhere] sm:text-xl">{title}</h3>
              {detail && <div className="truncate text-xs text-ag-secondary" title={detail}>{detail}</div>}
            </div>
          </div>
          {toolbar && <div className={immersive ? 'flex' : 'order-last flex w-full justify-center sm:order-none sm:w-auto'}>{toolbar}</div>}
          <button type="button" aria-label={t(locale, 'close')} onClick={onClose} className="md-icon-button">
            <X className="size-5" />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body
  )
}
