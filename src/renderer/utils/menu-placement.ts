export interface MenuBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface MenuLayout {
  width: number
  maxHeight: number
  side: 'top' | 'bottom' | 'right'
  align?: 'start' | 'end'
  matchWidth?: boolean
  minHeight?: number
}

const gap = 6

export function menuSize(anchor: MenuBounds, viewport: MenuBounds, layout: MenuLayout) {
  const above = anchor.top - viewport.top - gap
  const below = viewport.bottom - anchor.bottom - gap
  const height = viewport.bottom - viewport.top
  const width = layout.matchWidth ? Math.max(layout.width, anchor.right - anchor.left) : layout.width
  // In landscape a searchable picker can cover its trigger to leave space for results.
  // An editable combo keeps its text input in view by leaving minHeight unset.
  const room = layout.side === 'right' ? height : Math.max(above, below, layout.minHeight ?? 0)
  return {
    width: Math.min(width, viewport.right - viewport.left),
    maxHeight: Math.min(layout.maxHeight, height, room)
  }
}

export function menuPosition(
  anchor: MenuBounds,
  viewport: MenuBounds,
  layout: MenuLayout,
  panel: { width: number; height: number }
) {
  const rightLimit = viewport.right - panel.width
  const bottomLimit = viewport.bottom - panel.height
  let left = layout.align === 'end' ? anchor.right - panel.width : anchor.left
  let top: number
  if (layout.side === 'right') {
    const right = anchor.right + gap
    left = right <= rightLimit ? right : anchor.left - panel.width - gap
    top = anchor.top
  } else {
    const above = anchor.top - gap - panel.height
    const below = anchor.bottom + gap
    const fitsAbove = above >= viewport.top
    const fitsBelow = below <= bottomLimit
    if (!fitsAbove && !fitsBelow) {
      top = viewport.top - above < below - bottomLimit ? above : below
    } else {
      top = (layout.side === 'top' && fitsAbove) || !fitsBelow ? above : below
    }
  }
  return {
    left: Math.max(viewport.left, Math.min(left, rightLimit)),
    top: Math.max(viewport.top, Math.min(top, bottomLimit))
  }
}
