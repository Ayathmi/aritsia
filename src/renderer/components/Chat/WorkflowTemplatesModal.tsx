import React, { useMemo } from 'react'
import { Workflow, Play, X, GitBranch } from 'lucide-react'
import type { WorkflowTemplate } from '@shared/types'
import { t, type TranslationKey } from '@shared/i18n'
import { BUILTIN_WORKFLOW_TEMPLATES } from '@shared/workflow-engine'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'

interface WorkflowTemplatesModalProps {
  open: boolean
  onClose: () => void
  onLaunchWorkflow: (template: WorkflowTemplate) => void
}

const LEGACY_STORAGE_KEY = 'aritsia_custom_workflow_templates_v1'

function readLegacyWorkflows(): WorkflowTemplate[] {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as WorkflowTemplate[]) : []
  } catch {
    return []
  }
}

/**
 * Workflow Picker Modal (Items #5 & #8):
 * Selection-only launcher — creating, editing, importing, and exporting workflows
 * now live in Settings -> Workflows fullscreen node editor.
 * Clearly displays the Control Mode used by each workflow.
 */
export const WorkflowTemplatesModal: React.FC<WorkflowTemplatesModalProps> = ({
  open,
  onClose,
  onLaunchWorkflow
}) => {
  const settings = useAppStore((s) => s.settings)
  const locale = settings?.locale ?? 'zh_CN'

  useAndroidBackHandler(open, onClose)

  const allTemplates = useMemo(() => {
    const saved = settings?.workflowTemplates || []
    const legacy = readLegacyWorkflows()
    const merged: WorkflowTemplate[] = []
    const seen = new Set<string>()
    for (const list of [saved, legacy, BUILTIN_WORKFLOW_TEMPLATES]) {
      for (const item of list) {
        if (item && item.id && !seen.has(item.id)) {
          seen.add(item.id)
          merged.push(item)
        }
      }
    }
    return merged
  }, [settings?.workflowTemplates])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[740px] max-h-[86vh] rounded-2xl bg-[#111216] border border-white/[0.11] shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-white">
            <Workflow className="w-4 h-4 text-ag-accent" />
            <h3 className="text-[15px] font-medium">
              {locale === 'zh_CN' ? '选择工作流' : 'Select Workflow'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {allTemplates.map((tpl) => {
            const modeLabel = t(locale, `mode_${tpl.controlMode}_name` as TranslationKey)
            const nodeCount = tpl.nodes?.length || 0
            return (
              <div
                key={tpl.id}
                className="p-3.5 rounded-xl bg-ag-bg/80 border border-ag-border flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13.5px] font-medium text-white">{tpl.name}</span>
                    <span className="px-2 py-0.5 rounded bg-ag-accent/15 border border-ag-accent/25 text-[11px] text-ag-accent font-medium">
                      {locale === 'zh_CN' ? `使用模式：${modeLabel}` : `Mode: ${modeLabel}`}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10.5px] text-ag-muted">
                      {tpl.category}
                    </span>
                    {nodeCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.05] text-[10.5px] text-ag-secondary">
                        <GitBranch className="w-3 h-3" />
                        <span>
                          {locale === 'zh_CN' ? `${nodeCount} 节点` : `${nodeCount} nodes`}
                        </span>
                      </span>
                    )}
                  </div>
                  {tpl.description && (
                    <div className="text-[12px] text-ag-secondary">{tpl.description}</div>
                  )}
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {tpl.steps.map((st, idx) => (
                      <span
                        key={st.id}
                        className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] text-[11px] text-ag-muted"
                      >
                        {idx + 1}. {st.title}
                        {st.role ? ` (${st.role})` : ''}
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
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
