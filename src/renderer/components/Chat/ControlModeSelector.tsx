import React, { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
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

const HIGH_RISK_MODES = new Set<ControlMode>(['auto_generate', 'accelerate', 'unrestricted'])

export const ControlModeSelector: React.FC<ControlModeSelectorProps> = ({ value, onChange }) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const [pendingConfirmMode, setPendingConfirmMode] = useState<ControlMode | null>(null)
  const confirmedSessionModesRef = useRef<Set<ControlMode>>(new Set())
  useAndroidBackHandler(!!pendingConfirmMode, () => setPendingConfirmMode(null))
  const isZh = locale === 'zh_CN'

  const handleSelectMode = (mode: ControlMode) => {
    if (mode === value) return
    // S03: Explicit confirmation gate before escalating to high-risk modes (always confirm for 'unrestricted')
    if (
      HIGH_RISK_MODES.has(mode) &&
      (mode === 'unrestricted' || !confirmedSessionModesRef.current.has(mode))
    ) {
      setPendingConfirmMode(mode)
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
        value={value}
        triggerIcon={modeIcon(value)}
        valueClassName="ag-permission-name"
        onChange={(mode) => handleSelectMode(mode as ControlMode)}
        options={controlModeOptions(locale)}
      />

      {/* S03: Explicit High-Risk Mode Confirmation Modal */}
      {pendingConfirmMode && createPortal(
        <div className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md max-h-[85dvh] overflow-y-auto [overflow-wrap:anywhere] rounded-xl bg-ag-elevated border border-ag-borderStrong shadow-panel p-5 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="size-5 shrink-0 text-ag-warn" />
              <div className="min-w-0 space-y-1">
                <h3 className="text-sm font-semibold text-white">
                  {isZh
                    ? `确认切换至「${t(locale, `mode_${pendingConfirmMode}_name`)}」？`
                    : `Switch to "${t(locale, `mode_${pendingConfirmMode}_name`)}"?`}
                </h3>
                <p className="text-xs text-ag-secondary leading-relaxed">
                  {pendingConfirmMode === 'unrestricted'
                    ? isZh
                      ? '「解除限制」允许 AI 工具按系统默认用户权限读取工作区之外的本地文件与目录，并自动调用生图、Adobe 与外部 MCP 工具。应用重启后将默认自动降回「只读」模式。'
                      : '"Unrestricted" allows AI tools to access local files and directories outside your active workspace using standard OS permissions, plus autonomous image generation, Adobe, and MCP tools. Resets to Read-Only on restart by default.'
                    : pendingConfirmMode === 'accelerate'
                      ? isZh
                        ? '「加速模式」允许模型自主设定迭代目标并调用生图模型、Adobe 与已启用 MCP 工具（每轮生图后暂停交你审阅）。'
                        : '"Accelerate" allows autonomous iteration goals, image generation, Adobe, and enabled MCP tools (pauses each round for review).'
                      : isZh
                        ? '「自动生成」允许模型直接生成图像和使用已启用的工具。开启办公文档工具后，模型可直接编辑工作区内的文档副本，无需逐次批准。'
                        : '"Auto Generate" lets the model generate images and use enabled tools. With Office tools enabled, it can edit document copies in your workspace without asking for each operation.'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingConfirmMode(null)}
                className="px-3.5 py-1.5 rounded-lg text-xs text-ag-secondary hover:text-white hover:bg-white/[0.07] transition"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = pendingConfirmMode
                  confirmedSessionModesRef.current.add(next)
                  setPendingConfirmMode(null)
                  onChange(next)
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                  pendingConfirmMode === 'unrestricted'
                    ? 'bg-rose-500 hover:bg-rose-600 text-white'
                    : 'ag-primary-button'
                }`}
              >
                {isZh ? '确认切换' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
