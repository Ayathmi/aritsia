import React, { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { menuPosition, menuSize, type MenuLayout } from '../../utils/menu-placement'

type Anchor = React.RefObject<HTMLElement | null>

function viewportBounds() {
  const view = window.visualViewport!
  const root = getComputedStyle(document.documentElement)
  const inset = (side: string) => 8 + parseFloat(root.getPropertyValue('--aritsia-inset-' + side))
  return {
    left: view.offsetLeft + inset('left'),
    top: view.offsetTop + inset('top'),
    right: view.offsetLeft + view.width - inset('right'),
    bottom: view.offsetTop + view.height - inset('bottom')
  }
}

// Compute placement in viewport coordinates, outside transformed and scrolling app containers.
export function useMenuPlacement(
  anchorRef: Anchor,
  panelRef: Anchor,
  { width, maxHeight, minHeight, side, align, matchWidth }: MenuLayout
) {
  useLayoutEffect(() => {
    const anchor = anchorRef.current!
    const panel = panelRef.current!
    const view = window.visualViewport!
    const layout = { width, maxHeight, minHeight, side, align, matchWidth }
    const place = () => {
      const viewport = viewportBounds()
      const rect = anchor.getBoundingClientRect()
      const size = menuSize(rect, viewport, layout)
      panel.style.width = size.width + 'px'
      panel.style.maxHeight = size.maxHeight + 'px'
      panel.toggleAttribute('data-short', size.maxHeight < 164)
      const position = menuPosition(rect, viewport, layout, panel.getBoundingClientRect())
      panel.style.left = position.left + 'px'
      panel.style.top = position.top + 'px'
    }
    const onScroll = (event: Event) => {
      if (!panel.contains(event.target as Node)) place()
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    observer.observe(anchor)
    const insets = new MutationObserver(place)
    insets.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    view.addEventListener('resize', place)
    view.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      observer.disconnect()
      insets.disconnect()
      view.removeEventListener('resize', place)
      view.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [anchorRef, panelRef, width, maxHeight, minHeight, side, align, matchWidth])
}

interface AnchoredPopoverProps extends Partial<MenuLayout> {
  anchorRef: Anchor
  onClose: () => void
  label: string
  className?: string
  children: React.ReactNode
  role?: 'dialog' | 'menu' | 'presentation'
  autoFocus?: boolean
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>
}

const focusable = 'button:not(:disabled),input:not(:disabled),[tabindex="0"]'

export function navigateMenuRows(event: React.KeyboardEvent<HTMLDivElement>) {
  const key = event.key
  if (event.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return
  const typing = event.target instanceof HTMLInputElement
  if (typing && (key === 'Home' || key === 'End')) return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-menu-row]:not(:disabled)'))
  if (!rows.length) return
  const index = rows.indexOf(document.activeElement as HTMLElement)
  const last = rows.length - 1
  const next = key === 'Home' ? 0 : key === 'End' ? last :
    key === 'ArrowDown' ? (index + 1) % rows.length : index <= 0 ? last : index - 1
  event.preventDefault()
  event.stopPropagation()
  rows[next].focus()
}

export function AnchoredPopover({
  anchorRef, onClose, label, children, className = '', role = 'dialog',
  width = 260, maxHeight = 360, minHeight, side = 'bottom', align = 'start', matchWidth,
  autoFocus = true, onKeyDown = role === 'menu' ? navigateMenuRows : undefined
}: AnchoredPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useMenuPlacement(anchorRef, panelRef, { width, maxHeight, minHeight, side, align, matchWidth })

  const restoreFocus = () => {
    const anchor = anchorRef.current!
    const trigger = anchor.matches(focusable) ? anchor : anchor.querySelector<HTMLElement>(focusable)
    trigger?.focus({ preventScroll: true })
  }
  useAndroidBackHandler(true, () => close.current())

  useLayoutEffect(() => {
    const anchor = anchorRef.current!
    const panel = panelRef.current!
    if (autoFocus) {
      const initial = panel.querySelector<HTMLElement>('[data-menu-initial]') ??
        panel.querySelector<HTMLElement>(focusable) ?? panel
      initial.focus({ preventScroll: true })
      initial.scrollIntoView({ block: 'nearest' })
    }
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!anchor.contains(target) && !panel.contains(target)) close.current()
    }
    const keyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close.current()
        restoreFocus()
      } else if (event.key === 'Tab') {
        const controls = panel.querySelectorAll<HTMLElement>(focusable)
        const boundary = controls[event.shiftKey ? 0 : controls.length - 1]
        if (document.activeElement === boundary || anchor.contains(document.activeElement)) {
          close.current()
          restoreFocus()
        }
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) close.current()
    })
    observer.observe(anchor)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', keyDown, true)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', keyDown, true)
    }
  }, [anchorRef, autoFocus])

  return createPortal(
    <div
      ref={panelRef}
      role={role}
      aria-label={role === 'presentation' ? undefined : label}
      tabIndex={-1}
      data-no-sidebar-swipe="true"
      className={`ag-popover ag-menu-panel app-no-drag ${className}`}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    document.body
  )
}
