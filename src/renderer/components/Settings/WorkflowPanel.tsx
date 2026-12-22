import { useRef } from 'react'
import { Plus, Trash2, Workflow, Upload, Download, Pencil, GitBranch } from 'lucide-react'
import type { Locale, WorkflowTemplate } from '@shared/types'
import { openGraph } from '@shared/workflow-graph'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidPhoneLayout } from '../../utils/android-layout'

interface WorkflowPanelProps {
  locale: Locale
  workflowSection: React.Ref<HTMLElement>
  editWorkflow: (id: string | null) => Promise<void>
}

export function WorkflowPanel({ locale, workflowSection, editWorkflow }: WorkflowPanelProps) {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const isAndroidPhone = useAndroidPhoneLayout()
  const workflowImport = useRef<HTMLInputElement>(null)
  const customWorkflows = settings.workflowTemplates || []

  const handleDeleteWorkflow = async (id: string) => {
    const next = customWorkflows.filter((w) => w.id !== id)
    await updateSettings({ workflowTemplates: next })
    showToast(locale === 'zh_CN' ? '已删除工作流' : 'Workflow deleted')
  }

  const handleExportAllWorkflows = () => {
    const blob = new Blob([JSON.stringify(customWorkflows, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `aritsia_workflows_${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    showToast(locale === 'zh_CN' ? '已导出工作流 JSON' : 'Exported workflows JSON')
  }

  const handleImportWorkflowsJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''))
        const arr = Array.isArray(parsed) ? parsed : [parsed]
        const valid = arr.filter(
          (item) => item && typeof item.name === 'string' && (Array.isArray(item.nodes) || Array.isArray(item.steps))
        ) as WorkflowTemplate[]
        if (valid.length === 0) throw new Error('Invalid workflow JSON')
        const imported = valid.map((item) => ({
          ...openGraph(item),
          id: `wf_imp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          updatedAt: Date.now()
        }))
        await updateSettings({ workflowTemplates: [...imported, ...customWorkflows] })
        showToast(
          locale === 'zh_CN'
            ? `已导入 ${imported.length} 个工作流`
            : `Imported ${imported.length} workflow(s)`
        )
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <section
      ref={workflowSection}
      tabIndex={-1}
      className="space-y-4 scroll-mt-6 outline-none"
      aria-labelledby="settings-workflows-title"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 id="settings-workflows-title" className="inline-flex items-center gap-2">
          <Workflow className="size-4 text-ag-secondary" aria-hidden />
          {locale === 'zh_CN' ? '工作流管理' : 'Workflow management'}
        </h2>
        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            className="md-button"
            onClick={() => workflowImport.current!.click()}
          >
            <Upload className="size-4" aria-hidden />
            {locale === 'zh_CN' ? '导入 JSON' : 'Import JSON'}
          </button>
          <input ref={workflowImport} type="file" accept=".json" onChange={handleImportWorkflowsJson} hidden />
          <button
            type="button"
            onClick={handleExportAllWorkflows}
            disabled={!customWorkflows.length}
            className="md-button"
          >
            <Download className="size-4" aria-hidden />
            {locale === 'zh_CN' ? '导出 JSON' : 'Export JSON'}
          </button>
          {!isAndroidPhone && (
            <button
              type="button"
              onClick={() => void editWorkflow(null)}
              className="md-button md-filled"
            >
              <Plus className="size-4" aria-hidden />
              {locale === 'zh_CN' ? '新建工作流' : 'New Workflow'}
            </button>
          )}
        </div>
      </div>
      {!customWorkflows.length && (
        <p className="text-sm text-ag-secondary">
          {isAndroidPhone
            ? locale === 'zh_CN' ? '导入工作流，即可在会话中使用。' : 'Import a workflow to use it in chat.'
            : locale === 'zh_CN' ? '新建或导入工作流，即可在会话中使用。' : 'Create or import a workflow to use it in chat.'}
        </p>
      )}
      <div className="divide-y divide-ag-border">
        {customWorkflows.map((wf) => {
          const modeName = t(locale, `mode_${wf.controlMode}_name` as TranslationKey)
          const nodeCount = wf.nodes?.length ?? wf.steps.length
          return (
            <div key={wf.id} className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 space-y-1">
                <h3 className="text-sm font-medium text-ag-text">{wf.name}</h3>
                <div className="flex items-center gap-1.5 text-xs text-ag-secondary">
                  <GitBranch className="size-3.5" aria-hidden />
                  {locale === 'zh_CN' ? `${nodeCount} 个节点` : `${nodeCount} nodes`} · {modeName}
                </div>
                {wf.description && <p className="text-xs text-ag-secondary">{wf.description}</p>}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!isAndroidPhone && (
                  <button
                    type="button"
                    onClick={() => void editWorkflow(wf.id)}
                    className="md-button md-tonal"
                  >
                    <Pencil className="size-3.5" aria-hidden />
                    {locale === 'zh_CN' ? '节点编辑' : 'Edit Nodes'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDeleteWorkflow(wf.id)}
                  className="md-icon-button md-danger"
                  title={t(locale, 'delete')}
                  aria-label={t(locale, 'delete') + ' ' + wf.name}
                >
                  <Trash2 className="size-4 text-ag-danger" aria-hidden />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
