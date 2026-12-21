import type { LucideIcon } from 'lucide-react'
import { Boxes, CornerDownRight, Flag, GitBranch, Play, Repeat, TextQuote } from 'lucide-react'
import type { WorkflowNode, WorkflowNodeType } from '@shared/types'
import type { GraphCard, TargetField } from '@shared/workflow-graph'

export const nodeTypes: WorkflowNodeType[] = ['start', 'step', 'logic', 'loop', 'jump', 'end']

export const nodeStyles = {
  start: { icon: Play, zh: '开始', en: 'Start' },
  step: { icon: TextQuote, zh: '提示词', en: 'Prompt' },
  logic: { icon: GitBranch, zh: '逻辑门', en: 'Logic' },
  loop: { icon: Repeat, zh: '循环', en: 'Loop' },
  jump: { icon: CornerDownRight, zh: '跳转', en: 'Jump' },
  end: { icon: Flag, zh: '结束', en: 'End' },
  subgraph: { icon: Boxes, zh: '子图', en: 'Subgraph' }
}

export const outletLabel = (field: TargetField, zh: boolean) => ({
  nextNodeId: zh ? '下一步' : 'Next',
  trueTargetId: zh ? '成立' : 'True',
  falseTargetId: zh ? '不成立' : 'False',
  loopBodyTargetId: zh ? '循环体' : 'Repeat',
  loopExitTargetId: zh ? '完成' : 'Done'
})[field]

export function nodeSummary(node: WorkflowNode, zh: boolean) {
  if (node.type === 'step') return node.promptTemplate || node.role || (zh ? '填写步骤提示词' : 'Write a prompt')
  if (node.type === 'loop') return zh ? `最多 ${node.maxIterations ?? 2} 次` : `Up to ${node.maxIterations ?? 2} iterations`
  if (node.type === 'logic') {
    const count = node.conditions?.length ?? 0
    return `${node.gate ?? 'AND'} · ${count} ${zh ? '个条件' : count === 1 ? 'condition' : 'conditions'}`
  }
  if (node.type === 'start') return zh ? '工作流入口' : 'Workflow entry'
  if (node.type === 'jump') return zh ? '转到指定步骤' : 'Jump to target'
  return zh ? '完成工作流' : 'Finish workflow'
}

export const cardWidth = 232
export const portY = (index: number) => 94 + index * 32
export const cardHeight = (card: GraphCard) => 88 + 32 * Math.max(1, card.inputs.length, card.outputs.length)

export function Tool({ icon: Icon, label, shortcut, active, disabled, onClick, text }: {
  icon: LucideIcon
  label: string
  shortcut?: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  text?: boolean
}) {
  return (
    <button
      type="button"
      className={text ? 'md-button md-compact' : 'md-icon-button md-compact'}
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={18} aria-hidden />
      {text && <span>{label}</span>}
    </button>
  )
}
