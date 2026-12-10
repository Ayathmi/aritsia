import React, { useState } from 'react'
import { Workflow, Play, Download, Upload, Plus, Trash2, X } from 'lucide-react'
import type { ControlMode, WorkflowTemplate } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'

interface WorkflowTemplatesModalProps {
  open: boolean
  onClose: () => void
  onLaunchWorkflow: (template: WorkflowTemplate) => void
}

const BUILTIN_WORKFLOWS: WorkflowTemplate[] = [
  {
    id: 'wf_char_concept',
    name: '角色立绘闭环精修 (Concept → Critique → Refine)',
    description: '先拆解结构与构图要点，启动加速模式目标追踪，自动生图并进入人工圈注审阅。',
    category: 'Character',
    controlMode: 'accelerate',
    systemPrompt:
      'Step 1: Analyze silhouette, proportions, lighting, and costume materials. Step 2: Set an iteration goal with clear acceptance criteria. Step 3: Generate round 1 and await artist annotation feedback.',
    steps: [
      {
        id: 's1',
        title: '视觉结构与配色分析',
        role: 'Art Director',
        promptTemplate: '请先分析当前附件的剪影、结构比例、材质层次与光影方向，列出 3 条优化目标。'
      },
      {
        id: 's2',
        title: '制定迭代目标并首轮出图',
        role: 'Concept Artist',
        promptTemplate: '设定明确的 Iteration Goal 后，生成首轮高清概念图等待审阅。'
      }
    ],
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'wf_ui_icons',
    name: '游戏道具 / UI 图标统一规范批产',
    description: '保持统一视角、材质质感与透明背景要求，输出标准化游戏 UI 图标。',
    category: 'UI / Props',
    controlMode: 'auto_generate',
    systemPrompt:
      'Maintain uniform isometric/front-facing lighting, crisp silhouette, transparent PNG background, and consistent material rendering across every icon.',
    steps: [
      {
        id: 's1',
        title: '定义视觉规范',
        role: 'UI Artist',
        promptTemplate: '统一图标光源（左上 45° 主光 + 右下冷色反光）、描边质感与高光强度。'
      },
      {
        id: 's2',
        title: '生成透明底图标资产',
        role: 'Asset Producer',
        promptTemplate: '按规范生成干净边缘的透明背景 PNG 图标。'
      }
    ],
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'wf_doc_to_art',
    name: '策划文档 / 需求表 → 美术设计需求拆解',
    description: '读取附件中的 Word / Excel / PPT / PDF 策划案，提取关键设定并生成可直接生图的提示词清单。',
    category: 'Document',
    controlMode: 'fill_prompt',
    systemPrompt:
      'Extract character, environment, color, and mood requirements strictly from the attached design document with verifiable section citations, then prepare ready-to-generate image prompts.',
    steps: [
      {
        id: 's1',
        title: '解析策划文档关键设定',
        role: 'Lead Designer',
        promptTemplate: '请读取已附加文档的核心美术设定（人物/场景/配色/氛围），附带出处索引。'
      },
      {
        id: 's2',
        title: '填入首张参考图提示词',
        role: 'Prompt Engineer',
        promptTemplate: '将首张核心美术概念的完整英文/中文提示词填入生图框。'
      }
    ],
    createdAt: 0,
    updatedAt: 0
  }
]

const STORAGE_KEY = 'aritsia_custom_workflow_templates_v1'

function loadCustomWorkflows(): WorkflowTemplate[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveCustomWorkflows(list: WorkflowTemplate[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    // ignore quota error
  }
}

/**
 * F17: Offline Multi-Step Workflow & SubAgent Recipe Template Library
 * with Local JSON Export / Import and One-Click Execution.
 */
export const WorkflowTemplatesModal: React.FC<WorkflowTemplatesModalProps> = ({
  open,
  onClose,
  onLaunchWorkflow
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const showToast = useAppStore((s) => s.showToast)

  const [customs, setCustoms] = useState<WorkflowTemplate[]>(() => loadCustomWorkflows())
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [mode, setMode] = useState<ControlMode>('accelerate')
  const [promptBody, setPromptBody] = useState('')

  if (!open) return null

  const allTemplates = [...customs, ...BUILTIN_WORKFLOWS]

  const handleSaveCustom = () => {
    if (!name.trim() || !promptBody.trim()) return
    const tpl: WorkflowTemplate = {
      id: `wf_custom_${Date.now()}`,
      name: name.trim(),
      description: desc.trim() || 'Custom local workflow template',
      category: 'Custom',
      controlMode: mode,
      systemPrompt: promptBody.trim(),
      steps: [
        {
          id: 'step_1',
          title: name.trim(),
          role: 'Lead Artist',
          promptTemplate: promptBody.trim()
        }
      ],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    const next = [tpl, ...customs]
    setCustoms(next)
    saveCustomWorkflows(next)
    setAdding(false)
    setName('')
    setDesc('')
    setPromptBody('')
    showToast(locale === 'zh_CN' ? '已保存自定义工作流模板' : 'Custom workflow template saved')
  }

  const handleDeleteCustom = (id: string) => {
    const next = customs.filter((c) => c.id !== id)
    setCustoms(next)
    saveCustomWorkflows(next)
  }

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(allTemplates, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `aritsia_workflows_${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    showToast(locale === 'zh_CN' ? '已导出本地工作流模板 JSON' : 'Exported workflow templates JSON')
  }

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''))
        if (!Array.isArray(parsed)) throw new Error('Invalid JSON array')
        const valid = parsed.filter(
          (t) => t && typeof t.name === 'string' && Array.isArray(t.steps)
        ) as WorkflowTemplate[]
        const imported = valid.map((t) => ({
          ...t,
          id: `wf_imp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
        }))
        const next = [...imported, ...customs]
        setCustoms(next)
        saveCustomWorkflows(next)
        showToast(
          locale === 'zh_CN'
            ? `已导入 ${imported.length} 个工作流模板`
            : `Imported ${imported.length} workflow templates`
        )
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[760px] max-h-[86vh] rounded-2xl bg-[#111216] border border-white/[0.11] shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-white">
            <Workflow className="w-4 h-4 text-ag-accent" />
            <h3 className="text-[15px] font-medium">
              {locale === 'zh_CN' ? '多步工作流与子 Agent 模板库' : 'Workflow & SubAgent Templates'}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAdding((v) => !v)}
              className="px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '新建' : 'New'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[12px] text-ag-secondary hover:text-white flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>JSON</span>
            </button>
            <label className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[12px] text-ag-secondary hover:text-white flex items-center gap-1 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '导入' : 'Import'}</span>
              <input type="file" accept=".json" onChange={handleImportJson} className="hidden" />
            </label>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {adding && (
            <div className="p-3.5 rounded-xl bg-ag-bg border border-ag-accent/35 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={locale === 'zh_CN' ? '工作流名称' : 'Workflow name'}
                  className="px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
                />
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as ControlMode)}
                  className="px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12.5px] text-white"
                >
                  <option value="fill_prompt">{locale === 'zh_CN' ? '帮我填写' : 'Fill Prompt'}</option>
                  <option value="auto_generate">{locale === 'zh_CN' ? '自动生成' : 'Auto Generate'}</option>
                  <option value="accelerate">{locale === 'zh_CN' ? '加速模式' : 'Accelerate'}</option>
                </select>
              </div>
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder={locale === 'zh_CN' ? '简短描述（可选）' : 'Description (optional)'}
                className="w-full px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
              />
              <textarea
                rows={3}
                value={promptBody}
                onChange={(e) => setPromptBody(e.target.value)}
                placeholder={locale === 'zh_CN' ? '执行指令 / 多步骤拆分提示词...' : 'Step-by-step instructions...'}
                className="w-full px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAdding(false)}
                  className="px-3 py-1 rounded-lg text-[12px] text-ag-secondary"
                >
                  {locale === 'zh_CN' ? '取消' : 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={handleSaveCustom}
                  className="px-4 py-1 rounded-full bg-white text-[#09090b] font-medium text-[12px]"
                >
                  {locale === 'zh_CN' ? '保存模板' : 'Save'}
                </button>
              </div>
            </div>
          )}

          {allTemplates.map((tpl) => {
            const isCustom = customs.some((c) => c.id === tpl.id)
            return (
              <div
                key={tpl.id}
                className="p-3.5 rounded-xl bg-ag-bg/80 border border-ag-border flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13.5px] font-medium text-white">{tpl.name}</span>
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10.5px] text-ag-muted">
                      {tpl.category}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-ag-accent/15 text-[10.5px] text-ag-accent">
                      {tpl.controlMode}
                    </span>
                  </div>
                  <div className="text-[12px] text-ag-secondary">{tpl.description}</div>
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {tpl.steps.map((st, idx) => (
                      <span
                        key={st.id}
                        className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] text-[11px] text-ag-muted"
                      >
                        {idx + 1}. {st.title} ({st.role})
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      onLaunchWorkflow(tpl)
                      onClose()
                    }}
                    className="px-3.5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>{locale === 'zh_CN' ? '应用' : 'Apply'}</span>
                  </button>
                  {isCustom && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCustom(tpl.id)}
                      className="p-1.5 rounded-lg text-ag-muted hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
