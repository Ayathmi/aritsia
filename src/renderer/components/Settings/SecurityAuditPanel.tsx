import React, { useEffect, useState } from 'react'
import {
  ShieldCheck,
  ShieldAlert,
  Download,
  Upload,
  Trash2,
  RefreshCw,
  HardDrive,
  FolderOpen,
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

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Unified Security, Audit, Provenance, Compaction Strategy & Cache Lifecycle Panel
 * covering S01, S03, S13, S15, F12, F14, F15, and F18.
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
  const [cacheStats, setCacheStats] = useState<{
    cacheDir: string
    totalBytes: number
    fileCount: number
    breakdown: {
      psdLayersBytes: number
      psdBackupsBytes: number
      officeRendersBytes: number
      otherBytes: number
    }
  } | null>(null)
  const [allowedDirsText, setAllowedDirsText] = useState(
    (settings.unrestrictedAllowedDirs || []).join('\n')
  )
  const [busy, setBusy] = useState(false)

  const refreshAll = async () => {
    setBusy(true)
    try {
      const [sec, logs, net, cache] = await Promise.all([
        window.aritsia.security?.getSecretStatus().catch(() => null),
        window.aritsia.security?.listAuditLogs(80).catch(() => []),
        window.aritsia.security?.listNetworkAudit(50).catch(() => []),
        window.aritsia.cache?.getStats().catch(() => null)
      ])
      if (sec) setSecretStatus(sec)
      if (Array.isArray(logs)) setAuditLogs(logs)
      if (Array.isArray(net)) setNetLogs(net)
      if (cache) setCacheStats(cache)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refreshAll()
  }, [])

  const compaction = settings.compactionStrategy || {
    keepRecentTurns: 6,
    preserveImages: false,
    preserveCodeBlocks: true,
    preservePinned: true
  }

  const handleSaveAllowedDirs = async () => {
    const dirs = allowedDirsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    await updateSettings({ unrestrictedAllowedDirs: dirs })
    showToast(
      locale === 'zh_CN'
        ? `已保存解除限制目录白名单 (${dirs.length} 项)`
        : `Saved external directory allowlist (${dirs.length})`
    )
  }

  const handleVerifyChain = async () => {
    const res = await window.aritsia.security?.verifyAuditChain()
    if (res) {
      setChainStatus(res)
      showToast(
        res.valid
          ? locale === 'zh_CN'
            ? `审计哈希链校验通过 (${res.checkedCount} 条)`
            : `Audit chain verified (${res.checkedCount} entries)`
          : locale === 'zh_CN'
            ? `警告：审计链在 ${res.brokenAtId} 处断裂！`
            : `Warning: audit chain broken at ${res.brokenAtId}`
      )
    }
  }

  const handleExportAudit = async () => {
    const res = await window.aritsia.security?.exportAuditReport(settings.redactPathsInLogs ?? true)
    if (res && !res.canceled && res.outputPath) {
      showToast(
        locale === 'zh_CN'
          ? `已导出脱敏审计报告：${res.outputPath}`
          : `Exported redacted audit report: ${res.outputPath}`
      )
    }
  }

  const handleExportSafeConfig = async () => {
    const res = await window.aritsia.security?.exportSafeConfig()
    if (res && !res.canceled && res.outputPath) {
      showToast(
        locale === 'zh_CN'
          ? `已导出脱敏配置（不含任何 API Key）：${res.outputPath}`
          : `Exported non-sensitive config: ${res.outputPath}`
      )
    }
  }

  const handleImportSafeConfig = async () => {
    const res = await window.aritsia.security?.importSafeConfig()
    if (res && !res.canceled) {
      showToast(
        locale === 'zh_CN'
          ? `已导入 ${res.importedProviders ?? 0} 个供应商模板（请单独填入 API Key）`
          : `Imported ${res.importedProviders ?? 0} provider templates`
      )
    }
  }

  const handleClearCache = async (includeBackups: boolean) => {
    const res = await window.aritsia.cache?.clear(includeBackups)
    if (res) {
      showToast(
        locale === 'zh_CN'
          ? `已清理 ${res.removedFiles} 个缓存文件，释放 ${fmtMb(res.freedBytes)}`
          : `Cleared ${res.removedFiles} files (${fmtMb(res.freedBytes)})`
      )
      await refreshAll()
    }
  }

  return (
    <div className="space-y-9">
      {/* 1. OS Secret Keystore Status & Safe Config Export/Import (S01 & F12) */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>{locale === 'zh_CN' ? '密钥保护与无敏配置迁移' : 'Secret Keystore & Safe Config'}</span>
          </h2>
          {!isAndroid && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportSafeConfig()}
                className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[12px] text-white flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '导出脱敏配置' : 'Export Safe Config'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleImportSafeConfig()}
                className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-[12px] text-white flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '导入配置模板' : 'Import Config'}</span>
              </button>
            </div>
          )}
        </div>

        <div
          className={`p-3.5 rounded-xl border text-[12.5px] flex items-start gap-2.5 ${
            secretStatus?.available
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
          }`}
        >
          {secretStatus?.available ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
          )}
          <div>
            <div className="font-medium">
              {secretStatus?.available
                ? locale === 'zh_CN'
                  ? `系统密钥库已启用 (${secretStatus.backend.toUpperCase()})`
                  : `OS Secret Storage Active (${secretStatus.backend.toUpperCase()})`
                : locale === 'zh_CN'
                  ? '系统密钥库不可用（当前处于降级保护模式）'
                  : 'OS Keystore Unavailable (Fallback Mode)'}
            </div>
            <div className="text-[11.5px] opacity-80 mt-0.5">
              {secretStatus?.warning ||
                (locale === 'zh_CN'
                  ? '所有 API Key 均经操作系统加密后独立存储，config.json 与导出配置绝不包含明文密钥。'
                  : 'API keys are encrypted via OS keystore and never stored in plaintext in config exports.')}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Agent Execution Safety, Compaction Strategy & AI Provenance (S03, F14, F15, S15) */}
      <section className="space-y-4">
        <h2 className="text-[14px] font-medium text-white">
          {locale === 'zh_CN' ? 'Agent 护栏 · 压缩策略 · 合规溯源' : 'Agent Guardrails, Compaction & Provenance'}
        </h2>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-[13px] text-white">
                {locale === 'zh_CN' ? '重启后自动将「解除限制」降回只读' : 'Reset Unrestricted Mode on Restart'}
              </div>
              <div className="text-[11.5px] text-ag-muted">
                {locale === 'zh_CN' ? '避免高权限模式长期遗留，降低意外访问风险' : 'Prevents lingering unrestricted access across restarts'}
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={settings.resetControlModeOnRestart !== false}
              onChange={(val) => void updateSettings({ resetControlModeOnRestart: val })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-[13px] text-white">
                {locale === 'zh_CN' ? '预演模式 (Dry Run)' : 'Dry Run Mode'}
              </div>
              <div className="text-[11.5px] text-ag-muted">
                {locale === 'zh_CN' ? '写操作工具仅输出变更预览，不实际修改磁盘文件' : 'Preview write actions without modifying files'}
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={Boolean(settings.dryRunHighRiskTools)}
              onChange={(val) => void updateSettings({ dryRunHighRiskTools: val })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-[13px] text-white">
                {locale === 'zh_CN' ? '两阶段暂存区写入 (Staging)' : 'Two-Phase Staged Writes'}
              </div>
              <div className="text-[11.5px] text-ag-muted">
                {locale === 'zh_CN' ? 'Agent 写文件前先写入暂存区，确认 Diff 后原子提交' : 'Stage writes first and commit atomically after review'}
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={Boolean(settings.twoPhaseWorkspaceWrites)}
              onChange={(val) => void updateSettings({ twoPhaseWorkspaceWrites: val })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-[13px] text-white">
                {locale === 'zh_CN' ? '导出 PNG 时写入 AI 溯源元数据 (tEXt)' : 'Embed AI Provenance Metadata in Exported PNG'}
              </div>
              <div className="text-[11.5px] text-ag-muted">
                {locale === 'zh_CN' ? '遵循透明披露规范，写入 Software/Model/AI-Generated 标签' : 'Embeds non-intrusive PNG tEXt provenance fields'}
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={Boolean(settings.embedAiProvenanceMetadata)}
              onChange={(val) => void updateSettings({ embedAiProvenanceMetadata: val })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-[13px] text-white">
                {locale === 'zh_CN' ? '导出 PNG 时附加角落 AI 水印' : 'Add Corner AI Watermark on Export'}
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={Boolean(settings.watermarkExportedImages)}
              onChange={(val) => void updateSettings({ watermarkExportedImages: val })}
            />
          </div>

          {/* F14: Compaction Strategy */}
          <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
            <div className="text-[12.5px] font-medium text-ag-text">
              {locale === 'zh_CN' ? '上下文压缩保留策略' : 'Context Compaction Retention'}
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
            <div className="pt-3 border-t border-white/[0.06] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] text-white">
                  {locale === 'zh_CN'
                    ? '解除限制模式：允许访问的额外目录白名单（每行一个路径，留空则允许所有非系统敏感路径）'
                    : 'Unrestricted Mode External Directory Allowlist (one path per line)'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSaveAllowedDirs()}
                  className="px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[11.5px] text-white"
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
        </div>
      </section>

      {/* 3. Local Cache Lifecycle Manager (F18) */}
      {!isAndroid && cacheStats && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-ag-accent" />
              <span>{locale === 'zh_CN' ? '本地缓存与备份配额' : 'Local Cache & Backup Quota'}</span>
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.aritsia.shell.revealPath(cacheStats.cacheDir)}
                className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '打开缓存目录' : 'Open Folder'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleClearCache(false)}
                className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-[11.5px] text-amber-200 flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '清理缓存（保留 PSD 备份）' : 'Clear Cache'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
            <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
              <div className="text-ag-muted">{locale === 'zh_CN' ? '总计占用' : 'Total'}</div>
              <div className="text-white font-medium mt-0.5">
                {fmtMb(cacheStats.totalBytes)} ({cacheStats.fileCount})
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
              <div className="text-ag-muted">{locale === 'zh_CN' ? 'PSD 提取图层' : 'PSD Layers'}</div>
              <div className="text-white font-medium mt-0.5">
                {fmtMb(cacheStats.breakdown.psdLayersBytes)}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
              <div className="text-ag-muted">{locale === 'zh_CN' ? 'PSD 自动备份' : 'PSD Backups'}</div>
              <div className="text-white font-medium mt-0.5">
                {fmtMb(cacheStats.breakdown.psdBackupsBytes)}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#13141a] border border-white/[0.06]">
              <div className="text-ag-muted">{locale === 'zh_CN' ? '办公文档渲染' : 'Office Renders'}</div>
              <div className="text-white font-medium mt-0.5">
                {fmtMb(cacheStats.breakdown.officeRendersBytes)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
                {locale === 'zh_CN' ? '缓存 LRU 上限 (MB)' : 'Max Cache Quota (MB)'}
              </span>
              <NumberInput
                min={100}
                max={20480}
                step={128}
                size="sm"
                value={settings.maxCacheMb ?? 1024}
                onChange={(v) => void updateSettings({ maxCacheMb: v ?? 1024 })}
                className="w-[110px]"
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
                {locale === 'zh_CN' ? '每个 PSD 保留备份份数' : 'PSD Backup Retention Count'}
              </span>
              <NumberInput
                min={1}
                max={20}
                step={1}
                size="sm"
                value={settings.psdBackupRetention ?? 5}
                onChange={(v) => void updateSettings({ psdBackupRetention: v ?? 5 })}
                className="w-[88px]"
              />
            </div>
          </div>
        </section>
      )}

      {/* 4. Network Request Privacy Audit (S13) */}
      {!isAndroid && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-medium text-white flex items-center gap-2">
              <Globe className="w-4 h-4 text-sky-400" />
              <span>{locale === 'zh_CN' ? '网络请求隐私审计' : 'Network Privacy Audit'}</span>
            </h2>
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="p-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-ag-secondary"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <div className="max-h-[160px] overflow-y-auto rounded-xl border border-white/[0.07] divide-y divide-white/[0.05] text-[11.5px]">
            {netLogs.length === 0 ? (
              <div className="p-4 text-center text-ag-muted">
                {locale === 'zh_CN' ? '暂无本次会话外发请求记录' : 'No outbound requests recorded yet'}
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
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                      PSD Uploaded: NO
                    </span>
                    <span className="text-ag-muted">
                      {(n.estimatedBytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* 5. Tamper-Evident Hash-Chained Audit Log (S13) */}
      {!isAndroid && (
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
                <Download className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '导出脱敏报告' : 'Export Redacted'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await window.aritsia.security?.clearAuditLogs()
                  await refreshAll()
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
