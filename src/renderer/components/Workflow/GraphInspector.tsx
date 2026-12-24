import { useState } from 'react'
import { ArrowUpRight, Boxes, Plus, Ungroup, X } from 'lucide-react'
import type { ControlMode, WorkflowConditionKind, WorkflowLogicGate, WorkflowNode } from '@shared/types'
import { outputFields, type GraphDocument, type GraphItem } from '@shared/workflow-graph'
import { simulateWorkflowGraph } from '@shared/workflow-engine'
import { MenuSelect } from '../ui/MenuSelect'
import { controlModeOptions } from '../ui/controlModeOptions'
import { Tool, nodeStyles, outletLabel } from './graph-ui'

interface InspectorProps {
  doc: GraphDocument
  zh: boolean
  selection: string[]
  onChange: (doc: GraphDocument) => void
  onOpen: (id: string) => void
  onGroup: () => void
  onUngroup: () => void
}

export function GraphInspector({ doc, zh, selection, onChange, onOpen, onGroup, onUngroup }: InspectorProps) {
  const selected = [...doc.nodes, ...doc.subgraphs].find((n) => n.id === selection[0])
  function field(label: string, value: string, change: (text: string) => void, lines = 1) {
    const props = { className: 'md-field', value, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(e.target.value) }
    return (
      <label className="wf-field">
        {label}
        {lines > 1 ? <textarea rows={lines} {...props} /> : <input type="text" {...props} />}
      </label>
    )
  }
  if (!selected) {
    const label = zh ? '权限档位' : 'Control mode'
    return (
      <>
        <div className="wf-field">
          {label}
          <MenuSelect
            label={label} value={doc.controlMode === 'fill_prompt' ? (zh ? '帮我填写' : 'Fill Prompt') : doc.controlMode}
            onChange={(value) => onChange({ ...doc, controlMode: value as ControlMode })}
            options={controlModeOptions(zh ? 'zh_CN' : 'en_US')}
          />
        </div>
        {field(zh ? '分类' : 'Category', doc.category, (category) => onChange({ ...doc, category }))}
        {field(zh ? '描述' : 'Description', doc.description, (description) => onChange({ ...doc, description }), 3)}
        {field(zh ? '系统提示词' : 'System prompt', doc.systemPrompt, (systemPrompt) => onChange({ ...doc, systemPrompt }), 5)}
      </>
    )
  }
  if (selection.length > 1) {
    return (
      <>
        <p>{zh ? `已选择 ${selection.length} 项` : `${selection.length} items selected`}</p>
        <Tool text icon={Boxes} label={zh ? '封装为子图' : 'Create subgraph'} onClick={onGroup} />
      </>
    )
  }

  function update(item: GraphItem, change: Partial<WorkflowNode>) {
    const patch = <T extends GraphItem>(n: T): T => n.id === item.id ? { ...n, ...change } : n
    if (item.type === 'subgraph') onChange({ ...doc, subgraphs: doc.subgraphs.map(patch) })
    else onChange({ ...doc, nodes: doc.nodes.map(patch) })
  }
  const title = field(zh ? '名称' : 'Name', selected.title, (text) => update(selected, { title: text }))
  if (selected.type === 'subgraph') {
    return (
      <>
        {title}
        <Tool text icon={ArrowUpRight} label={zh ? '进入子图' : 'Enter subgraph'} onClick={() => onOpen(selected.id)} />
        <Tool text icon={Ungroup} label={zh ? '解散子图' : 'Unpack subgraph'} onClick={onUngroup} />
      </>
    )
  }

  const conditions = selected.conditions ?? []
  const edit = (change: Partial<WorkflowNode>) => update(selected, change)
  const groupTitles = new Map(doc.subgraphs.map((g) => [g.id, g.title]))
  const targets = doc.nodes.filter((n) => n.id !== selected.id && n.type !== 'start').map((n) => ({
    value: n.id,
    label: n.title,
    detail: [n.parentId && groupTitles.get(n.parentId), nodeStyles[n.type][zh ? 'zh' : 'en']].filter(Boolean).join(' · ')
  }))

  return (
    <>
      {title}
      {selected.type === 'step' && (
        <>
          {field(zh ? '角色' : 'Role', selected.role ?? '', (role) => edit({ role }))}
          {field(zh ? '步骤提示词' : 'Prompt', selected.promptTemplate ?? '', (promptTemplate) => edit({ promptTemplate }), 6)}
        </>
      )}
      {selected.type === 'loop' && (
        <label className="wf-field">
          {zh ? '最大循环次数' : 'Maximum iterations'}
          <input className="md-field" type="number" min={1} max={20} value={selected.maxIterations ?? 2}
            onChange={(e) => edit({ maxIterations: Math.min(20, Math.max(1, Math.floor(Number(e.target.value)))) })} />
        </label>
      )}
      {selected.type === 'logic' && (
        <>
          <div className="md-segmented md-compact" role="group" aria-label={zh ? '逻辑运算' : 'Logic gate'}>
            {(['AND', 'OR', 'NOT', 'XOR'] as WorkflowLogicGate[]).map((gate) => (
              <button type="button" className="min-w-0 flex-1 !px-1" key={gate} aria-pressed={gate === (selected.gate ?? 'AND')} onClick={() => edit({ gate })}>
                {gate}
              </button>
            ))}
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <span>{zh ? '判断条件' : 'Conditions'}</span>
              <Tool
                icon={Plus} label={zh ? '添加条件' : 'Add condition'}
                onClick={() => edit({ conditions: [...conditions, { id: crypto.randomUUID(), kind: 'output_success' }] })}
              />
            </div>
            {conditions.map((condition, index) => {
              const change = (values: Partial<typeof condition>) => edit({
                conditions: conditions.map((c) => c === condition ? { ...c, ...values } : c)
              })
              return (
                <div key={condition.id} className="mb-2">
                  <div className="flex gap-1 items-center">
                    <MenuSelect
                      label={zh ? `条件 ${index + 1}` : `Condition ${index + 1}`}
                      value={condition.kind}
                      options={[
                        { value: 'output_success', label: zh ? '输出成功' : 'Output successful' },
                        { value: 'has_image', label: zh ? '含图像' : 'Contains an image' },
                        { value: 'image_count_enough', label: zh ? '图像数量达标' : 'Image count reached' }
                      ]}
                      onChange={(kind) => change({ kind: kind as WorkflowConditionKind })}
                    />
                    <Tool
                      icon={X} label={zh ? '移除条件' : 'Remove condition'}
                      onClick={() => edit({ conditions: conditions.filter((c) => c !== condition) })}
                    />
                  </div>
                  {condition.kind === 'image_count_enough' && (
                    <label className="wf-field mt-1.5">
                      {zh ? '最少图像数量' : 'Minimum image count'}
                      <input className="md-field" type="number" min={1} value={condition.minImageCount ?? 1}
                        onChange={(e) => change({ minImageCount: Math.max(1, Math.floor(Number(e.target.value))) })} />
                    </label>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
      {outputFields(selected).map((key) => (
        <div className="wf-field" key={key}>
          {outletLabel(key, zh)}
          <MenuSelect
            value={selected[key] ?? ''}
            label={outletLabel(key, zh)}
            options={[{ value: '', label: zh ? '未连接' : 'Not connected' }, ...targets]}
            onChange={(value) => edit({ [key]: value || undefined })}
          />
        </div>
      ))}
    </>
  )
}

export function Simulation({ doc, zh }: { doc: GraphDocument; zh: boolean }) {
  const [outputSuccess, setSuccess] = useState(true)
  const [hasImage, setImage] = useState(true)
  const [imageCount, setCount] = useState(1)
  const trace = simulateWorkflowGraph(doc.nodes, { outputSuccess, hasImage, imageCount })
  return (
    <>
      <label className="flex items-center gap-3 min-h-8 cursor-pointer">
        <input type="checkbox" checked={outputSuccess} onChange={(e) => setSuccess(e.target.checked)} />
        {zh ? '输出成功' : 'Output successful'}
      </label>
      <label className="flex items-center gap-3 min-h-8 cursor-pointer">
        <input type="checkbox" checked={hasImage} onChange={(e) => {
          setImage(e.target.checked)
          setCount(e.target.checked ? 1 : 0)
        }} />
        {zh ? '含图像' : 'Contains an image'}
      </label>
      <label className="wf-field">
        {zh ? '图像数量' : 'Image count'}
        <input className="md-field" type="number" min={0} value={imageCount} onChange={(e) => {
          const count = Math.max(0, Math.floor(Number(e.target.value)))
          setCount(count)
          setImage(count > 0)
        }} />
      </label>
      <div className="border-t border-ag-border pt-3">
        {zh ? '模拟路径' : 'Simulated path'}
        <ol className="mt-2 space-y-1 list-decimal pl-6">
          {trace.map((step, index) => (
            <li className="text-ag-text" key={index}>
              {step.title}
              <span className="block text-ag-secondary text-xs">{step.note}</span>
            </li>
          ))}
        </ol>
      </div>
    </>
  )
}
