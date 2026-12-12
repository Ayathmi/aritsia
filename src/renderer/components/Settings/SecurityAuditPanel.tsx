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

  const security = window.aritsia.security
  const reportError = (error: unknown) => showToast(error instanceof Error ? error.message : String(error))

  const refreshAll = async () => {
    setBusy(true)
    try {
      await Promise.all([
        security.getSecretStatus().then(setSecretStatus),
        security.listAuditLogs(80).then(setAuditLogs),
        security.listNetworkAudit(50).then(setNetLogs)
      ])
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refreshAll()
    return security.onSecretStatusChanged(() => void refreshAll())
  }, [security])

  const protectionFailed = secretStatus?.failed === true || (isAndroid && secretStatus?.available === false)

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

  const handleVerifyChain = async () => {
    const res = await security.verifyAuditChain().catch(reportError)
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
    const res = await security.exportAuditReport(settings.redactPathsInLogs ?? true).catch(reportError)
    if (res && !res.canceled && res.outputPath) {
      showToast(
        locale === 'zh_CN'
          ? `已导出审计报告：${res.outputPath}`
          : `Exported audit report: ${res.outputPath}`
      )
    }
  }

  const handleExportSafeConfig = async () => {
    const res = await security.exportSafeConfig().catch(reportError)
    if (res && !res.canceled && res.outputPath) {
      showToast(
        locale === 'zh_CN'
          ? `已导出配置：${res.outputPath}`
          : `Exported config: ${res.outputPath}`
      )
    }
  }

  const handleImportSafeConfig = async () => {
    const res = await security.importSafeConfig().catch(reportError)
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
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-ag-secondary" />
            <span>{locale === 'zh_CN' ? '密钥保护与配置迁移' : 'Secret Keystore & Config'}</span>
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleExportSafeConfig()}
              className="ag-toolbar-action"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '导出配置' : 'Export Config'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleImportSafeConfig()}
              className="ag-toolbar-action"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{locale === 'zh_CN' ? '导入配置模板' : 'Import Config'}</span>
            </button>
          </div>
        </div>

        <div
          role="status"
          className={`text-[13px] flex items-start gap-2.5 leading-relaxed ${
            protectionFailed
              ? 'text-ag-danger'
              : secretStatus?.available
              ? 'text-ag-success'
              : 'text-ag-warn'
          }`}
        >
          {protectionFailed ? (
            <ShieldAlert className="size-4 shrink-0 mt-0.5" />
          ) : secretStatus?.available ? (
            <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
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
                  ? '系统密钥库不可用'
                  : 'OS Keystore Unavailable'}
            </div>
            {secretStatus?.warning && (
              <div className="text-[11.5px] opacity-80 mt-0.5">{secretStatus.warning}</div>
            )}
          </div>
        </div>
      </section>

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

          <div className="space-y-2">
            <div className="text-[13px] text-white">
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
                    className={`border-b-2 px-1 py-2 text-[13px] transition ${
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
              {settings.enableOfficeTools && activeWriteMode !== 'unleash' && (
                locale === 'zh_CN'
                  ? '「自动生成」档位下，内置办公文档工具直接操作工作区副本，无需批准。'
                  : ' In Auto Generate, built-in Office tools work on workspace copies without approval.'
              )}
            </p>
          </div>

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
                className="ag-toolbar-action shrink-0"
              >
                {locale === 'zh_CN' ? '保存白名单' : 'Save List'}
              </button>
            </div>
            <textarea
              rows={2}
              value={allowedDirsText}
              onChange={(e) => setAllowedDirsText(e.target.value)}
              placeholder="D:\ArtAssets\Shared"
              className="w-full px-3 py-2 rounded-md bg-ag-surface border border-ag-border text-xs font-mono text-ag-text"
            />
          </div>
        )}
      </section>

      {/* 4. Network Request Privacy Audit (S13) */}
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
              className="ag-toolbar-action"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={async () => {
                await security.clearNetworkAudit().then(refreshAll).catch(reportError)
              }}
              className="ag-toolbar-action"
            >
              {locale === 'zh_CN' ? '清空' : 'Clear'}
            </button>
          </div>
        </div>
        <div className="max-h-[160px] overflow-y-auto border-y border-ag-border divide-y divide-ag-border text-xs [overflow-wrap:anywhere]">
          {netLogs.length === 0 ? (
            <div className="p-4 text-center text-ag-muted">
              {locale === 'zh_CN' ? '暂无外发请求记录' : 'No outbound requests recorded yet'}
            </div>
          ) : (
            netLogs.map((n) => (
              <div key={n.id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0 text-ag-text">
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
                await security.clearAuditLogs().then(async () => {
                  setChainStatus(null)
                  await refreshAll()
                }).catch(reportError)
              }}
              className="ag-toolbar-action"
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

        <div className="max-h-[210px] overflow-y-auto border-y border-ag-border divide-y divide-ag-border text-xs [overflow-wrap:anywhere]">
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
                    className={`shrink-0 text-[11px] font-medium ${
                      log.outcome === 'blocked' || log.outcome === 'error'
                        ? 'text-ag-danger'
                        : log.outcome === 'confirmed'
                          ? 'text-ag-warn'
                          : 'text-ag-success'
                    }`}
                  >
                    {log.outcome}
                  </span>
                </div>
                <div className="text-ag-secondary [overflow-wrap:anywhere]">{log.summary}</div>
                <div className="text-[10px] text-ag-muted font-mono">
                  {new Date(log.timestamp).toLocaleString()} · #{log.hash?.slice(0, 12)}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
