import React, { useRef, useState } from 'react'
import { ChatDialog } from './ChatDialog'
import { AlertTriangle } from 'lucide-react'
import type { ControlMode } from '@shared/types'
import { controlModeOptions, modeIcon } from '../ui/controlModeOptions'
import { t } from '@shared/i18n'
import { MenuSelect } from '../ui/MenuSelect'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { useAppStore } from '../../store/useAppStore'

interface ControlModeSelectorProps {
  value: ControlMode
  onChange: (mode: ControlMode) => void
}

const HIGH_RISK_MODES = new Set<ControlMode>(['auto_generate', 'assisted_review', 'accelerate', 'unrestricted'])

export const ControlModeSelector: React.FC<ControlModeSelectorProps> = ({ value, onChange }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const reviewEnabled = useAppStore((s) => s.settings?.enableAssistedReview)
  const modeSession = useAppStore((s) => s.activeSessionId)
  const [pending, setPending] = useState<{ from: ControlMode; to: ControlMode; started: number } | null>(null)
  const pendingConfirmMode = pending?.to
  const confirmedSessionModesRef = useRef<Set<string>>(new Set())
  const isZh = locale === 'zh_CN'

  const resolveMode = async (approved: boolean) => {
    if (!pending) return
    const { from, to, started } = pending
    setPending(null)
    if (from !== to) void window.aritsia.security.recordModeApproval({
      from, to, approved, durationMs: Math.max(0, Date.now() - started)
    }).catch((error) => useAppStore.getState().showToast(String(error)))
    if (approved) {
      if ((to === 'assisted_review' || to === 'accelerate') && !reviewEnabled) {
        try { await useAppStore.getState().updateSettings({ enableAssistedReview: true }) }
        catch (error) { useAppStore.getState().showToast(String(error)); return }
        if (modeSession !== useAppStore.getState().activeSessionId) return
      }
      confirmedSessionModesRef.current.add(`${modeSession}:${to}`)
      onChange(to)
    }
  }
  const cancelMode = () => { void resolveMode(false) }
  useAndroidBackHandler(!!pending, cancelMode)

  const handleSelectMode = (mode: ControlMode) => {
    const enableReview = (mode === 'assisted_review' || mode === 'accelerate') && !reviewEnabled
    if (mode === value && !enableReview) return
    // S03: Explicit confirmation gate before escalating to high-risk modes (always confirm for 'unrestricted')
    if (
      HIGH_RISK_MODES.has(mode) &&
      (mode === 'unrestricted' || enableReview || !confirmedSessionModesRef.current.has(`${modeSession}:${mode}`))
    ) {
      setPending({ from: value, to: mode, started: Date.now() })
      return
    }
    onChange(mode)
  }

  return (
    <div className="shrink-0">
      <MenuSelect
        compact
        side="top"
        align="end"
        width={310}
        label={t(locale, 'controlModeMenuTitle')}
        value={value === 'fill_prompt' ? t(locale, 'mode_fill_prompt_name') : value}
        triggerIcon={modeIcon(value)}
        valueClassName="ag-permission-name"
        onChange={(mode) => handleSelectMode(mode as ControlMode)}
        options={controlModeOptions(locale)}
      />

      {/* S03: Explicit High-Risk Mode Confirmation Modal */}
      {pendingConfirmMode && (
        <ChatDialog
          role="alertdialog"
          icon={AlertTriangle}
          title={isZh
            ? `确认切换至「${t(locale, `mode_${pendingConfirmMode}_name`)}」？`
            : `Switch to "${t(locale, `mode_${pendingConfirmMode}_name`)}"?`}
          className="max-w-md"
          onClose={cancelMode}
        >
          <p className="px-4 sm:px-6 text-sm leading-relaxed text-ag-secondary [overflow-wrap:anywhere]">
            {pendingConfirmMode === 'unrestricted'
              ? isZh
                ? '「解除限制」允许 AI 工具按系统默认用户权限读取工作区之外的本地文件与目录，并自动调用生图、Adobe 与外部 MCP 工具。应用重启后将默认自动降回「只读」模式。'
                : '"Unrestricted" allows AI tools to access local files and directories outside your active workspace using standard OS permissions, plus autonomous image generation, Adobe, and MCP tools. Resets to Read-Only on restart by default.'
              : pendingConfirmMode === 'accelerate' || pendingConfirmMode === 'assisted_review'
                ? <>{pendingConfirmMode === 'accelerate' && (isZh
                    ? 'Aritsia 将在任务预算内连续执行多轮操作。'
                    : 'Aritsia can complete multiple rounds within the task budget. ')}
                    {isZh
                      ? '启用模型审批后，当前文本模型或您指定的审批模型会在独立请求中收到任务目标、操作参数和待执行脚本。模型可以批准单次操作，有风险时由您决定。审核可能产生费用，可在常规设置中关闭。'
                      : 'Enable assisted review to send the task goal, arguments and scripts to the current or selected review model in isolated requests. It can approve a single action or ask you about risks. Reviews may incur charges. You can disable them in General.'}</>
                : isZh
                  ? '「自动生成」允许模型直接生成图像和使用已启用的工具。开启办公文档工具后，模型可直接编辑工作区内的文档副本，无需逐次批准。'
                  : '"Auto Generate" lets the model generate images and use enabled tools. With Office tools enabled, it can edit document copies in your workspace without asking for each operation.'}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2 p-4 sm:px-6 sm:pb-6">
            <button
              type="button"
              onClick={cancelMode}
              className="md-button"
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={() => resolveMode(true)}
              className={pendingConfirmMode === 'unrestricted' ? 'md-button md-danger md-filled' : 'md-button md-filled'}
            >
              {isZh ? '确认切换' : 'Confirm'}
            </button>
          </div>
        </ChatDialog>
      )}
    </div>
  )
}
