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
  Locale,
  NetworkAuditEntry,
  SecretProtectionStatus
} from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { ToggleSwitch } from '../ui/ToggleSwitch'

export const SecurityAuditPanel: React.FC<{ locale: Locale }> = ({ locale }) => {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const isAndroid = window.aritsia.platform === 'android'

  const [secretStatus, setSecretStatus] = useState<SecretProtectionStatus | null>(null)
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([])
  const [chainStatus, setChainStatus] = useState<{
    valid: boolean
    checkedCount: number
    brokenAtId?: string
  } | null>(null)
  const [netLogs, setNetLogs] = useState<NetworkAuditEntry[]>([])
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
    <>
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-[14px] font-medium text-ag-text flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-ag-secondary" />
            <span>{locale === 'zh_CN' ? '密钥保护与配置迁移' : 'Secret Keystore & Config'}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => void handleExportSafeConfig()}
              className="md-button"
            >
              <Upload className="size-[18px]" />
              <span>{locale === 'zh_CN' ? '导出配置' : 'Export Config'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleImportSafeConfig()}
              className="md-button md-tonal"
            >
              <Download className="size-[18px]" />
              <span>{locale === 'zh_CN' ? '导入配置模板' : 'Import Config'}</span>
            </button>
          </div>
        </div>

        <div
          role="status"
          className={`text-sm flex items-start gap-2.5 leading-relaxed ${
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
              <div className="text-xs opacity-80 mt-0.5">{secretStatus.warning}</div>
            )}
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-[14px] font-medium text-ag-text">
          {locale === 'zh_CN' ? '安全设置' : 'Security Settings'}
        </h2>

        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm text-ag-text">
                {locale === 'zh_CN' ? '重启后恢复只读' : 'Restore Read-Only on Restart'}
              </div>
              <div className="text-xs text-ag-muted">
                {locale === 'zh_CN'
                  ? '降低高权限意外删除文件的风险'
                  : 'Reduces the risk of accidental file deletion under elevated permissions'}
              </div>
            </div>
            <ToggleSwitch
              ariaLabel={locale === 'zh_CN' ? '重启后恢复只读' : 'Restore Read-Only on Restart'}
              checked={settings.resetControlModeOnRestart !== false}
              onChange={(val) => void updateSettings({ resetControlModeOnRestart: val })}
            />
          </div>

        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[14px] font-medium text-ag-text flex items-center gap-2">
            <Globe className="w-4 h-4 text-ag-accent" />
            <span>{locale === 'zh_CN' ? '网络请求隐私审计' : 'Network Privacy Audit'}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => void refreshAll()}
              aria-label={locale === 'zh_CN' ? '刷新审计' : 'Refresh audit'}
              className="md-icon-button"
            >
              <RefreshCw className={`size-[18px] ${busy ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={async () => {
                await security.clearNetworkAudit().then(refreshAll).catch(reportError)
              }}
              className="md-button md-danger"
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
                  <span className={n.status === 'ok' ? 'text-ag-success' : 'text-ag-danger'}>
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
          <h2 className="text-[14px] font-medium text-ag-text flex items-center gap-2">
            <FileSearch className="w-4 h-4 text-ag-warn" />
            <span>
              {locale === 'zh_CN'
                ? `安全审计日志 (${auditLogs.length})`
                : `Security Audit Log (${auditLogs.length})`}
            </span>
          </h2>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => void handleVerifyChain()}
              className="md-button"
            >
              <ShieldCheck className="size-[18px] text-ag-success" />
              <span>{locale === 'zh_CN' ? '校验完整性' : 'Verify Chain'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportAudit()}
              className="md-button"
            >
              <Upload className="size-[18px]" />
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
              className="md-button md-danger"
            >
              {locale === 'zh_CN' ? '清空' : 'Clear'}
            </button>
          </div>
        </div>

        {chainStatus && (
          <div
            className={`px-3 py-1.5 rounded-lg dark:bg-ag-hover text-xs flex items-center gap-1.5 ${
              chainStatus.valid
                ? 'bg-ag-success/10 text-ag-success'
                : 'bg-ag-danger/15 text-ag-danger'
            }`}
          >
            {chainStatus.valid ? (
              <ShieldCheck className="size-[18px]" />
            ) : (
              <ShieldAlert className="size-[18px]" />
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
                  <span className="font-medium text-ag-text">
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
    </>
  )
}
