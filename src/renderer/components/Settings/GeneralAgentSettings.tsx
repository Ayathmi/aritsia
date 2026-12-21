import { useState } from 'react'
import type { Locale } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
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
        <h2>{locale === 'zh_CN' ? '文件与导出' : 'Files and export'}</h2>
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-[13px] text-ag-text">
              {locale === 'zh_CN' ? '文件写入策略' : 'Workspace Write Mode'}
            </div>
            <div className="grid grid-cols-3 border-b border-ag-border">
              {(Object.keys(writeModes) as ExecutionWriteMode[]).map((mode) => {
                const active = mode === activeWriteMode
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void handleSelectWriteMode(mode)}
                    aria-pressed={active}
                    className={`border-b-2 px-1 min-h-11 py-2 text-[13px] transition ${
                      active
                        ? mode === 'unleash'
                          ? 'border-ag-danger text-ag-danger font-medium'
                          : 'border-ag-accent text-ag-accent font-medium'
                        : 'border-transparent text-ag-secondary hover:text-ag-text hover:bg-ag-hover'
                    }`}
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
            <div className="text-[13px] text-ag-text">
              {locale === 'zh_CN' ? '标注 PNG 为 AI 生成' : 'Mark PNG as AI-Generated'}
            </div>
            <ToggleSwitch
              size="sm"
              checked={Boolean(settings.embedAiProvenanceMetadata)}
              onChange={(val) => void updateSettings({ embedAiProvenanceMetadata: val })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div className="text-[13px] text-ag-text">
              {locale === 'zh_CN' ? '导出 PNG 时添加 AI 水印' : 'Attach AI Watermark on PNG Export'}
            </div>
            <ToggleSwitch
              size="sm"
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

        <div className="space-y-3">
          <div className="text-[13px] font-medium text-ag-text">
            {locale === 'zh_CN' ? '上下文压缩策略' : 'Context Compaction Strategy'}
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-8 gap-y-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] text-ag-secondary">
                {locale === 'zh_CN' ? '保留最近消息条数' : 'Keep recent messages'}
              </span>
              <NumberInput
                min={2}
                max={30}
                step={1}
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
              <span className="text-[13px] text-ag-secondary">
                {locale === 'zh_CN' ? '始终保留置顶消息' : 'Always preserve Pinned messages'}
              </span>
              <ToggleSwitch
                size="sm"
                checked={compaction.preservePinned}
                onChange={(val) =>
                  void updateSettings({
                    compactionStrategy: { ...compaction, preservePinned: val }
                  })
                }
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] text-ag-secondary">
                {locale === 'zh_CN' ? '压缩时保留代码块' : 'Preserve fenced code blocks'}
              </span>
              <ToggleSwitch
                size="sm"
                checked={compaction.preserveCodeBlocks}
                onChange={(val) =>
                  void updateSettings({
                    compactionStrategy: { ...compaction, preserveCodeBlocks: val }
                  })
                }
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] text-ag-secondary">
                {locale === 'zh_CN' ? '保留历史图像附件' : 'Preserve older image attachments'}
              </span>
              <ToggleSwitch
                size="sm"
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
            <div className="text-[13px] font-medium text-ag-text">
              {locale === 'zh_CN' ? '解除限制模式设置' : 'Unrestricted Mode Settings'}
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[13px] text-ag-text">
                  {locale === 'zh_CN' ? '外部路径白名单' : 'External Path Allowlist'}
                </div>
                <div className="text-[11.5px] text-ag-muted">
                  {locale === 'zh_CN' ? '用于解除限制模式' : 'Used in Unrestricted Mode'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSaveAllowedDirs()}
                className="ag-toolbar-action shrink-0"
              >
                {locale === 'zh_CN' ? '保存白名单' : 'Save List'}
              </button>
            </div>
            <textarea
              rows={2}
              value={allowedDirsText}
              onChange={(e) => setAllowedDirsText(e.target.value)}
              aria-label={locale === 'zh_CN' ? '外部路径白名单' : 'External Path Allowlist'}
              className="w-full px-3 py-2 rounded-md bg-ag-surface border border-ag-border text-xs font-mono text-ag-text"
            />
          </div>
        )}
      </section>

    </>
  )
}
