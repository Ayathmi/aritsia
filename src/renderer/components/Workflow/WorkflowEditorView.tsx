import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Save,
  Plus,
  Trash2,
  Play,
  GitBranch,
  Repeat,
  CornerDownRight,
  Flag,
  MessageSquarePlus,
  CheckCircle2,
  Download,
  Upload
} from 'lucide-react'
import type {
  ControlMode,
  WorkflowConditionItem,
  WorkflowConditionKind,
  WorkflowLogicGate,
  WorkflowNode,
  WorkflowNodeType,
  WorkflowTemplate
} from '@shared/types'
import {
  BUILTIN_WORKFLOW_TEMPLATES,
  deriveWorkflowEdges,
  simulateWorkflowGraph
} from '@shared/workflow-engine'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { useAndroidPhoneLayout } from '../../utils/android-layout'

const NODE_W = 210
const NODE_H = 88

interface CanvasPoint {
  x: number
  y: number
}

function defaultNewWorkflow(): WorkflowTemplate {
  const now = Date.now()
  return {
    id: `wf_${now}_${Math.random().toString(36).slice(2, 5)}`,
    name: '新工作流',
    description: '',
    category: 'Custom',
    controlMode: 'accelerate',
    systemPrompt: '',
    steps: [],
    nodes: [
      { id: 'n_start', type: 'start', title: '开始', x: 40, y: 140, nextNodeId: 'n_step1' },
      {
        id: 'n_step1',
        type: 'step',
        title: '步骤 1',
        role: 'Artist',
        promptTemplate: '请根据当前素材生成初版结果',
        x: 300,
        y: 140,
        nextNodeId: 'n_logic1'
      },
      {
        id: 'n_logic1',
        type: 'logic',
        title: '输出检查',
        gate: 'AND',
        conditions: [
          { id: 'c_1', kind: 'output_success' },
          { id: 'c_2', kind: 'has_image' }
        ],
        trueTargetId: 'n_end',
        falseTargetId: 'n_step1',
        x: 560,
        y: 140
      },
      { id: 'n_end', type: 'end', title: '结束', x: 830, y: 140 }
    ],
    createdAt: now,
    updatedAt: now
  }
}

const NODE_TYPE_STYLES: Record<WorkflowNodeType, { badge: string; border: string; labelZh: string; labelEn: string }> = {
  start: { badge: 'bg-emerald-500/20 text-ag-success', border: 'border-emerald-400/40', labelZh: '开始', labelEn: 'Start' },
  step: { badge: 'bg-sky-500/20 text-ag-accent', border: 'border-sky-400/40', labelZh: '提示词步骤', labelEn: 'Prompt Step' },
  logic: { badge: 'bg-amber-500/20 text-ag-warn', border: 'border-amber-400/40', labelZh: '逻辑门', labelEn: 'Logic Gate' },
  loop: { badge: 'bg-purple-500/20 text-ag-accentStrong', border: 'border-purple-400/40', labelZh: '次数循环', labelEn: 'Loop' },
  jump: { badge: 'bg-cyan-500/20 text-ag-accentStrong', border: 'border-cyan-400/40', labelZh: '跳转', labelEn: 'Jump' },
  end: { badge: 'bg-ag-active text-ag-secondary', border: 'border-ag-borderStrong', labelZh: '结束', labelEn: 'End' }
}

/**
 * Items 6 & 7: Fullscreen visual workflow node editor supporting linear steps,
 * per-step prompt injection, Logic Gates (AND/OR/NOT/XOR) with output_success /
 * has_image / image_count_enough checks, count loops, jumps, and live simulation.
 */
export const WorkflowEditorView: React.FC = () => {
  const settings = useAppStore((s) => s.settings)!
  const editingWorkflowId = useAppStore((s) => s.editingWorkflowId)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const closeWorkflowEditor = useAppStore((s) => s.closeWorkflowEditor)
  const showToast = useAppStore((s) => s.showToast)
  const locale = settings.locale
  const isAndroid = window.aritsia.platform === 'android'
  const isAndroidPhone = useAndroidPhoneLayout()

  const savedWorkflows = settings.workflowTemplates || []

  const initialWf = useMemo<WorkflowTemplate>(() => {
    if (editingWorkflowId) {
      const found =
        savedWorkflows.find((w) => w.id === editingWorkflowId) ||
        BUILTIN_WORKFLOW_TEMPLATES.find((w) => w.id === editingWorkflowId)
      if (found) {
        const cloned = structuredClone(found)
        if (!cloned.nodes || cloned.nodes.length === 0) {
          cloned.nodes = defaultNewWorkflow().nodes
        }
        return cloned
      }
    }
    return defaultNewWorkflow()
  }, [editingWorkflowId])

  const [wf, setWf] = useState<WorkflowTemplate>(initialWf)
  const [selectedNodeId, setSelectedNodeId] = useState<string>(initialWf.nodes?.[1]?.id || initialWf.nodes?.[0]?.id || '')
  const [simSuccess, setSimSuccess] = useState(true)
  const [simHasImage, setSimHasImage] = useState(true)
  const [simImgCount, setSimImgCount] = useState(1)
  const [simResult, setSimResult] = useState<
    Array<{ nodeId: string; title: string; type: WorkflowNodeType; note: string }> | null
  >(null)

  const dragRef = useRef<{ node: WorkflowNode; pointerId: number; start: CanvasPoint } | null>(null)
  const touchesRef = useRef(new Map<number, CanvasPoint>())
  const panAnchorRef = useRef<{ center: CanvasPoint; scroll: CanvasPoint } | null>(null)
  const panGestureRef = useRef(false)

  useEffect(() => {
    setWf(initialWf)
    setSelectedNodeId(initialWf.nodes?.[1]?.id || initialWf.nodes?.[0]?.id || '')
    setSimResult(null)
  }, [initialWf])

  useAndroidBackHandler(true, () => {
    closeWorkflowEditor()
    return true
  })

  useEffect(() => {
    if (isAndroidPhone) closeWorkflowEditor()
  }, [isAndroidPhone, closeWorkflowEditor])

  const nodes = wf.nodes || []
  const edges = useMemo(() => deriveWorkflowEdges(nodes), [nodes])
  const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null

  const updateNode = (id: string, updater: (n: WorkflowNode) => WorkflowNode) => {
    setWf((prev) => ({
      ...prev,
      nodes: (prev.nodes || []).map((n) => (n.id === id ? updater(n) : n))
    }))
  }

  const addNode = (type: WorkflowNodeType) => {
    const id = `n_${type}_${Date.now().toString(36)}`
    const maxX = nodes.reduce((m, n) => Math.max(m, n.x), 40)
    const base: WorkflowNode = {
      id,
      type,
      title:
        locale === 'zh_CN'
          ? `${NODE_TYPE_STYLES[type].labelZh} ${nodes.length}`
          : `${NODE_TYPE_STYLES[type].labelEn} ${nodes.length}`,
      x: Math.min(1100, maxX + 120),
      y: 120 + (nodes.length % 3) * 115,
      ...(type === 'step' ? { role: 'Artist', promptTemplate: '' } : {}),
      ...(type === 'logic'
        ? {
            gate: 'AND' as WorkflowLogicGate,
            conditions: [{ id: `c_${Date.now()}`, kind: 'output_success' as WorkflowConditionKind }]
          }
        : {}),
      ...(type === 'loop' ? { maxIterations: 2 } : {})
    }
    setWf((prev) => ({ ...prev, nodes: [...(prev.nodes || []), base] }))
    setSelectedNodeId(id)
  }

  const deleteNode = (id: string) => {
    setWf((prev) => ({
      ...prev,
      nodes: (prev.nodes || [])
        .filter((n) => n.id !== id)
        .map((n) => ({
          ...n,
          nextNodeId: n.nextNodeId === id ? undefined : n.nextNodeId,
          trueTargetId: n.trueTargetId === id ? undefined : n.trueTargetId,
          falseTargetId: n.falseTargetId === id ? undefined : n.falseTargetId,
          loopBodyTargetId: n.loopBodyTargetId === id ? undefined : n.loopBodyTargetId,
          loopExitTargetId: n.loopExitTargetId === id ? undefined : n.loopExitTargetId
        }))
    }))
    if (selectedNodeId === id) setSelectedNodeId('')
  }

  const handleSave = async () => {
    if (!wf.name.trim()) {
      showToast(locale === 'zh_CN' ? '请填写工作流名称' : 'Please enter a workflow name')
      return
    }
    const derivedSteps = nodes
      .filter((n) => n.type === 'step')
      .map((n) => ({
        id: n.id,
        title: n.title,
        role: n.role || 'Artist',
        promptTemplate: n.promptTemplate || ''
      }))
    const finalWf: WorkflowTemplate = {
      ...wf,
      name: wf.name.trim(),
      steps: derivedSteps,
      edges,
      updatedAt: Date.now()
    }
    const existingIdx = savedWorkflows.findIndex((w) => w.id === finalWf.id)
    const nextList =
      existingIdx >= 0
        ? savedWorkflows.map((w, i) => (i === existingIdx ? finalWf : w))
        : [finalWf, ...savedWorkflows]
    await updateSettings({ workflowTemplates: nextList })
    showToast(locale === 'zh_CN' ? `已保存工作流：${finalWf.name}` : `Saved workflow: ${finalWf.name}`)
    closeWorkflowEditor()
  }

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ ...wf, edges }, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${wf.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'workflow'}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '')) as WorkflowTemplate
        if (!parsed || typeof parsed.name !== 'string') throw new Error('Invalid workflow JSON')
        setWf({
          ...parsed,
          id: wf.id,
          nodes: Array.isArray(parsed.nodes) && parsed.nodes.length > 0 ? parsed.nodes : defaultNewWorkflow().nodes,
          updatedAt: Date.now()
        })
        showToast(locale === 'zh_CN' ? '已导入工作流节点图' : 'Imported workflow graph')
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const canvasW = Math.max(1240, nodes.reduce((m, n) => Math.max(m, n.x + NODE_W + 140), 1240))
  const canvasH = Math.max(640, nodes.reduce((m, n) => Math.max(m, n.y + NODE_H + 140), 640))

  const getTouchCenter = (): CanvasPoint | null => {
    const [first, second] = touchesRef.current.values()
    if (!first || !second) return null
    return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
  }

  const anchorPan = (canvas: HTMLDivElement) => {
    const center = getTouchCenter()
    panAnchorRef.current = center
      ? { center, scroll: { x: canvas.scrollLeft, y: canvas.scrollTop } }
      : null
  }

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const canvas = e.currentTarget
    const target = e.target as Element
    const isButton = Boolean(target.closest('button'))
    const point = { x: e.clientX, y: e.clientY }
    const isTouch = isAndroid && e.pointerType === 'touch'

    if (isTouch) {
      const touches = touchesRef.current
      touches.set(e.pointerId, point)
      if (touches.size >= 2) {
        dragRef.current = null
        panGestureRef.current = true
        anchorPan(canvas)
        for (const pointerId of touches.keys()) canvas.setPointerCapture(pointerId)
      }
      if (panGestureRef.current) return
    }

    if (isButton) return
    const nodeId = target.closest('[data-workflow-node]')?.getAttribute('data-workflow-node')
    const node = nodes.find((candidate) => candidate.id === nodeId)
    if (node) {
      setSelectedNodeId(node.id)
      dragRef.current = { node, pointerId: e.pointerId, start: point }
    }
    if (node || isTouch) canvas.setPointerCapture(e.pointerId)
  }

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (touchesRef.current.has(e.pointerId)) {
      touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (panGestureRef.current) {
        const center = getTouchCenter()
        const anchor = panAnchorRef.current
        if (center && anchor) {
          e.currentTarget.scrollLeft = anchor.scroll.x + anchor.center.x - center.x
          e.currentTarget.scrollTop = anchor.scroll.y + anchor.center.y - center.y
        }
        return
      }
    }

    const drag = dragRef.current
    if (drag?.pointerId !== e.pointerId) return
    const x = Math.max(16, Math.round(drag.node.x + e.clientX - drag.start.x))
    const y = Math.max(16, Math.round(drag.node.y + e.clientY - drag.start.y))
    updateNode(drag.node.id, (node) => ({ ...node, x, y }))
  }

  const handleCanvasPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null
    if (touchesRef.current.delete(e.pointerId)) {
      anchorPan(e.currentTarget)
      if (touchesRef.current.size === 0) panGestureRef.current = false
    }
  }

  if (isAndroidPhone) return null

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-ag-sidebar p-2 pt-0.5 overflow-hidden">
      <div className="flex-1 flex flex-col min-w-0 min-h-0 rounded-[16px] bg-ag-bg border border-ag-border overflow-hidden">
        {/* Top Bar */}
        <header className="px-3.5 py-2.5 border-b border-ag-border bg-ag-surface flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <button
              type="button"
              onClick={closeWorkflowEditor}
              className="h-8 px-2.5 rounded-lg bg-ag-hover hover:bg-ag-active text-[12.5px] text-ag-text flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '返回' : 'Back'}</span>
            </button>
            <input
              type="text"
              value={wf.name}
              onChange={(e) => setWf((prev) => ({ ...prev, name: e.target.value }))}
              className="px-2.5 py-1 rounded-lg bg-ag-elevated border border-ag-borderStrong text-[13.5px] font-medium text-ag-text min-w-[160px]"
            />
            <select
              value={wf.controlMode}
              onChange={(e) => setWf((prev) => ({ ...prev, controlMode: e.target.value as ControlMode }))}
              className="h-8 px-2.5 rounded-lg bg-ag-elevated border border-ag-borderStrong text-[12px] text-ag-text"
            >
              <option value="read_only">{locale === 'zh_CN' ? '模式：只读' : 'Mode: Read Only'}</option>
              <option value="fill_prompt">{locale === 'zh_CN' ? '模式：帮我填写' : 'Mode: Fill Prompt'}</option>
              <option value="auto_generate">{locale === 'zh_CN' ? '模式：自动生成' : 'Mode: Auto Generate'}</option>
              <option value="accelerate">{locale === 'zh_CN' ? '模式：加速模式' : 'Mode: Accelerate'}</option>
              <option value="unrestricted">{locale === 'zh_CN' ? '模式：解除限制' : 'Mode: Unrestricted'}</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <label className="h-8 px-2.5 rounded-lg bg-ag-hover hover:bg-ag-active text-[12px] text-ag-secondary hover:text-ag-text flex items-center gap-1 cursor-pointer">
              <Download className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '导入 JSON' : 'Import'}</span>
              <input type="file" accept=".json" onChange={handleImportJson} className="hidden" />
            </label>
            <button
              type="button"
              onClick={handleExportJson}
              className="h-8 px-2.5 rounded-lg bg-ag-hover hover:bg-ag-active text-[12px] text-ag-secondary hover:text-ag-text flex items-center gap-1"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '导出 JSON' : 'Export'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              className="h-8 px-4 rounded-full bg-ag-text text-ag-bg font-medium text-[12.5px] hover:bg-ag-text/90 flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '保存工作流' : 'Save Workflow'}</span>
            </button>
          </div>
        </header>

        {/* Add Node Toolbar */}
        <div className="px-3.5 py-2 border-b border-ag-border bg-ag-sidebar flex items-center gap-2 flex-wrap text-[12px] shrink-0">
          <span className="text-ag-muted">{locale === 'zh_CN' ? '添加节点：' : 'Add Node:'}</span>
          <button
            type="button"
            onClick={() => addNode('step')}
            className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-ag-accent flex items-center gap-1"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>{locale === 'zh_CN' ? '提示词步骤' : 'Prompt Step'}</span>
          </button>
          <button
            type="button"
            onClick={() => addNode('logic')}
            className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-ag-warn flex items-center gap-1"
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>{locale === 'zh_CN' ? '逻辑门 (与/或/非/异或)' : 'Logic Gate'}</span>
          </button>
          <button
            type="button"
            onClick={() => addNode('loop')}
            className="px-2.5 py-1 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-ag-accentStrong flex items-center gap-1"
          >
            <Repeat className="w-3.5 h-3.5" />
            <span>{locale === 'zh_CN' ? '次数循环' : 'Count Loop'}</span>
          </button>
          <button
            type="button"
            onClick={() => addNode('jump')}
            className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-ag-accentStrong flex items-center gap-1"
          >
            <CornerDownRight className="w-3.5 h-3.5" />
            <span>{locale === 'zh_CN' ? '跳转' : 'Jump'}</span>
          </button>
          <button
            type="button"
            onClick={() => addNode('end')}
            className="px-2.5 py-1 rounded-lg bg-ag-hover hover:bg-ag-active text-ag-text flex items-center gap-1"
          >
            <Flag className="w-3.5 h-3.5" />
            <span>{locale === 'zh_CN' ? '结束' : 'End'}</span>
          </button>
          {isAndroid && (
            <span className="text-ag-muted">
              {locale === 'zh_CN' ? '双指移动画布 · 单指拖动节点' : 'Pan with two fingers · Drag nodes with one'}
            </span>
          )}
        </div>

        {/* Main Workspace: Node Graph Canvas + Right Node Inspector */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Interactive Node Canvas */}
          <div
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerEnd}
            onPointerCancel={handleCanvasPointerEnd}
            className={`flex-1 min-w-0 min-h-0 overflow-auto bg-ag-bg relative select-none ${isAndroid ? 'touch-none overscroll-contain' : ''}`}
          >
            <div
              className="relative"
              style={{
                width: `${canvasW}px`,
                height: `${canvasH}px`,
                backgroundImage: 'radial-gradient(var(--ag-grid) 1px, transparent 1px)',
                backgroundSize: '24px 24px'
              }}
            >
              {/* SVG Edges */}
              <svg width={canvasW} height={canvasH} className="absolute inset-0 pointer-events-none">
                <defs>
                  <marker id="wf-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                    <path d="M0,0 L8,4 L0,8 Z" fill="var(--ag-plot-axis)" />
                  </marker>
                </defs>
                {edges.map((edge) => {
                  const src = nodes.find((n) => n.id === edge.from)
                  const dst = nodes.find((n) => n.id === edge.to)
                  if (!src || !dst) return null
                  const x1 = src.x + NODE_W
                  const y1 = src.y + NODE_H / 2
                  const x2 = dst.x
                  const y2 = dst.y + NODE_H / 2
                  const isBack = x2 <= x1
                  const dx = Math.max(60, Math.abs(x2 - x1) * 0.45)
                  const d = isBack
                    ? `M ${x1} ${y1} C ${x1 + 70} ${y1 + 95}, ${x2 - 70} ${y2 + 95}, ${x2} ${y2}`
                    : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
                  const midX = (x1 + x2) / 2
                  const midY = isBack ? Math.max(y1, y2) + 72 : (y1 + y2) / 2 - 8
                  const stroke =
                    edge.label === 'TRUE'
                      ? 'rgb(var(--ag-success-rgb))'
                      : edge.label === 'FALSE'
                        ? 'rgb(var(--ag-danger-rgb))'
                        : edge.label?.startsWith('LOOP')
                          ? 'rgb(var(--ag-accent-strong-rgb))'
                          : 'var(--ag-plot-axis)'
                  return (
                    <g key={edge.id}>
                      <path
                        d={d}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={2}
                        strokeDasharray={isBack ? '5 4' : undefined}
                        markerEnd="url(#wf-arrow)"
                      />
                      {edge.label && (
                        <text
                          x={midX}
                          y={midY}
                          fill={stroke}
                          fontSize="10.5"
                          fontWeight="600"
                          textAnchor="middle"
                        >
                          {edge.label}
                        </text>
                      )}
                    </g>
                  )
                })}
              </svg>

              {/* Draggable Nodes */}
              {nodes.map((node) => {
                const st = NODE_TYPE_STYLES[node.type]
                const isSel = node.id === selectedNodeId
                return (
                  <div
                    key={node.id}
                    data-workflow-node={node.id}
                    style={{ left: `${node.x}px`, top: `${node.y}px`, width: `${NODE_W}px`, minHeight: `${NODE_H}px` }}
                    className={`absolute rounded-xl bg-ag-elevated border p-2.5 cursor-grab active:cursor-grabbing shadow-panel transition ${
                      isSel ? 'ring-2 ring-ag-accent border-ag-accent' : st.border
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5 mb-1">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${st.badge}`}>
                        {locale === 'zh_CN' ? st.labelZh : st.labelEn}
                        {node.type === 'logic' && node.gate ? ` · ${node.gate}` : ''}
                        {node.type === 'loop' ? ` ×${node.maxIterations || 2}` : ''}
                      </span>
                      {node.type !== 'start' && (
                        <button
                          type="button"
                          onClick={() => deleteNode(node.id)}
                          className="p-0.5 text-ag-muted hover:text-ag-danger"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    <div className="text-[12.5px] font-medium text-ag-text truncate">{node.title}</div>
                    <div className="text-[11px] text-ag-muted truncate mt-0.5">
                      {node.type === 'step'
                        ? node.promptTemplate || (locale === 'zh_CN' ? '(点击右侧注入提示词)' : '(Edit prompt)')
                        : node.type === 'logic'
                          ? `${(node.conditions || []).length} ${locale === 'zh_CN' ? '条判断条件' : 'condition(s)'}`
                          : node.type === 'loop'
                            ? `${locale === 'zh_CN' ? '最多循环' : 'Max'} ${node.maxIterations || 2} ${locale === 'zh_CN' ? '次' : 'runs'}`
                            : node.type === 'jump'
                              ? `→ ${nodes.find((x) => x.id === node.nextNodeId)?.title || '—'}`
                              : node.id}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Right Inspector & Dry-Run Logic Simulator */}
          <div className="w-full max-h-[40%] lg:max-h-none lg:w-[360px] border-t lg:border-t-0 lg:border-l border-ag-border bg-ag-surface p-4 overflow-y-auto space-y-5 shrink-0">
            {/* Workflow Meta */}
            <div className="space-y-2">
              <div className="text-[12px] font-medium text-ag-secondary">
                {locale === 'zh_CN' ? '工作流简介与全局说明' : 'Workflow Description'}
              </div>
              <input
                type="text"
                value={wf.description}
                onChange={(e) => setWf((prev) => ({ ...prev, description: e.target.value }))}
                placeholder={locale === 'zh_CN' ? '简述此工作流用途...' : 'Workflow summary...'}
                className="w-full px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
              />
            </div>

            {/* Selected Node Editor */}
            {selectedNode ? (
              <div className="space-y-3 pt-3 border-t border-ag-border">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-medium text-ag-text">
                    {locale === 'zh_CN' ? '节点属性编辑' : 'Node Inspector'}
                  </span>
                  <span className="text-[11px] font-mono text-ag-muted">{selectedNode.type}</span>
                </div>

                <div>
                  <label className="block text-[11.5px] text-ag-secondary mb-1">
                    {locale === 'zh_CN' ? '节点名称' : 'Node Title'}
                  </label>
                  <input
                    type="text"
                    value={selectedNode.title}
                    onChange={(e) => updateNode(selectedNode.id, (n) => ({ ...n, title: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                  />
                </div>

                {selectedNode.type === 'step' && (
                  <>
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {locale === 'zh_CN' ? '步骤角色' : 'Step Role'}
                      </label>
                      <input
                        type="text"
                        value={selectedNode.role || ''}
                        onChange={(e) => updateNode(selectedNode.id, (n) => ({ ...n, role: e.target.value }))}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {locale === 'zh_CN' ? '本步骤注入的提示词' : 'Step Injected Prompt'}
                      </label>
                      <textarea
                        rows={4}
                        value={selectedNode.promptTemplate || ''}
                        onChange={(e) =>
                          updateNode(selectedNode.id, (n) => ({ ...n, promptTemplate: e.target.value }))
                        }
                        placeholder={
                          locale === 'zh_CN'
                            ? '输入此步骤专属的提示词指令...'
                            : 'Enter prompt injected at this step...'
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                      />
                    </div>
                  </>
                )}

                {(selectedNode.type === 'start' ||
                  selectedNode.type === 'step' ||
                  selectedNode.type === 'jump') && (
                  <div>
                    <label className="block text-[11.5px] text-ag-secondary mb-1">
                      {selectedNode.type === 'jump'
                        ? locale === 'zh_CN'
                          ? '跳转到目标节点'
                          : 'Jump Target Node'
                        : locale === 'zh_CN'
                          ? '下一步连接节点'
                          : 'Next Node'}
                    </label>
                    <select
                      value={selectedNode.nextNodeId || ''}
                      onChange={(e) =>
                        updateNode(selectedNode.id, (n) => ({
                          ...n,
                          nextNodeId: e.target.value || undefined
                        }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                    >
                      <option value="">{locale === 'zh_CN' ? '（无 / 结束）' : '(None / End)'}</option>
                      {nodes
                        .filter((n) => n.id !== selectedNode.id)
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.title} ({n.type})
                          </option>
                        ))}
                    </select>
                  </div>
                )}

                {selectedNode.type === 'logic' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {locale === 'zh_CN' ? '逻辑门类型' : 'Logic Gate'}
                      </label>
                      <div className="grid grid-cols-4 gap-1">
                        {(['AND', 'OR', 'NOT', 'XOR'] as WorkflowLogicGate[]).map((g) => (
                          <button
                            key={g}
                            type="button"
                            onClick={() => updateNode(selectedNode.id, (n) => ({ ...n, gate: g }))}
                            className={`py-1.5 rounded-lg text-[11.5px] font-medium border transition ${
                              (selectedNode.gate || 'AND') === g
                                ? 'bg-amber-500/25 border-amber-400/50 text-ag-warn'
                                : 'bg-ag-bg border-ag-border text-ag-secondary hover:text-ag-text'
                            }`}
                          >
                            {g === 'AND'
                              ? locale === 'zh_CN'
                                ? '与 AND'
                                : 'AND'
                              : g === 'OR'
                                ? locale === 'zh_CN'
                                  ? '或 OR'
                                  : 'OR'
                                : g === 'NOT'
                                  ? locale === 'zh_CN'
                                    ? '非 NOT'
                                    : 'NOT'
                                  : locale === 'zh_CN'
                                    ? '异或 XOR'
                                    : 'XOR'}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11.5px] text-ag-secondary">
                          {locale === 'zh_CN' ? '判断条件列表' : 'Conditions'}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              conditions: [
                                ...(n.conditions || []),
                                { id: `c_${Date.now()}`, kind: 'has_image' }
                              ]
                            }))
                          }
                          className="px-2 py-0.5 rounded bg-ag-hover hover:bg-ag-active text-[11px] text-ag-text flex items-center gap-1"
                        >
                          <Plus className="w-3 h-3" />
                          <span>{locale === 'zh_CN' ? '条件' : 'Add'}</span>
                        </button>
                      </div>

                      {(selectedNode.conditions || []).map((cond: WorkflowConditionItem) => (
                        <div key={cond.id} className="flex items-center gap-1.5">
                          <select
                            value={cond.kind}
                            onChange={(e) =>
                              updateNode(selectedNode.id, (n) => ({
                                ...n,
                                conditions: (n.conditions || []).map((c) =>
                                  c.id === cond.id
                                    ? {
                                        ...c,
                                        kind: e.target.value as WorkflowConditionKind,
                                        minImageCount:
                                          e.target.value === 'image_count_enough' ? c.minImageCount || 2 : undefined
                                      }
                                    : c
                                )
                              }))
                            }
                            className="flex-1 px-2 py-1 rounded-lg bg-ag-bg border border-ag-border text-[11.5px] text-ag-text"
                          >
                            <option value="output_success">
                              {locale === 'zh_CN' ? '输出是否成功' : 'Output succeeded'}
                            </option>
                            <option value="has_image">
                              {locale === 'zh_CN' ? '输出是否含有图像' : 'Output contains image'}
                            </option>
                            <option value="image_count_enough">
                              {locale === 'zh_CN' ? '输出图像数量达标 (>= N)' : 'Image count >= N'}
                            </option>
                          </select>
                          {cond.kind === 'image_count_enough' && (
                            <input
                              type="number"
                              min={1}
                              max={20}
                              value={cond.minImageCount ?? 2}
                              onChange={(e) =>
                                updateNode(selectedNode.id, (n) => ({
                                  ...n,
                                  conditions: (n.conditions || []).map((c) =>
                                    c.id === cond.id
                                      ? { ...c, minImageCount: Math.max(1, Number(e.target.value) || 1) }
                                      : c
                                  )
                                }))
                              }
                              className="w-14 px-2 py-1 rounded-lg bg-ag-bg border border-ag-border text-[11.5px] text-ag-text text-center"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              updateNode(selectedNode.id, (n) => ({
                                ...n,
                                conditions: (n.conditions || []).filter((c) => c.id !== cond.id)
                              }))
                            }
                            className="p-1 text-ag-muted hover:text-ag-danger"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-ag-success mb-1">
                          {locale === 'zh_CN' ? '成立 (TRUE) 跳转' : 'If TRUE'}
                        </label>
                        <select
                          value={selectedNode.trueTargetId || ''}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              trueTargetId: e.target.value || undefined
                            }))
                          }
                          className="w-full px-2 py-1 rounded-lg bg-ag-bg border border-ag-border text-[11.5px] text-ag-text"
                        >
                          <option value="">—</option>
                          {nodes
                            .filter((n) => n.id !== selectedNode.id)
                            .map((n) => (
                              <option key={n.id} value={n.id}>
                                {n.title}
                              </option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-rose-300 mb-1">
                          {locale === 'zh_CN' ? '不成立 (FALSE) 跳转' : 'If FALSE'}
                        </label>
                        <select
                          value={selectedNode.falseTargetId || ''}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              falseTargetId: e.target.value || undefined
                            }))
                          }
                          className="w-full px-2 py-1 rounded-lg bg-ag-bg border border-ag-border text-[11.5px] text-ag-text"
                        >
                          <option value="">—</option>
                          {nodes
                            .filter((n) => n.id !== selectedNode.id)
                            .map((n) => (
                              <option key={n.id} value={n.id}>
                                {n.title}
                              </option>
                            ))}
                        </select>
                      </div>
                    </div>
                  </div>
                )}

                {selectedNode.type === 'loop' && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-[11.5px] text-ag-secondary mb-1">
                        {locale === 'zh_CN' ? '最大循环次数' : 'Max Loop Iterations'}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={selectedNode.maxIterations ?? 2}
                        onChange={(e) =>
                          updateNode(selectedNode.id, (n) => ({
                            ...n,
                            maxIterations: Math.max(1, Math.min(20, Number(e.target.value) || 1))
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-ag-bg border border-ag-border text-[12px] text-ag-text"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-ag-accentStrong mb-1">
                        {locale === 'zh_CN' ? '循环体内执行节点' : 'Loop Body Target'}
                      </label>
                      <select
                        value={selectedNode.loopBodyTargetId || ''}
                        onChange={(e) =>
                          updateNode(selectedNode.id, (n) => ({
                            ...n,
                            loopBodyTargetId: e.target.value || undefined
                          }))
                        }
                        className="w-full px-2 py-1 rounded-lg bg-ag-bg border border-ag-border text-[11.5px] text-ag-text"
                      >
                        <option value="">—</option>
                        {nodes
                          .filter((n) => n.id !== selectedNode.id)
                          .map((n) => (
                            <option key={n.id} value={n.id}>
                              {n.title}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-ag-secondary mb-1">
                        {locale === 'zh_CN' ? '循环结束后跳转' : 'After Loop Exit Target'}
                      </label>
                      <select
                        value={selectedNode.loopExitTargetId || ''}
                        onChange={(e) =>
                          updateNode(selectedNode.id, (n) => ({
                            ...n,
                            loopExitTargetId: e.target.value || undefined
                          }))
                        }
                        className="w-full px-2 py-1 rounded-lg bg-ag-bg border border-ag-border text-[11.5px] text-ag-text"
                      >
                        <option value="">—</option>
                        {nodes
                          .filter((n) => n.id !== selectedNode.id)
                          .map((n) => (
                            <option key={n.id} value={n.id}>
                              {n.title}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-[12px] text-ag-muted py-6 text-center">
                {locale === 'zh_CN' ? '点击左侧画布中的节点进行配置' : 'Select a node on canvas to edit'}
              </div>
            )}

            {/* Logic Gate Dry Simulator */}
            <div className="pt-3 border-t border-ag-border space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-ag-text">
                  {locale === 'zh_CN' ? '逻辑与路径模拟验证' : 'Graph Logic Simulator'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSimResult(
                      simulateWorkflowGraph(nodes, {
                        outputSuccess: simSuccess,
                        hasImage: simHasImage,
                        imageCount: simImgCount
                      })
                    )
                  }
                  className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[11.5px] flex items-center gap-1"
                >
                  <Play className="w-3 h-3 fill-current" />
                  <span>{locale === 'zh_CN' ? '试跑' : 'Simulate'}</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-ag-secondary">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={simSuccess}
                    onChange={(e) => setSimSuccess(e.target.checked)}
                    className="accent-white"
                  />
                  <span>{locale === 'zh_CN' ? '输出成功' : 'Success'}</span>
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={simHasImage}
                    onChange={(e) => setSimHasImage(e.target.checked)}
                    className="accent-white"
                  />
                  <span>{locale === 'zh_CN' ? '含图像' : 'Has Img'}</span>
                </label>
                <label className="flex items-center gap-1">
                  <span>{locale === 'zh_CN' ? '图像数' : 'Imgs'}</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={simImgCount}
                    onChange={(e) => setSimImgCount(Math.max(0, Number(e.target.value) || 0))}
                    className="w-12 px-1.5 py-0.5 rounded bg-ag-bg border border-ag-border text-ag-text text-center"
                  />
                </label>
              </div>
              {simResult && (
                <div className="max-h-[140px] overflow-y-auto space-y-1 p-2 rounded-lg bg-ag-bg border border-ag-border text-[11px]">
                  {simResult.map((step, i) => (
                    <div key={`${step.nodeId}_${i}`} className="flex items-center gap-1.5 text-ag-secondary">
                      <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                      <span className="text-ag-text font-medium shrink-0">
                        {i + 1}. {step.title}
                      </span>
                      <span className="truncate text-ag-muted">{step.note}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
