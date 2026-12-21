import type {
  WorkflowConditionItem,
  WorkflowEdge,
  WorkflowLogicGate,
  WorkflowNode,
  WorkflowTemplate
} from './types'

export interface WorkflowEvalInput {
  outputSuccess: boolean
  hasImage: boolean
  imageCount: number
}

/**
 * Evaluate a single workflow predicate against a step output snapshot.
 */
export function evaluateWorkflowCondition(
  cond: WorkflowConditionItem,
  input: WorkflowEvalInput
): boolean {
  switch (cond.kind) {
    case 'output_success':
      return Boolean(input.outputSuccess)
    case 'has_image':
      return Boolean(input.hasImage || input.imageCount > 0)
    case 'image_count_enough': {
      const minCount = Math.max(1, Number(cond.minImageCount ?? 1))
      return (input.imageCount || 0) >= minCount
    }
    default:
      return false
  }
}

/**
 * Item 7: Evaluate Boolean logic gates (AND / OR / NOT / XOR) across configured conditions.
 */
export function evaluateWorkflowLogicGate(
  gate: WorkflowLogicGate,
  conditions: WorkflowConditionItem[],
  input: WorkflowEvalInput
): boolean {
  const results = (conditions || []).map((c) => evaluateWorkflowCondition(c, input))
  if (results.length === 0) return gate === 'NOT' ? true : false
  switch (gate) {
    case 'AND':
      return results.every(Boolean)
    case 'OR':
      return results.some(Boolean)
    case 'NOT':
      // Logical NOT of the conjunction/first condition (true only when none hold)
      return !results.every(Boolean)
    case 'XOR':
      // Parity / exclusive-or across conditions (odd number of true inputs)
      return results.filter(Boolean).length % 2 === 1
    default:
      return false
  }
}

/**
 * Derive visual edges automatically from node target fields when edges aren't explicitly provided.
 */
export function deriveWorkflowEdges(nodes: WorkflowNode[]): WorkflowEdge[] {
  const edges: WorkflowEdge[] = []
  for (const n of nodes) {
    if (n.type === 'logic') {
      if (n.trueTargetId) {
        edges.push({ id: `e_${n.id}_t`, from: n.id, to: n.trueTargetId, label: 'TRUE' })
      }
      if (n.falseTargetId) {
        edges.push({ id: `e_${n.id}_f`, from: n.id, to: n.falseTargetId, label: 'FALSE' })
      }
    } else if (n.type === 'loop') {
      if (n.loopBodyTargetId) {
        edges.push({
          id: `e_${n.id}_body`,
          from: n.id,
          to: n.loopBodyTargetId,
          label: `LOOP ×${n.maxIterations || 2}`
        })
      }
      if (n.loopExitTargetId) {
        edges.push({ id: `e_${n.id}_exit`, from: n.id, to: n.loopExitTargetId, label: 'DONE' })
      }
    } else if (n.nextNodeId) {
      edges.push({
        id: `e_${n.id}_next`,
        from: n.id,
        to: n.nextNodeId,
        label: n.type === 'jump' ? 'JUMP' : undefined
      })
    }
  }
  return edges
}

/**
 * Dry-run simulator for testing a workflow graph's execution path (linear, logic gates, loops, jumps).
 */
export function simulateWorkflowGraph(
  nodes: WorkflowNode[],
  evalInput: WorkflowEvalInput,
  maxSteps = 40
): Array<{ nodeId: string; title: string; type: WorkflowNode['type']; note: string }> {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const start = nodes.find((n) => n.type === 'start') || nodes[0]
  if (!start) return []

  const trace: Array<{ nodeId: string; title: string; type: WorkflowNode['type']; note: string }> = []
  const loopCounts = new Map<string, number>()
  let current: WorkflowNode | undefined = start
  let guard = 0

  while (current && guard < maxSteps) {
    guard++
    if (current.type === 'end') {
      trace.push({ nodeId: current.id, title: current.title, type: current.type, note: 'Completed' })
      break
    }
    if (current.type === 'logic') {
      const gate = current.gate || 'AND'
      const passed = evaluateWorkflowLogicGate(gate, current.conditions || [], evalInput)
      trace.push({
        nodeId: current.id,
        title: current.title,
        type: current.type,
        note: `${gate} => ${passed ? 'TRUE' : 'FALSE'}`
      })
      const nextId: string | undefined = passed ? current.trueTargetId : current.falseTargetId
      current = nextId ? byId.get(nextId) : undefined
      continue
    }
    if (current.type === 'loop') {
      const maxIter = Math.max(1, Math.min(20, current.maxIterations ?? 2))
      const used = loopCounts.get(current.id) || 0
      if (used < maxIter && current.loopBodyTargetId) {
        loopCounts.set(current.id, used + 1)
        trace.push({
          nodeId: current.id,
          title: current.title,
          type: current.type,
          note: `Iteration ${used + 1}/${maxIter}`
        })
        current = byId.get(current.loopBodyTargetId)
      } else {
        trace.push({
          nodeId: current.id,
          title: current.title,
          type: current.type,
          note: `Loop finished (${used}/${maxIter})`
        })
        current = current.loopExitTargetId ? byId.get(current.loopExitTargetId) : undefined
      }
      continue
    }
    trace.push({
      nodeId: current.id,
      title: current.title,
      type: current.type,
      note:
        current.type === 'step'
          ? (current.promptTemplate || '').slice(0, 80)
          : current.type === 'jump'
            ? `Jump -> ${current.nextNodeId || 'end'}`
            : 'Start'
    })
    current = current.nextNodeId ? byId.get(current.nextNodeId) : undefined
  }

  return trace
}

/**
 * Compile a WorkflowTemplate (either node graph or linear steps) into clear, executable prompt instructions.
 */
export function compileWorkflowToPrompt(tpl: WorkflowTemplate): string {
  if (!tpl.nodes?.length) {
    const stepsText = (tpl.steps || [])
      .map((s, idx) => `${idx + 1}. [${s.role}] ${s.title}: ${s.promptTemplate}`)
      .join('\n')
    return `[Workflow: ${tpl.name}]\n${tpl.systemPrompt}\n\nSteps:\n${stepsText}`
  }

  // Different subgraphs and pasted copies can contain identically named nodes.
  const titles = new Set<string>()
  const nodes = tpl.nodes.map((node) => {
    const name = node.title || node.type
    let title = name
    let i = 1
    while (titles.has(title)) title = name + ' #' + ++i
    titles.add(title)
    return title === node.title ? node : { ...node, title }
  })
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const lines: string[] = [`[Workflow: ${tpl.name}]`]
  if (tpl.systemPrompt?.trim()) lines.push(tpl.systemPrompt.trim())
  lines.push('\nExecution Graph:')

  for (const n of nodes) {
    if (n.type === 'start') {
      const next = n.nextNodeId ? byId.get(n.nextNodeId)?.title || n.nextNodeId : 'END'
      lines.push(`- [START] ${n.title} -> ${next}`)
    } else if (n.type === 'step') {
      const next = n.nextNodeId ? byId.get(n.nextNodeId)?.title || n.nextNodeId : 'END'
      lines.push(
        `- [STEP "${n.title}"${n.role ? ` (${n.role})` : ''}]: ${n.promptTemplate || ''} -> Next: ${next}`
      )
    } else if (n.type === 'logic') {
      const conditions = (n.conditions || [])
        .map((c) =>
          c.kind === 'output_success'
            ? 'output_success'
            : c.kind === 'has_image'
              ? 'has_image'
              : `image_count >= ${c.minImageCount ?? 1}`
        )
      const condDesc = n.gate === 'NOT' ? 'NOT (' + conditions.join(' AND ') + ')' : conditions.join(' ' + (n.gate || 'AND') + ' ')
      const tTitle = n.trueTargetId ? byId.get(n.trueTargetId)?.title || n.trueTargetId : 'END'
      const fTitle = n.falseTargetId ? byId.get(n.falseTargetId)?.title || n.falseTargetId : 'END'
      lines.push(
        `- [LOGIC ${n.gate || 'AND'} "${n.title}"]: IF (${conditions.length ? condDesc : n.gate === 'NOT' ? 'true' : 'false'}) THEN -> "${tTitle}" ELSE -> "${fTitle}"`
      )
    } else if (n.type === 'loop') {
      const bodyTitle = n.loopBodyTargetId
        ? byId.get(n.loopBodyTargetId)?.title || n.loopBodyTargetId
        : 'END'
      const exitTitle = n.loopExitTargetId
        ? byId.get(n.loopExitTargetId)?.title || n.loopExitTargetId
        : 'END'
      lines.push(
        `- [LOOP "${n.title}"]: Repeat up to ${n.maxIterations || 2}x -> "${bodyTitle}", then exit -> "${exitTitle}"`
      )
    } else if (n.type === 'jump') {
      const next = n.nextNodeId ? byId.get(n.nextNodeId)?.title || n.nextNodeId : 'END'
      lines.push(`- [JUMP "${n.title}"] -> "${next}"`)
    } else if (n.type === 'end') {
      lines.push(`- [END] ${n.title}`)
    }
  }

  return lines.join('\n')
}
