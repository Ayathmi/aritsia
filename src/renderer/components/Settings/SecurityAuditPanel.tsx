import React, { useEffect, useState } from 'react'
import {
  ShieldCheck,
  ShieldAlert,
  Download,
  Upload,
  RefreshCw,
  FileSearch,
  Globe,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react'
import type {
  AuditLogEntry,
  NetworkAuditEntry,
  SecretProtectionStatus
} from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { NumberInput } from '../ui/NumberInput'

type ExecutionWriteMode = 'dry_run' | 'staging' | 'unleash'

/**
 * Agent Settings Panel ("智能体设置"):
 * - Secret Keystore & Config Export/Import (Items #18, #19)
 * - Security Settings / Agent Guardrails + 3-way Write Mode + PNG Provenance/Watermark (Items #20-#26)
 * - Agent Behavior Settings: Compaction Strategy + Unrestricted External Allowlist (Items #27, #28)
 * - Network Privacy Audit & Tamper-Evident Audit Log (Item #30)
 * (Cache & Backup Quota moved to Storage & Paths tab per Item #29)
 */
export const SecurityAuditPanel: React.FC = () => {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const locale = settings.locale
  const isAndroid = window.aritsia.platform === 'android'

  const [secretStatus, setSecretStatus] = useState<SecretProtectionStatus | null>(null)
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([])
  const [chainStatus, setChainStatus] = useState<{
    valid: boolean
    checkedCount: number
    brokenAtId?: string
  } | null>(null)
  const [netLogs, setNetLogs] = useState<NetworkAuditEntry[]>([])
  const [allowedDirsText, setAllowedDirsText] = useState(
    (settings.unrestrictedAllowedDirs || []).join('\n')
  )
  const [busy, setBusy] = useState(false)

  const refreshAll = async () => {
    setBusy(true)
    try {
      const [sec, logs, net] = await Promise.all([
        window.aritsia.security?.getSecretStatus().catch(() => null),
        window.aritsia.security?.listAuditLogs(80).catch(() => []),
        window.aritsia.security?.listNetworkAudit(50).catch(() => [])
      ])
      if (sec) setSecretStatus(sec)
      if (Array.isArray(logs)) setAuditLogs(logs)
      if (Array.isArray(net)) setNetLogs(net)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refreshAll()
    return window.aritsia.security?.onSecretStatusChanged?.(() => void refreshAll())
  }, [])

  const reportError = (error: unknown) => showToast(error instanceof Error ? error.message : String(error))
  const protectionFailed = secretStatus?.failed === true || (isAndroid && secretStatus?.available === false)

  const compaction = settings.compactionStrategy || {
    keepRecentTurns: 6,
    preserveImages: false,
    preserveCodeBlocks: true,
    preservePinned: true
  }

  // Items #22, #23, #24: 3-way horizontal segmented switch (Dry Run / Staging / Unleash)
  const activeWriteMode: ExecutionWriteMode = settings.dryRunHighRiskTools
    ? 'dry_run'
    : settings.twoPhaseWorkspaceWrites
      ? 'staging'
      : 'unleash'

  const handleSelectWriteMode = (mode: ExecutionWriteMode) => {
    if (mode === 'dry_run') {
      void updateSettings({ dryRunHighRiskTools: true, twoPhaseWorkspaceWrites: false })
    } else if (mode === 'staging') {
      void updateSettings({ dryRunHighRiskTools: false, twoPhaseWorkspaceWrites: true })
    } else {
      void updateSettings({ dryRunHighRiskTools: false, twoPhaseWorkspaceWrites: false })
    }
  }

  const writeModeOptions: Array<{ id: ExecutionWriteMode; label: string; desc: string }> = [
    {
      id: 'dry_run',
      label: locale === 'zh_CN' ? '预演模式' : 'Dry Run',
      desc:
        locale === 'zh_CN'
          ? '只输出不保存模式，用于验一下模型成色'
          : 'Output preview only without saving files'
    },
    {
      id: 'staging',
      label: locale === 'zh_CN' ? '暂存区模式' : 'Staging',
      desc:
        locale === 'zh_CN'
          ? 'AI改完文件，先过目再决定要不要留下'
          : 'Review AI file edits in staging before committing'
    },
    {
      id: 'unleash',
      label: locale === 'zh_CN' ? '解限模式' : 'Unleash',
      desc:
        locale === 'zh_CN'
          ? 'AI会直接把结果输出到工作区'
          : 'AI writes results directly into the workspace'
    }
  ]

  const currentWriteModeMeta =
    writeModeOptions.find((o) => o.id === activeWriteMode) || writeModeOptions[1]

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

  const handleVerifyChain = async () => {
    const res = await window.aritsia.security?.verifyAuditChain().catch(reportError)
    if (res) {
      setChainStatus(res)
      showToast(
        res.valid
          ? locale === 'zh_CN'
            ? `审计哈希链校验通过 (${res.checkedCount} 条)`
            : `Audit chain verified (${res.checkedCount} entries)`
          : locale === 'zh_CN'
            ? `审计链校验失败（第 ${res.checkedCount} 条）`
            : `Audit chain verification failed at entry ${res.checkedCount}`
      )
    }
  }

  const handleExportAudit = async () => {
    const res = await window.aritsia.security?.exportAuditReport(settings.redactPathsInLogs ?? true).catch(reportError)
    if (res && !res.canceled && res.outputPath) {
      showToast(
        locale === 'zh_CN'
          ? `已导出审计报告：${res.outputPath}`
          : `Exported audit report: ${res.outputPath}`
      )
    }
  }

  const handleExportSafeConfig = async () => {
    const res = await window.aritsia.security?.exportSafeConfig().catch(reportError)
    if (res && !res.canceled && res.outputPath) {
      showToast(
        locale === 'zh_CN'
          ? `已导出配置：${res.outputPath}`
          : `Exported config: ${res.outputPath}`
      )
    }
  }

  const handleImportSafeConfig = async () => {
    const res = await window.aritsia.security?.importSafeConfig().catch(reportError)
    if (res && !res.canceled) {
      if (res.settings) useAppStore.setState({ settings: res.settings })
      showToast(
        locale === 'zh_CN'
          ? `已导入 ${res.importedProviders ?? 0} 个供应商模板（请单独填入 API Key）`
          : `Imported ${res.importedProviders ?? 0} provider templates`
      )
    }
  }

  return (
    <div className="space-y-9">
      {/* 1. OS Secret Keystore Status & Config Export/Import (Items #18 & #19) */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>{locale === 'zh_CN' ? '密钥保护与配置迁移' : 'Secret Keystore & Config'}</span>
          </h2>
          {window.aritsia.security && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportSafeConfig()}
                className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[12px] text-white flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '导出配置' : 'Export Config'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleImportSafeConfig()}
                className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[12px] text-white flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '导入配置模板' : 'Import Config'}</span>
              </button>
            </div>
          )}
        </div>

        <div
          role="status"
          className={`p-3.5 rounded-xl border text-[12.5px] flex items-center gap-2.5 ${
            protectionFailed
              ? 'bg-red-500/15 border-red-500/35 text-red-200'
              : secretStatus?.available
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
          }`}
        >
          {protectionFailed ? (
            <ShieldAlert className="w-4 h-4 shrink-0 text-red-400" />
          ) : secretStatus?.available ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300" />
          )}
          <div>
            <div className="font-medium">
              {protectionFailed
                ? locale === 'zh_CN'
                  ? '加密系统出现故障，请谨慎开始工作'
                  : 'Key protection failed. Proceed with caution.'
                : !secretStatus
                  ? locale === 'zh_CN' ? '正在检查系统密钥库' : 'Checking OS keystore'
                  : secretStatus.available
                ? locale === 'zh_CN'
                  ? `系统密钥库已启用 (${secretStatus.backend.toUpperCase()})`
                  : `OS Secret Storage Active (${secretStatus.backend.toUpperCase()})`
                : locale === 'zh_CN'
                  ? '系统密钥库不可用（当前处于降级保护模式）'
                  : 'OS Keystore Unavailable (Fallback Mode)'}
            </div>
            {secretStatus?.warning && (
              <div className="text-[11.5px] opacity-80 mt-0.5">{secretStatus.warning}</div>
            )}
          </div>
        </div>
      </section>

      {/* 2. Security Settings — Agent Guardrails ONLY (Items #20 - #26) */}
      <section className="space-y-4">
        <h2 className="text-[14px] font-medium text-white">
          {locale === 'zh_CN' ? '安全设置' : 'Security Settings'}
        </h2>

        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-[13px] text-white">
                {locale === 'zh_CN' ? '重启后恢复只读' : 'Restore Read-Only on Restart'}
              </div>
              <div className="text-[11.5px] text-ag-muted">
                {locale === 'zh_CN'
                  ? '降低高权限意外删除文件的风险'
                  : 'Reduces the risk of accidental file deletion under elevated permissions'}
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={settings.resetControlModeOnRestart !== false}
              onChange={(val) => void updateSettings({ resetControlModeOnRestart: val })}
            />
          </div>

          {/* Items #22, #23, #24: 3-Way Horizontal Switch (预演模式 / 暂存区模式 / 解限模式) */}
          <div className="space-y-2">
            <div className="text-[13px] text-white">
              {locale === 'zh_CN' ? '文件写入策略' : 'Workspace Write Mode'}
            </div>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#13141a] border border-white/[0.08]">
              {writeModeOptions.map((opt) => {
                const active = opt.id === activeWriteMode
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectWriteMode(opt.id)}
                    className={`py-2 px-2.5 rounded-lg text-[12.5px] transition text-center ${
                      active
                        ? opt.id === 'unleash'
                          ? 'bg-rose-500/20 text-rose-200 font-medium'
                          : 'bg-white/[0.14] text-white font-medium'
                        : 'text-ag-secondary hover:text-white hover:bg-white/[0.04]'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            <div className="text-[11.5px] text-ag-muted">{currentWriteModeMeta.desc}</div>
          </div>

          {/* Item #25: Renamed, description removed */}
          <div className="flex items-center justify-between gap-4">
            <div className="text-[13px] text-white">
              {locale === 'zh_CN' ? '为PNG标注为AI生成' : 'Mark PNG as AI-Generated'}
            </div>
            <ToggleSwitch
              size="sm"
              checked={Boolean(settings.embedAiProvenanceMetadata)}
              onChange={(val) => void updateSettings({ embedAiProvenanceMetadata: val })}
            />
          </div>

          {/* Item #26: Renamed */}
          <div className="flex items-center justify-between gap-4">
            <div className="text-[13px] text-white">
              {locale === 'zh_CN' ? 'PNG导出附带AI生成水印' : 'Attach AI Watermark on PNG Export'}
            </div>
            <ToggleSwitch
              size="sm"
              checked={Boolean(settings.watermarkExportedImages)}
              onChange={(val) => void updateSettings({ watermarkExportedImages: val })}
            />
          </div>
        </div>
      </section>

      {/* 3. Agent Behavior Settings (Items #27 & #28) */}
      <section className="space-y-5">
        <h2 className="text-[14px] font-medium text-white">
          {locale === 'zh_CN' ? '智能体行为设置' : 'Agent Behavior Settings'}
        </h2>

        {/* Sub-header A: Context Compaction Strategy */}
        <div className="space-y-3">
          <div className="text-[12.5px] font-medium text-ag-text">
            {locale === 'zh_CN' ? '上下文压缩策略' : 'Context Compaction Strategy'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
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
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
                {locale === 'zh_CN' ? '始终保留置顶消息 (Pinned)' : 'Always preserve Pinned messages'}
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
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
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
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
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

        {/* Sub-header B: Unrestricted Mode Settings (Item #28) */}
        {!isAndroid && (
          <div className="space-y-2.5 pt-2">
            <div className="text-[12.5px] font-medium text-ag-text">
              {locale === 'zh_CN' ? '解除限制模式设置' : 'Unrestricted Mode Settings'}
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[12.5px] text-white">
                  {locale === 'zh_CN' ? '外部路径白名单' : 'External Path Allowlist'}
                </div>
                <div className="text-[11.5px] text-ag-muted">
                  {locale === 'zh_CN' ? '用于解除限制模式' : 'Used in Unrestricted Mode'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSaveAllowedDirs()}
                className="px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[11.5px] text-white shrink-0"
              >
                {locale === 'zh_CN' ? '保存白名单' : 'Save List'}
              </button>
            </div>
            <textarea
              rows={2}
              value={allowedDirsText}
              onChange={(e) => setAllowedDirsText(e.target.value)}
              placeholder="D:\ArtAssets\Shared"
              className="w-full px-3 py-2 rounded-[10px] bg-[#13141a] border border-ag-border text-[12px] font-mono text-white"
            />
          </div>
        )}
      </section>

      {/* 4. Network Request Privacy Audit (S13) */}
      {window.aritsia.security && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
              <Globe className="w-4 h-4 text-sky-400" />
              <span>{locale === 'zh_CN' ? '网络请求隐私审计' : 'Network Privacy Audit'}</span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void refreshAll()}
                aria-label={locale === 'zh_CN' ? '刷新审计' : 'Refresh audit'}
                className="p-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-ag-secondary"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={async () => {
                  await window.aritsia.security?.clearNetworkAudit().then(refreshAll).catch(reportError)
                }}
                className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-red-500/20 text-[11.5px] text-ag-secondary hover:text-red-300"
              >
                {locale === 'zh_CN' ? '清空' : 'Clear'}
              </button>
            </div>
          </div>
          <div className="max-h-[160px] overflow-y-auto rounded-xl border border-white/[0.07] divide-y divide-white/[0.05] text-[11.5px]">
            {netLogs.length === 0 ? (
              <div className="p-4 text-center text-ag-muted">
                {locale === 'zh_CN' ? '暂无外发请求记录' : 'No outbound requests recorded yet'}
              </div>
            ) : (
              netLogs.map((n) => (
                <div key={n.id} className="px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate text-white">
                    <span className="uppercase text-ag-accent mr-1.5">{n.kind}</span>
                    <span>{n.endpointHost}</span>
                    <span className="text-ag-muted ml-1.5">· {n.model}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-[10.5px]">
                    <span className={n.status === 'ok' ? 'text-emerald-300' : 'text-red-300'}>
                      {n.status === 'ok' ? (locale === 'zh_CN' ? '成功' : 'OK') : (locale === 'zh_CN' ? '失败' : 'Failed')}
                    </span>
                    <span className="text-ag-muted">
                      ≈ {(n.estimatedBytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* 5. Tamper-Evident Hash-Chained Audit Log (Item #30) */}
      {window.aritsia.security && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
              <FileSearch className="w-4 h-4 text-amber-300" />
              <span>
                {locale === 'zh_CN'
                  ? `防篡改安全审计日志 (${auditLogs.length})`
                  : `Tamper-Evident Audit Log (${auditLogs.length})`}
              </span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleVerifyChain()}
                className="px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[11.5px] text-white flex items-center gap-1"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>{locale === 'zh_CN' ? '校验完整性' : 'Verify Chain'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportAudit()}
                className="px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[11.5px] text-white flex items-center gap-1"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '导出报告' : 'Export Report'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await window.aritsia.security?.clearAuditLogs().then(async () => {
                    setChainStatus(null)
                    await refreshAll()
                  }).catch(reportError)
                }}
                className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-red-500/20 text-[11.5px] text-ag-secondary hover:text-red-300"
              >
                {locale === 'zh_CN' ? '清空' : 'Clear'}
              </button>
            </div>
          </div>

          {chainStatus && (
            <div
              className={`px-3 py-1.5 rounded-lg text-[11.5px] flex items-center gap-1.5 ${
                chainStatus.valid
                  ? 'bg-emerald-500/10 text-emerald-300'
                  : 'bg-red-500/15 text-red-300'
              }`}
            >
              {chainStatus.valid ? (
                <ShieldCheck className="w-3.5 h-3.5" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5" />
              )}
              <span>
                {chainStatus.valid
                  ? `SHA-256 chain valid across ${chainStatus.checkedCount} entries`
                  : `Integrity mismatch at entry ${chainStatus.brokenAtId}`}
              </span>
            </div>
          )}

          <div className="max-h-[210px] overflow-y-auto rounded-xl border border-white/[0.07] divide-y divide-white/[0.05] text-[11.5px]">
            {auditLogs.length === 0 ? (
              <div className="p-4 text-center text-ag-muted">
                {locale === 'zh_CN' ? '暂无高危/写入审计记录' : 'No audit events recorded yet'}
              </div>
            ) : (
              auditLogs.map((log) => (
                <div key={log.id} className="px-3 py-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-white">
                      [{log.category}] {log.action}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] ${
                        log.outcome === 'blocked' || log.outcome === 'error'
                          ? 'bg-red-500/20 text-red-300'
                          : log.outcome === 'confirmed'
                            ? 'bg-amber-500/20 text-amber-200'
                            : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {log.outcome}
                    </span>
                  </div>
                  <div className="text-ag-secondary break-all">{log.summary}</div>
                  <div className="text-[10px] text-ag-muted font-mono">
                    {new Date(log.timestamp).toLocaleString()} · #{log.hash?.slice(0, 12)}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  )
}
