import { describe, expect, it } from 'vitest'
import type { WorkflowTemplate } from '@shared/types'
import { compileWorkflowToPrompt, simulateWorkflowGraph } from '@shared/workflow-engine'
import {
  copyItems, deleteItems, graphCards, graphPath, groupItems, moveItems,
  openGraph, pasteItems, saveGraph, ungroupItems
} from '@shared/workflow-graph'

const empty: WorkflowTemplate = {
  id: 'test', name: 'Sketch', description: '', category: '', controlMode: 'read_only',
  systemPrompt: '', createdAt: 0, updatedAt: 0, steps: []
}

const source = openGraph({
  ...empty,
  nodes: [
    { id: 'a', type: 'start', title: 'Start', nextNodeId: 'b', x: 0, y: 0 },
    { id: 'b', type: 'step', title: 'Draft', nextNodeId: 'c', promptTemplate: 'Draw', x: 280, y: 0 },
    { id: 'c', type: 'logic', title: 'Check', gate: 'OR', conditions: [{ id: '1', kind: 'has_image' }],
      trueTargetId: 'e', falseTargetId: 'd', x: 560, y: 0 },
    { id: 'd', type: 'loop', title: 'Repeat', loopBodyTargetId: 'b', loopExitTargetId: 'e', x: 560, y: 220 },
    { id: 'e', type: 'end', title: 'End', x: 840, y: 0 }
  ]
})

describe('Workflow subgraphs', () => {
  it('keeps new workflows empty and migrates only the user’s own linear steps', () => {
    expect(openGraph(empty).nodes).toEqual([])
    const steps = ['a', 'b'].map((id) => ({
      id, role: 'Artist', title: id, promptTemplate: 'draw ' + id, acceptanceCriteria: 'done'
    }))
    const doc = openGraph({ ...empty, steps })
    expect(doc.nodes[0].nextNodeId).toBe('b')
    expect(saveGraph(doc).steps).toEqual(steps)
  })

  it('preserves nested branches, joins, loops and prompts through JSON and unpacking', () => {
    const nested = groupItems(source, ['b', 'c'], 'Check')
    const first = nested.subgraphs[0].id
    const outer = groupItems(nested, [first, 'd'], 'Retry')
    const second = outer.subgraphs[1].id
    const doc = openGraph(JSON.parse(JSON.stringify(saveGraph(outer))))
    expect(graphPath(doc, first).map((g) => g.id)).toEqual([second, first])
    const card = graphCards(doc).find((c) => c.item.id === second)!
    expect(card.count).toBe(3)
    expect(card.inputs.map((n) => n.id)).toEqual(['b'])
    expect(card.outputs.map((p) => p.field)).toEqual(['trueTargetId', 'loopExitTargetId'])
    expect(graphCards(doc, first).map((c) => c.item.id)).toEqual(['b', 'c'])
    expect(compileWorkflowToPrompt(doc)).toEqual(compileWorkflowToPrompt(source))
    const trace = simulateWorkflowGraph(doc.nodes, { hasImage: false, imageCount: 0, outputSuccess: true })
    expect(trace.filter((t) => t.nodeId === 'b')).toHaveLength(3)
    expect(trace.at(-1)?.nodeId).toBe('e')
    const moved = moveItems(doc, [second], { x: 55, y: -20 })
    const unpacked = ungroupItems(ungroupItems(moved, second), first)
    expect(unpacked.subgraphs).toEqual([])
    expect(unpacked.nodes[1]).toMatchObject({ x: 335, y: -20, parentId: undefined })
    expect(saveGraph(unpacked).edges).toEqual(saveGraph(source).edges)
  })

  it('copies internal links, clears external targets and removes references on delete', () => {
    const doc = groupItems(source, ['b', 'c', 'd'], 'Retry')
    const id = doc.subgraphs[0].id
    const copy = pasteItems(doc, copyItems(doc, [id]), { x: 0, y: 350 })
    expect(copy.selection).toHaveLength(1)
    const [step, logic, loop] = copy.doc.nodes.slice(5)
    expect(step.parentId).toBe(copy.selection[0])
    expect(step.nextNodeId).toBe(logic.id)
    expect(logic.trueTargetId).toBeUndefined()
    expect(logic.falseTargetId).toBe(loop.id)
    expect(loop.loopBodyTargetId).toBe(step.id)
    expect(loop.loopExitTargetId).toBeUndefined()
    expect(compileWorkflowToPrompt(copy.doc)).toContain('Draft #2')
    const result = deleteItems(copy.doc, [id])
    expect(result.nodes[0].nextNodeId).toBeUndefined()
    expect(result.subgraphs).toHaveLength(1)
    expect(result.nodes).toHaveLength(5)
  })

  it('rejects cyclic import hierarchies', () => {
    expect(() => openGraph({
      ...empty,
      subgraphs: [{ type: 'subgraph', title: 'Invalid', id: 'x', parentId: 'x', x: 0, y: 0 }]
    })).toThrow('Invalid subgraph')
  })
})
