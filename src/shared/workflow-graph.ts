import type { WorkflowNode, WorkflowNodeType, WorkflowSubgraph, WorkflowTemplate } from './types'
import { deriveWorkflowEdges } from './workflow-engine'

export type GraphItem = WorkflowNode | WorkflowSubgraph
export type GraphDocument = WorkflowTemplate & { nodes: WorkflowNode[]; subgraphs: WorkflowSubgraph[] }
export type GraphFragment = Pick<GraphDocument, 'nodes' | 'subgraphs'>
export type Position = { x: number; y: number }

const fields = {
  start: ['nextNodeId'],
  step: ['nextNodeId'],
  logic: ['trueTargetId', 'falseTargetId'],
  loop: ['loopBodyTargetId', 'loopExitTargetId'],
  jump: ['nextNodeId'],
  end: []
} as const satisfies Record<WorkflowNodeType, readonly (keyof WorkflowNode)[]>

export type TargetField = (typeof fields)[WorkflowNodeType][number]
export interface Outlet {
  node: WorkflowNode
  field: TargetField
}

export interface GraphCard {
  item: GraphItem
  count: number
  inputs: WorkflowNode[]
  outputs: Outlet[]
}

export const outputFields = (node: WorkflowNode): readonly TargetField[] => fields[node.type]

/** Keep step-only documents editable, including their original prompts and ids. */
export function openGraph(template: WorkflowTemplate): GraphDocument {
  const steps = template.steps ?? []
  const nodes = template.nodes?.length ? template.nodes : steps.map((step, index): WorkflowNode => ({
    id: step.id, type: 'step', title: step.title, role: step.role, promptTemplate: step.promptTemplate,
    x: 300 * index, y: 0, nextNodeId: steps[index + 1]?.id
  }))
  const subgraphs = template.subgraphs ?? []
  const groups = new Map(subgraphs.map((item) => [item.id, item]))
  const ids = new Set<string>()
  for (const item of [...subgraphs, ...nodes]) {
    if (item.type !== 'subgraph' && !Object.hasOwn(fields, item.type)) throw new Error('Unknown workflow node')
    if (!item.id || ids.has(item.id)) throw new Error('Invalid or duplicate workflow node ID')
    ids.add(item.id)
    const ancestors = new Set<string>([item.id])
    let parent = item.parentId
    while (parent) {
      if (!groups.has(parent) || ancestors.has(parent)) throw new Error('Invalid subgraph hierarchy')
      ancestors.add(parent)
      parent = groups.get(parent)!.parentId
    }
  }
  return { ...template, steps, nodes, subgraphs }
}

export function saveGraph(wf: GraphDocument): GraphDocument {
  const previous = new Map(wf.steps.map((step) => [step.id, step]))
  const steps = wf.nodes.filter((n) => n.type === 'step').map((n) => ({
    ...previous.get(n.id),
    id: n.id, title: n.title, role: n.role ?? '', promptTemplate: n.promptTemplate ?? ''
  }))
  return {
    ...wf, name: wf.name.trim(), steps, edges: deriveWorkflowEdges(wf.nodes), updatedAt: Date.now()
  }
}

export function graphPath(wf: GraphFragment, scope?: string): WorkflowSubgraph[] {
  const path: WorkflowSubgraph[] = []
  while (scope) {
    const parent = wf.subgraphs.find((g) => g.id === scope)!
    path.unshift(parent)
    scope = parent.parentId
  }
  return path
}

function descendants(wf: GraphFragment, selected: string[]) {
  const ids = new Set(selected)
  const children = new Map<string, string[]>()
  for (const item of [...wf.subgraphs, ...wf.nodes]) {
    if (item.parentId) {
      const siblings = children.get(item.parentId) ?? []
      siblings.push(item.id)
      children.set(item.parentId, siblings)
    }
  }
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }
  return ids
}

/** Promote each crossing connection to the enclosing card. Unused exits remain wireable. */
export function graphCards(wf: GraphFragment, scope?: string): GraphCard[] {
  const incoming = new Map<string, string[]>()
  for (const node of wf.nodes) {
    for (const field of outputFields(node)) {
      const target = node[field]
      if (target) {
        const from = incoming.get(target) ?? []
        from.push(node.id)
        incoming.set(target, from)
      }
    }
  }

  return [...wf.nodes, ...wf.subgraphs].filter((item) => item.parentId === scope).map((item) => {
    const grouped = item.type === 'subgraph'
    const members = grouped ? descendants(wf, [item.id]) : new Set([item.id])
    const nodes = grouped ? wf.nodes.filter((n) => members.has(n.id)) : [item]
    const inputs = nodes.filter((n) => {
      const from = incoming.get(n.id)
      if (!from) return n.type !== 'start'
      return !grouped || from.some((id) => !members.has(id))
    })
    const outputs: Outlet[] = []
    for (const node of nodes) {
      for (const field of outputFields(node)) {
        if (!grouped || !node[field] || !members.has(node[field])) outputs.push({ node, field })
      }
    }
    return { item, count: nodes.length, inputs, outputs }
  })
}

export function groupItems(wf: GraphDocument, selected: string[], title: string): GraphDocument {
  const items = [...wf.nodes, ...wf.subgraphs].filter((item) => selected.includes(item.id))
  const group: WorkflowSubgraph = {
    id: crypto.randomUUID(), type: 'subgraph', title, parentId: items[0].parentId,
    x: Math.min(...items.map((item) => item.x)), y: Math.min(...items.map((item) => item.y))
  }
  const nest = <T extends GraphItem>(item: T): T =>
    selected.includes(item.id) ? { ...item, parentId: group.id } : item
  return { ...wf, nodes: wf.nodes.map(nest), subgraphs: [...wf.subgraphs.map(nest), group] }
}

export function ungroupItems(wf: GraphDocument, id: string): GraphDocument {
  const group = wf.subgraphs.find((g) => g.id === id)!
  const lift = <T extends GraphItem>(item: T): T =>
    item.parentId === group.id ? { ...item, parentId: group.parentId } : item
  return { ...wf, nodes: wf.nodes.map(lift), subgraphs: wf.subgraphs.filter((g) => g.id !== group.id).map(lift) }
}

export function moveItems(wf: GraphDocument, selected: string[], delta: Position): GraphDocument {
  const ids = descendants(wf, selected)
  const move = <T extends GraphItem>(item: T): T =>
    ids.has(item.id) ? { ...item, x: item.x + delta.x, y: item.y + delta.y } : item
  return { ...wf, nodes: wf.nodes.map(move), subgraphs: wf.subgraphs.map(move) }
}

function remapTargets(node: WorkflowNode, remap: (id: string) => string | undefined) {
  const updated = { ...node }
  for (const field of outputFields(node)) {
    if (node[field]) updated[field] = remap(node[field])
  }
  return updated
}

export function deleteItems(wf: GraphDocument, selected: string[]): GraphDocument {
  const removed = descendants(wf, selected)
  return {
    ...wf,
    nodes: wf.nodes.filter((n) => !removed.has(n.id))
      .map((n) => remapTargets(n, (id) => removed.has(id) ? undefined : id)),
    subgraphs: wf.subgraphs.filter((g) => !removed.has(g.id))
  }
}

export function copyItems(wf: GraphDocument, selected: string[]): GraphFragment {
  const ids = descendants(wf, selected)
  return {
    nodes: wf.nodes.filter((n) => ids.has(n.id)),
    subgraphs: wf.subgraphs.filter((g) => ids.has(g.id))
  }
}

/** Paste independent copies. Remap nested group membership and all five flow outlets together. */
export function pasteItems(wf: GraphDocument, source: GraphFragment, offset: Position, scope?: string) {
  const ids = new Map([...source.nodes, ...source.subgraphs].map((item) => [item.id, crypto.randomUUID()]))
  const selection: string[] = []
  const copy = <T extends GraphItem>(item: T): T => {
    const id = ids.get(item.id)!
    const parentId = item.parentId && ids.has(item.parentId) ? ids.get(item.parentId) : scope
    if (parentId === scope) selection.push(id)
    return { ...item, id, parentId, x: item.x + offset.x, y: item.y + offset.y }
  }
  const nodes = source.nodes.map((n) => copy(remapTargets(n, (id) => ids.get(id))))
  return {
    doc: { ...wf, nodes: [...wf.nodes, ...nodes], subgraphs: [...wf.subgraphs, ...source.subgraphs.map(copy)] },
    selection
  }
}
