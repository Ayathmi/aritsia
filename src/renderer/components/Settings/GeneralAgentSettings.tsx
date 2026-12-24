import { useState } from 'react'
import type { Locale } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { MenuSelect } from '../ui/MenuSelect'
import { enabledModelIds } from './provider-data'
import { NumberInput } from '../ui/NumberInput'

type ExecutionWriteMode = 'dry_run' | 'staging' | 'unleash'

export function GeneralAgentSettings({ locale, enableOfficeTools }: { locale: Locale; enableOfficeTools: boolean }) {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const isAndroid = window.aritsia.platform === 'android'
  const [allowedDirsText, setAllowedDirsText] = useState(
    (settings.unrestrictedAllowedDirs || []).join('\n')
  )

  const zh = locale === 'zh_CN'
  const reviewChoices = settings.providers.flatMap((p) => p.enableTextModels === false ? [] :
    enabledModelIds(p, 'text').map((model) => ({
      value: JSON.stringify([p.id, model]), label: model, detail: p.name, providerId: p.id, model
    }))
  )
  const selectedReview = settings.reviewModel
  const reviewValue = selectedReview ? JSON.stringify([selectedReview.providerId, selectedReview.model]) : ''
  const reviewTitle = zh ? '独立模型审批' : 'Independent model review'

  const compaction = settings.compactionStrategy || {
    keepRecentTurns: 6,
    preserveImages: false,
    preserveCodeBlocks: true,
    preservePinned: true
  }

  const activeWriteMode: ExecutionWriteMode = settings.dryRunHighRiskTools
    ? 'dry_run'
    : settings.twoPhaseWorkspaceWrites
      ? 'staging'
      : 'unleash'

  const handleSelectWriteMode = (mode: ExecutionWriteMode) =>
    updateSettings({ dryRunHighRiskTools: mode === 'dry_run', twoPhaseWorkspaceWrites: mode === 'staging' })

  const writeModes = {
    dry_run: {
      label: locale === 'zh_CN' ? '预演模式' : 'Dry Run',
      desc: locale === 'zh_CN' ? '执行高风险操作前请求批准。' : 'Ask before running high-risk tools.'
    },
    staging: {
      label: locale === 'zh_CN' ? '暂存区模式' : 'Staging',
      desc: locale === 'zh_CN' ? '将暂存结果写入工作区前请求批准。' : 'Ask before committing staged files to the workspace.'
    },
    unleash: {
      label: locale === 'zh_CN' ? '解限模式' : 'Unleash',
      desc: locale === 'zh_CN' ? '直接将结果写入工作区。' : 'Write results directly to the workspace.'
    }
  }

  const labels = {
    provenance: locale === 'zh_CN' ? '标注 PNG 为 AI 生成' : 'Mark PNG as AI-Generated',
    watermark: locale === 'zh_CN' ? '导出 PNG 时添加 AI 水印' : 'Attach AI Watermark on PNG Export',
    recentMessages: locale === 'zh_CN' ? '保留最近消息条数' : 'Keep recent messages',
    pinned: locale === 'zh_CN' ? '始终保留置顶消息' : 'Always preserve Pinned messages',
    codeBlocks: locale === 'zh_CN' ? '压缩时保留代码块' : 'Preserve fenced code blocks',
    images: locale === 'zh_CN' ? '保留历史图像附件' : 'Preserve older image attachments'
  }

  const handleSaveAllowedDirs = async () => {
    const dirs = allowedDirsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    await updateSettings({ unrestrictedAllowedDirs: dirs })
    showToast(
      locale === 'zh_CN'
        ? `已保存外部路径白名单 (${dirs.length} 项)`
        : `Saved external path allowlist (${dirs.length})`
    )
  }

  return (
    <>
      <section className="space-y-4">
        <h2>{locale === 'zh_CN' ? '长任务与并发' : 'Long tasks and concurrency'}</h2>
        {([
          ['approvalTimeoutSeconds', '等待审批的秒数', 'Approval wait in seconds', 90, 3600],
          ['toolConcurrency', '每个任务并发工具数', 'Concurrent tools per task', 3, 8],
          ['taskBatchSize', '每批整理进度的工具调用数', 'Tool calls per checkpoint', 12, 50]
        ] as const).map(([key, cn, en, initial, max]) =>
          <label key={key} className="flex items-center justify-between gap-4 text-sm">
            {locale === 'zh_CN' ? cn : en}
            <input type="number" min={1} max={max} step={1} className="w-24" defaultValue={settings[key] ?? initial}
              onBlur={e => {
                const n = Math.min(max, Math.max(1, Math.round(Number(e.currentTarget.value) || initial)))
                e.currentTarget.value = String(n)
                if (n !== (settings[key] ?? initial)) void updateSettings({ [key]: n })
              }} />
          </label>)}
        <p className="text-xs leading-relaxed text-ag-secondary">{locale === 'zh_CN'
          ? '审批超时后保留待办，继续独立步骤。主代理和子代理共享并发数与任务预算。'
          : 'Unanswered approvals stay pending while independent work continues. Agents share task limits.'}</p>
      </section>
      <section className="space-y-4">
        <h2>{locale === 'zh_CN' ? '文件与导出' : 'Files and export'}</h2>
        <div className="space-y-4">
          <div className="space-y-2">
            <div id="workspace-write-mode" className="text-sm text-ag-text">
              {locale === 'zh_CN' ? '文件写入策略' : 'Workspace Write Mode'}
            </div>
            <div className="md-segmented ag-write-modes" role="group" aria-labelledby="workspace-write-mode">
              {(Object.keys(writeModes) as ExecutionWriteMode[]).map((mode) => {
                const active = mode === activeWriteMode
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void handleSelectWriteMode(mode)}
                    aria-pressed={active}
                    className={mode === 'unleash' && active ? 'md-danger' : undefined}
                  >
                    {writeModes[mode].label}
                  </button>
                )
              })}
            </div>
            <p className="text-xs leading-relaxed text-ag-secondary">
              {writeModes[activeWriteMode].desc}
              {enableOfficeTools && activeWriteMode !== 'unleash' && (
                locale === 'zh_CN'
                  ? '「自动生成」档位下，内置办公文档工具直接操作工作区副本，无需批准。'
                  : ' In Auto Generate, built-in Office tools work on workspace copies without approval.'
              )}
            </p>
          </div>

          <div className="flex items-center justify-between gap-4">
            <div className="text-sm text-ag-text">
              {labels.provenance}
            </div>
            <ToggleSwitch
              ariaLabel={labels.provenance}
              checked={Boolean(settings.embedAiProvenanceMetadata)}
              onChange={(val) => void updateSettings({ embedAiProvenanceMetadata: val })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div className="text-sm text-ag-text">
              {labels.watermark}
            </div>
            <ToggleSwitch
              ariaLabel={labels.watermark}
              checked={Boolean(settings.watermarkExportedImages)}
              onChange={(val) => void updateSettings({ watermarkExportedImages: val })}
            />
          </div>
        </div>
      </section>

      <section className="space-y-5">
        <h2 className="text-[14px] font-medium text-ag-text">
          {locale === 'zh_CN' ? '智能体行为设置' : 'Agent Behavior Settings'}
        </h2>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-medium text-ag-text">{reviewTitle}</h3>
            <ToggleSwitch ariaLabel={reviewTitle} checked={settings.enableAssistedReview === true}
              onChange={(enabled) => void updateSettings({ enableAssistedReview: enabled })} />
          </div>
          <p className="text-xs leading-relaxed text-ag-secondary">
            {zh ? '在「帮我审批」和「加速模式」下，将任务目标、参数和脚本单独发送给审批模型。模型可批准单次操作，审查结果记入安全审计日志。可能产生额外费用。关闭后交由您审批。'
                : 'In Review for Me and Accelerate, send the task goal, arguments and scripts to an isolated reviewer. It may approve one action. Decisions appear in the audit log. Charges may apply. Disable for manual approval.'}
          </p>
          <MenuSelect
            label={zh ? '审批模型' : 'Review model'} value={reviewValue}
            options={[
              { value: '', label: zh ? '跟随当前文本模型' : 'Use current text model' },
              ...reviewChoices,
              ...(selectedReview && !reviewChoices.some((option) => option.value === reviewValue)
                ? [{ value: reviewValue, label: selectedReview.model, detail: zh ? '不可用，将交由您审批' : 'Unavailable. Manual approval required.' }] : [])
            ]}
            onChange={(value) => {
              const choice = reviewChoices.find((option) => option.value === value)
              void updateSettings({ reviewModel: choice ? { providerId: choice.providerId, model: choice.model } : undefined })
            }}
          />
        </div>

        <div className="space-y-3">
          <div className="text-sm font-medium text-ag-text">
            {locale === 'zh_CN' ? '上下文压缩策略' : 'Context Compaction Strategy'}
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-8 gap-y-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-ag-secondary">
                {labels.recentMessages}
              </span>
              <NumberInput
                min={2}
                max={30}
                step={1}
                ariaLabel={labels.recentMessages}
                size="sm"
                value={compaction.keepRecentTurns}
                onChange={(v) =>
                  void updateSettings({
                    compactionStrategy: { ...compaction, keepRecentTurns: v ?? 6 }
                  })
                }
                className="w-[88px]"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-ag-secondary">
                {labels.pinned}
              </span>
              <ToggleSwitch
                ariaLabel={labels.pinned}
                checked={compaction.preservePinned}
                onChange={(val) =>
                  void updateSettings({
                    compactionStrategy: { ...compaction, preservePinned: val }
                  })
                }
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-ag-secondary">
                {labels.codeBlocks}
              </span>
              <ToggleSwitch
                ariaLabel={labels.codeBlocks}
                checked={compaction.preserveCodeBlocks}
                onChange={(val) =>
                  void updateSettings({
                    compactionStrategy: { ...compaction, preserveCodeBlocks: val }
                  })
                }
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-ag-secondary">
                {labels.images}
              </span>
              <ToggleSwitch
                ariaLabel={labels.images}
                checked={compaction.preserveImages}
                onChange={(val) =>
                  void updateSettings({
                    compactionStrategy: { ...compaction, preserveImages: val }
                  })
                }
              />
            </div>
          </div>
        </div>

        {!isAndroid && (
          <div className="space-y-2.5 pt-2">
            <div className="text-sm font-medium text-ag-text">
              {locale === 'zh_CN' ? '解除限制模式设置' : 'Unrestricted Mode Settings'}
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-sm text-ag-text">
                  {locale === 'zh_CN' ? '外部路径白名单' : 'External Path Allowlist'}
                </div>
                <div className="text-xs text-ag-muted">
                  {locale === 'zh_CN' ? '用于解除限制模式' : 'Used in Unrestricted Mode'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSaveAllowedDirs()}
                className="md-button md-tonal shrink-0"
              >
                {locale === 'zh_CN' ? '保存白名单' : 'Save List'}
              </button>
            </div>
            <textarea
              rows={2}
              value={allowedDirsText}
              onChange={(e) => setAllowedDirsText(e.target.value)}
              aria-label={locale === 'zh_CN' ? '外部路径白名单' : 'External Path Allowlist'}
              className="md-field w-full font-mono"
            />
          </div>
        )}
      </section>

    </>
  )
}
