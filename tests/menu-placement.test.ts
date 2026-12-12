import { describe, expect, it } from 'vitest'
import { menuPosition, menuSize, type MenuLayout } from '../src/renderer/utils/menu-placement'

const viewport = { left: 8, top: 32, right: 312, bottom: 540 }
const trigger = { left: 236, top: 454, right: 298, bottom: 494 }
const above: MenuLayout = { width: 200, maxHeight: 360, side: 'top' }

describe('Anchored menu placement', () => {
  it('limits wide menus to the safe area and moves a right-edge menu inward', () => {
    const size = menuSize(trigger, viewport, { ...above, width: 312 })
    expect(size).toEqual({ width: 304, maxHeight: 360 })
    expect(menuPosition(trigger, viewport, above, { width: size.width, height: 280 }))
      .toEqual({ left: 8, top: 168 })
  })

  it('flips when the preferred edge is blocked and aligns to the end of the trigger', () => {
    const toolbar = { ...trigger, top: 46, bottom: 86 }
    expect(menuPosition(toolbar, viewport, { ...above, align: 'end' }, { width: 200, height: 280 }))
      .toEqual({ left: 98, top: 92 })
    expect(menuPosition(trigger, viewport, { ...above, side: 'bottom' }, { width: 200, height: 280 }))
      .toEqual({ left: 112, top: 168 })
  })

  it('keeps a short menu on the requested side while allowing a long list to scroll', () => {
    const center = { left: 16, top: 200, right: 300, bottom: 240 }
    const layout = { ...above, matchWidth: true }
    expect(menuSize(center, viewport, layout)).toEqual({ width: 284, maxHeight: 294 })
    expect(menuPosition(center, viewport, layout, { width: 284, height: 100 }).top).toBe(94)
    expect(menuPosition(center, viewport, layout, { width: 284, height: 294 }).top).toBe(246)
  })

  it('uses translated visual viewport bounds after keyboard resize and pinch zoom', () => {
    const zoom = { left: 108, top: 180, right: 326, bottom: 440 }
    const input = { left: 92, right: 355, top: 365, bottom: 409 }
    const layout: MenuLayout = { ...above, side: 'bottom', matchWidth: true }
    expect(menuSize(input, zoom, layout)).toEqual({ width: 218, maxHeight: 179 })
    expect(menuPosition(input, zoom, layout, { width: 218, height: 179 })).toEqual({ left: 108, top: 180 })
  })

  it('reserves space for results when a landscape keyboard leaves no room on either side', () => {
    const short = { ...viewport, top: 8, bottom: 212 }
    const toolbar = { ...trigger, top: 136, bottom: 176 }
    const picker = { ...above, minHeight: 212 }
    expect(menuSize(toolbar, short, above).maxHeight).toBe(122)
    expect(menuSize(toolbar, short, picker).maxHeight).toBe(204)
    expect(menuPosition(toolbar, short, picker, { width: 200, height: 204 }).top).toBe(8)
  })

  it('opens reasoning on the available side and keeps its last option visible', () => {
    const layout: MenuLayout = { ...above, side: 'right' }
    const desktop = { ...viewport, right: 1080 }
    const panel = { width: 194, height: 180 }
    expect(menuPosition(trigger, desktop, layout, panel)).toEqual({ left: 304, top: 360 })
    expect(menuPosition(trigger, viewport, layout, panel)).toEqual({ left: 36, top: 360 })
  })
})
