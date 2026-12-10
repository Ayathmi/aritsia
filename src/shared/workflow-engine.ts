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
  const nodes = tpl.nodes && tpl.nodes.length > 0 ? tpl.nodes : null
  if (!nodes) {
    const stepsText = (tpl.steps || [])
      .map((s, idx) => `${idx + 1}. [${s.role}] ${s.title}: ${s.promptTemplate}`)
      .join('\n')
    return `[Workflow: ${tpl.name}]\n${tpl.systemPrompt}\n\nSteps:\n${stepsText}`
  }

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
      const condDesc = (n.conditions || [])
        .map((c) =>
          c.kind === 'output_success'
            ? 'output_success'
            : c.kind === 'has_image'
              ? 'has_image'
              : `image_count >= ${c.minImageCount ?? 1}`
        )
        .join(` ${n.gate || 'AND'} `)
      const tTitle = n.trueTargetId ? byId.get(n.trueTargetId)?.title || n.trueTargetId : 'END'
      const fTitle = n.falseTargetId ? byId.get(n.falseTargetId)?.title || n.falseTargetId : 'END'
      lines.push(
        `- [LOGIC ${n.gate || 'AND'} "${n.title}"]: IF (${condDesc || 'true'}) THEN -> "${tTitle}" ELSE -> "${fTitle}"`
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

export const BUILTIN_WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'wf_char_concept',
    name: '角色立绘闭环精修',
    description: '先拆解结构与构图要点，启动加速模式目标追踪，自动生图并校验输出图像后进入精修循环。',
    category: 'Character',
    controlMode: 'accelerate',
    systemPrompt:
      'Analyze silhouette, proportions, lighting, and costume materials, then iterate image generation until visual criteria are met.',
    steps: [
      {
        id: 'step_1',
        title: '视觉结构与配色分析',
        role: 'Art Director',
        promptTemplate: '请先分析当前附件的剪影、结构比例、材质层次与光影方向，列出 3 条优化目标。'
      },
      {
        id: 'step_2',
        title: '生成概念精修图',
        role: 'Concept Artist',
        promptTemplate: '根据优化目标生成高清角色立绘，保持原始配色与辨识度。'
      }
    ],
    nodes: [
      { id: 'n_start', type: 'start', title: '开始', x: 40, y: 120, nextNodeId: 'n_step1' },
      {
        id: 'n_step1',
        type: 'step',
        title: '视觉结构与配色分析',
        role: 'Art Director',
        promptTemplate: '请先分析当前附件的剪影、结构比例、材质层次与光影方向，列出 3 条优化目标。',
        x: 220,
        y: 120,
        nextNodeId: 'n_step2'
      },
      {
        id: 'n_step2',
        type: 'step',
        title: '生成概念精修图',
        role: 'Concept Artist',
        promptTemplate: '根据优化目标生成高清角色立绘，保持原始配色与辨识度。',
        x: 470,
        y: 120,
        nextNodeId: 'n_logic'
      },
      {
        id: 'n_logic',
        type: 'logic',
        title: '校验出图结果',
        gate: 'AND',
        conditions: [
          { id: 'c1', kind: 'output_success' },
          { id: 'c2', kind: 'has_image' }
        ],
        trueTargetId: 'n_end',
        falseTargetId: 'n_loop',
        x: 720,
        y: 120
      },
      {
        id: 'n_loop',
        type: 'loop',
        title: '自动重试循环',
        maxIterations: 2,
        loopBodyTargetId: 'n_step2',
        loopExitTargetId: 'n_end',
        x: 720,
        y: 280
      },
      { id: 'n_end', type: 'end', title: '完成交付', x: 980, y: 120 }
    ],
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'wf_ui_icons',
    name: '游戏道具 / UI 图标规范产线',
    description: '保持统一视角、材质质感与透明背景要求，校验出图数量后交付标准化游戏图标。',
    category: 'UI / Props',
    controlMode: 'auto_generate',
    systemPrompt:
      'Maintain uniform lighting, crisp silhouette, transparent PNG background, and consistent material rendering across every icon.',
    steps: [
      {
        id: 'step_1',
        title: '定义视觉规范并生成图标',
        role: 'UI Artist',
        promptTemplate: '统一图标光源（左上 45° 主光 + 右下冷色反光），按规范生成透明背景 PNG 图标。'
      }
    ],
    nodes: [
      { id: 'n_start', type: 'start', title: '开始', x: 40, y: 120, nextNodeId: 'n_step1' },
      {
        id: 'n_step1',
        type: 'step',
        title: '生成透明底图标资产',
        role: 'UI Artist',
        promptTemplate: '统一图标光源（左上 45° 主光 + 右下冷色反光），按规范生成透明背景 PNG 图标。',
        x: 240,
        y: 120,
        nextNodeId: 'n_logic'
      },
      {
        id: 'n_logic',
        type: 'logic',
        title: '数量达标检查',
        gate: 'AND',
        conditions: [
          { id: 'c1', kind: 'output_success' },
          { id: 'c2', kind: 'image_count_enough', minImageCount: 2 }
        ],
        trueTargetId: 'n_end',
        falseTargetId: 'n_step1',
        x: 520,
        y: 120
      },
      { id: 'n_end', type: 'end', title: '结束', x: 780, y: 120 }
    ],
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'wf_doc_to_art',
    name: '策划文档 → 美术提示词拆解',
    description: '读取附件策划案，提取关键设定并自动将完整生图提示词填入输入框等待确认。',
    category: 'Document',
    controlMode: 'fill_prompt',
    systemPrompt:
      'Extract character, environment, color, and mood requirements strictly from the attached design document with citations, then fill the image prompt.',
    steps: [
      {
        id: 'step_1',
        title: '解析策划文档关键设定',
        role: 'Lead Designer',
        promptTemplate: '请读取已附加文档的核心美术设定（人物/场景/配色/氛围），附带出处索引。'
      },
      {
        id: 'step_2',
        title: '填入首张概念图提示词',
        role: 'Prompt Engineer',
        promptTemplate: '将首张核心美术概念的完整提示词填入生图框等待人工审阅。'
      }
    ],
    nodes: [
      { id: 'n_start', type: 'start', title: '开始', x: 40, y: 120, nextNodeId: 'n_step1' },
      {
        id: 'n_step1',
        type: 'step',
        title: '解析策划文档',
        role: 'Lead Designer',
        promptTemplate: '请读取已附加文档的核心美术设定（人物/场景/配色/氛围），附带出处索引。',
        x: 230,
        y: 120,
        nextNodeId: 'n_step2'
      },
      {
        id: 'n_step2',
        type: 'step',
        title: '填入生图提示词',
        role: 'Prompt Engineer',
        promptTemplate: '将首张核心美术概念的完整提示词填入生图框等待人工审阅。',
        x: 490,
        y: 120,
        nextNodeId: 'n_end'
      },
      { id: 'n_end', type: 'end', title: '结束', x: 740, y: 120 }
    ],
    createdAt: 0,
    updatedAt: 0
  }
]
