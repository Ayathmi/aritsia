import React, { useEffect, useState } from 'react'
import {
  ShieldCheck,
  ShieldAlert,
  Download,
  Upload,
  RefreshCw,
  FileSearch,
  Trash2,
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
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { ChatDialog } from '../Chat/ChatDialog'
import { MenuSelect } from '../ui/MenuSelect'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { AuditRequests } from './AuditRequests'

export const SecurityAuditPanel: React.FC<{ locale: Locale }> = ({ locale }) => {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const isAndroid = window.aritsia.platform === 'android'

  const [secretStatus, setSecretStatus] = useState<SecretProtectionStatus | null>(null)
  const [records, setRecords] = useState<Array<AuditLogEntry | NetworkAuditEntry>>([])
  const [chainStatus, setChainStatus] = useState<{
    valid: boolean
    checkedCount: number
    brokenAtId?: string
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [clearScope, setClearScope] = useState<string>()
  const zh = locale === 'zh_CN'
  const dismissClear = () => setClearScope(undefined)
  useAndroidBackHandler(!!clearScope, dismissClear)

  const security = window.aritsia.security
  const reportError = (error: unknown) => showToast(error instanceof Error ? error.message : String(error))

  const refreshAll = async () => {
    setBusy(true)
    try {
      const [events, requests] = await Promise.all([
        security.listAuditLogs(200),
        security.listNetworkAudit(200)
      ])
      setRecords([...events, ...requests])
      setChainStatus(null)
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const refresh = () => {
      void security.getSecretStatus().then(setSecretStatus).catch(reportError)
      void refreshAll()
    }
    refresh()
    return security.onSecretStatusChanged(refresh)
  }, [security])

  const clearRecords = async () => {
    dismissClear()
    setBusy(true)
    try {
      if (clearScope !== 'network') await security.clearAuditLogs()
      if (clearScope !== 'events') await security.clearNetworkAudit()
    } catch (error) {
      reportError(error)
    } finally {
      await refreshAll()
    }
  }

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
          <h2 className="flex items-center gap-2">
            <FileSearch className="size-4 text-ag-secondary" aria-hidden />
            {zh ? '安全审计日志' : 'Security Audit Log'}
          </h2>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button" onClick={() => void refreshAll()} disabled={busy}
              aria-label={zh ? '刷新审计' : 'Refresh audit'} className="md-icon-button"
            >
              <RefreshCw className={'size-[18px] ' + (busy ? 'animate-spin' : '')} />
            </button>
            <button type="button" onClick={() => void handleVerifyChain()} disabled={busy} className="md-button md-compact">
              <ShieldCheck className="size-[18px]" />
              {zh ? '校验完整性' : 'Verify chain'}
            </button>
            <button type="button" onClick={() => void handleExportAudit()} disabled={busy} className="md-button md-compact">
              <Upload className="size-[18px]" />
              {zh ? '导出报告' : 'Export report'}
            </button>
            <button type="button" className="md-icon-button md-danger" aria-label={zh ? '清空日志' : 'Clear logs'}
              disabled={busy || !records.length} onClick={() => setClearScope('all')}>
              <Trash2 className="size-[18px]" />
            </button>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-ag-secondary">
          {zh
            ? '点击记录查看详情。脱敏后的请求体和响应摘要仅在本次运行中保留，网络请求和安全事件各限最近 200 条。导出报告不包含这些正文。'
            : 'Select a row for details. Redacted request bodies and response summaries stay in memory for this run only, up to 200 network requests and 200 audit events. Reports exclude these bodies.'}
        </p>
        {chainStatus && (
          <p role="status" className={'flex items-center gap-2 text-xs ' + (chainStatus.valid ? 'text-ag-success' : 'text-ag-danger')}>
            {chainStatus.valid ? <ShieldCheck className="size-4" /> : <ShieldAlert className="size-4" />}
            {chainStatus.valid
              ? (zh ? '安全事件校验通过，共 ' + chainStatus.checkedCount + ' 条' : 'Audit chain verified across ' + chainStatus.checkedCount + ' events')
              : (zh ? '安全事件校验失败，记录 ' : 'Integrity check failed at event ') + (chainStatus.brokenAtId || chainStatus.checkedCount)}
          </p>
        )}
        <AuditRequests locale={locale} entries={records} />
      </section>
      {clearScope && (
        <ChatDialog role="alertdialog" icon={Trash2} title={zh ? '清空日志' : 'Clear logs'} className="max-w-md" onClose={dismissClear}>
          <div className="space-y-4 px-4 pb-4 sm:px-6">
            <p className="text-sm text-ag-secondary">
              {zh ? '将永久删除所选范围的全部日志，包括筛选中隐藏的记录。' : 'This permanently deletes all logs in the selected scope, including hidden rows.'}
            </p>
            <MenuSelect label={zh ? '清空范围' : 'Clear scope'} value={clearScope} onChange={setClearScope} options={[
              { value: 'all', label: zh ? '全部日志' : 'All logs' },
              { value: 'network', label: zh ? '模型通信与网络请求' : 'Model and network requests' },
              { value: 'events', label: zh ? '工具调用、提权请求与安全事件' : 'Tools, approvals and security events' }
            ]} />
            <div className="flex justify-end gap-2">
              <button type="button" className="md-button" onClick={dismissClear}>{zh ? '取消' : 'Cancel'}</button>
              <button type="button" className="md-button md-filled md-danger" onClick={() => void clearRecords()}>{zh ? '清空' : 'Clear'}</button>
            </div>
          </div>
        </ChatDialog>
      )}
    </>
  )
}
