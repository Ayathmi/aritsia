import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { buildMotionScript } from '../src/main/after-effects-motion'

class CompItem {
  selectedLayers: object[] = []
  selectedProperties: object[] = []
  time = 10
  frameDuration = 1 / 25
}

class AVLayer {
  startTime = 2
  duplicate = vi.fn(() => new AVLayer())
  sourceRectAtTime() { return { top: -10, left: -5, width: 50, height: 30 } }
  anchor = { value: [0, 0], setValue: vi.fn() }
  position = { value: [30, 40], setValue: vi.fn() }
  property() {
    const values: Record<string, object> = {
      'ADBE Anchor Point': this.anchor, 'ADBE Position': this.position,
      'ADBE Scale': { value: [200, 50] }, 'ADBE Rotate Z': { value: 90 }
    }
    return { property: (name: string) => values[name] }
  }
}

function session() {
  const comp = new CompItem()
  const app = { project: { activeItem: comp }, beginUndoGroup: vi.fn(), endUndoGroup: vi.fn() }
  function run(action: string, args: Record<string, unknown> = {}) {
    return runInNewContext('var result;\n' + buildMotionScript(action, args) + '\nresult;', {
      app, CompItem, AVLayer,
      PropertyType: { PROPERTY: 1 },
      PropertyValueType: { TwoD: 2, ThreeD: 3 },
      KeyframeInterpolationType: { BEZIER: 5 },
      KeyframeEase: class { constructor(public speed: number, public influence: number) {} }
    })
  }
  return { app, comp, run }
}

describe('After Effects motion JSX against a simulated ExtendScript host', () => {
  it('sets one speed for spatial properties and per-axis ease for Scale', () => {
    const { app, comp, run } = session()
    const mk = (type: number) => ({
      propertyType: 1, propertyValueType: type, selectedKeys: [2], isInterpolationTypeValid: () => true,
      setInterpolationTypeAtKey: vi.fn(), setTemporalEaseAtKey: vi.fn()
    })
    const scale = mk(3)
    const position = mk(4)
    comp.selectedProperties = [scale, position]
    expect(run('motion_ease', { inInfluence: 25, outInfluence: 90 }).keyframes).toBe(2)
    expect(scale.setTemporalEaseAtKey.mock.calls[0][1]).toHaveLength(3)
    expect(position.setTemporalEaseAtKey.mock.calls[0][2]).toEqual([{ speed: 0, influence: 90 }])
    expect(app.endUndoGroup).toHaveBeenCalledOnce()
  })

  it('preserves the current 2D appearance with rotated and scaled layers', () => {
    const { comp, run } = session()
    const layer = new AVLayer()
    comp.selectedLayers = [layer]
    expect(run('motion_anchor').anchor).toBe('center')
    expect(layer.anchor.setValue).toHaveBeenCalledWith([20, 5])
    const [x, y] = layer.position.setValue.mock.calls[0][0]
    expect(x).toBeCloseTo(27.5)
    expect(y).toBeCloseTo(80)
  })

  it('preserves timing between selected properties when cloning to the playhead', () => {
    const { comp, run } = session()
    const mk = (start: number) => ({
      propertyType: 1, selectedKeys: [1, 2], keyTime: (k: number) => start + k,
      keyValue: (k: number) => k * 4, keyInInterpolationType: () => 6, keyOutInterpolationType: () => 6,
      nearestKeyIndex: () => 2, setValueAtTime: vi.fn(), setInterpolationTypeAtKey: vi.fn()
    })
    const a = mk(2)
    const b = mk(1)
    comp.selectedProperties = [a, b]
    expect(run('motion_clone').keyframes).toBe(4)
    expect(a.setValueAtTime.mock.calls).toEqual([[11, 4], [12, 8]])
    expect(b.setValueAtTime.mock.calls).toEqual([[10, 4], [11, 8]])
  })

  it('stagger and echo convert frame offsets to time in the active composition', () => {
    const { comp, run } = session()
    const a = new AVLayer()
    const b = new AVLayer()
    comp.selectedLayers = [a, b]
    expect(run('motion_stagger', { frames: -5 }).shifted).toBe(1)
    expect(a.startTime).toBe(2)
    expect(b.startTime).toBeCloseTo(1.8)
    expect(run('motion_echo', { count: 2, frames: 10 }).copies).toBe(4)
    expect(a.duplicate.mock.results[1].value.startTime).toBeCloseTo(2.8)
    expect(b.duplicate.mock.results[0].value.startTime).toBeCloseTo(2.2)
  })

  it('reports empty selections, closes undo groups on error and validates script parameters', () => {
    const { app, run } = session()
    expect(() => run('motion_clone')).toThrow('Select keyframes')
    expect(app.endUndoGroup).toHaveBeenCalledOnce()
    expect(() => run('motion_anchor', { anchor: 'unsupported' })).toThrow('Invalid anchor')
    expect(() => run('motion_echo', { count: 0 })).toThrow('positive')
    expect(() => run('motion_stagger', { frames: '2' })).toThrow('integer')
    expect(() => run('motion_ease', { inInfluence: 101 })).toThrow('influence')
  })
})
