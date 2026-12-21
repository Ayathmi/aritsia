import React, { useMemo } from 'react'
import { Workflow, Play, Plus, X, GitBranch } from 'lucide-react'
import type { WorkflowTemplate } from '@shared/types'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { useAndroidPhoneLayout } from '../../utils/android-layout'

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

export const WorkflowTemplatesModal: React.FC<WorkflowTemplatesModalProps> = ({
  open,
  onClose,
  onLaunchWorkflow
}) => {
  const settings = useAppStore((s) => s.settings)
  const openWorkflowEditor = useAppStore((s) => s.openWorkflowEditor)
  const phone = useAndroidPhoneLayout()
  const locale = settings?.locale ?? 'zh_CN'

  useAndroidBackHandler(open, onClose)

  const allTemplates = useMemo(() => {
    const saved = settings?.workflowTemplates || []
    const legacy = readLegacyWorkflows()
    const merged: WorkflowTemplate[] = []
    const seen = new Set<string>()
    for (const list of [saved, legacy]) {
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
      <div className="w-full max-w-[580px] max-h-[86dvh] ag-popover flex flex-col overflow-hidden animate-ag-fade-up">
        <div className="px-4 py-3 border-b border-ag-border flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-ag-text">
            <Workflow className="w-4 h-4 text-ag-accent" />
            <h3 className="text-[15px] font-medium">
              {locale === 'zh_CN' ? '选择工作流' : 'Select Workflow'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t(locale, 'close')}
            className="ag-menu-tool"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="ag-menu-list p-2">
          {!allTemplates.length && (
            <div className="py-10 px-3 text-center text-sm text-ag-secondary">
              <p>{locale === 'zh_CN' ? '暂无工作流。可在设置的「扩展」中导入。' : 'No workflows yet. Import one in Settings → Extensions.'}</p>
              {!phone && (
                <button
                  type="button"
                  className="ag-toolbar-action mt-3"
                  onClick={() => { onClose(); openWorkflowEditor(null) }}
                >
                  <Plus size={16} />
                  {locale === 'zh_CN' ? '新建工作流' : 'New workflow'}
                </button>
              )}
            </div>
          )}
          {allTemplates.map((tpl) => {
            const modeLabel = t(locale, `mode_${tpl.controlMode}_name` as TranslationKey)
            const nodeCount = tpl.nodes?.length || 0
            return (
              <button
                type="button"
                key={tpl.id}
                className="ag-menu-item"
                onClick={() => {
                  onLaunchWorkflow(tpl)
                  onClose()
                }}
              >
                <GitBranch size={15} />
                <span className="min-w-0 flex-1">
                  <span className="block text-ag-text font-medium">{tpl.name}</span>
                  <span className="ag-menu-detail">
                    {[modeLabel, tpl.category, nodeCount ? (locale === 'zh_CN' ? `${nodeCount} 节点` : `${nodeCount} nodes`) : ''].filter(Boolean).join(' · ')}
                  </span>
                  {tpl.description && <span className="block text-xs mt-1">{tpl.description}</span>}
                  {!!tpl.steps?.length && <span className="ag-menu-detail truncate">{tpl.steps.map((s) => s.title).join(' → ')}</span>}
                </span>
                <Play size={14} className="text-ag-accent" />
                {locale === 'zh_CN' ? '应用' : 'Apply'}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
