import { useEffect, useState } from 'react'
import { HardDrive, RefreshCw, FolderOpen, CheckCircle2, AlertCircle, Loader2, Trash2 } from 'lucide-react'
import type { Locale } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { NumberInput } from '../ui/NumberInput'
import type { AritsiaBridge } from '@shared/bridge-types'

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type CacheStats = Awaited<ReturnType<NonNullable<AritsiaBridge['cache']>['getStats']>>

export function useStorage(locale: Locale) {
  const migrateStorage = useAppStore((s) => s.migrateStorage)
  const showToast = useAppStore((s) => s.showToast)
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null)
  const [migrating, setMigrating] = useState(false)
  const [migrateMsg, setMigrateMsg] = useState<string | null>(null)

  useEffect(() => {
    void window.aritsia.cache
      ?.getStats()
      .then((c) => {
        if (c) setCacheStats(c)
      })
      .catch(() => {})
  }, [])

  const handleChangeStorage = async () => {
    const picked = await window.aritsia.dialog.pickFolders(false)
    if (!picked[0]) return
    setMigrating(true)
    setMigrateMsg(t(locale, 'storageMigrating'))
    try {
      const updated = await migrateStorage(picked[0])
      setMigrateMsg(t(locale, 'storageMigrated', { path: updated.storageRoot }))
      showToast(t(locale, 'storageMigrated', { path: updated.storageRoot }))
    } catch (err) {
      setMigrateMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setMigrating(false)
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
      const next = await window.aritsia.cache?.getStats().catch(() => null)
      if (next) setCacheStats(next)
    }
  }
  return { cacheStats, migrating, migrateMsg, handleChangeStorage, handleClearCache }
}

export function StoragePanel({ locale, storage }: { locale: Locale; storage: ReturnType<typeof useStorage> }) {
  const settings = useAppStore((s) => s.settings)!
  const pythonStatus = useAppStore((s) => s.pythonStatus)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const refreshPythonStatus = useAppStore((s) => s.refreshPythonStatus)
  const pathSep = window.aritsia.platform === 'win32' ? '\\' : '/'
  const { cacheStats, migrating, migrateMsg, handleChangeStorage, handleClearCache } = storage
  return (
    <>
      <section className="space-y-4">
        <h2 className="text-[14px] font-medium text-ag-text">
          {t(locale, 'storageLocationLabel')}
        </h2>
        <p className="text-sm text-ag-secondary leading-relaxed">
          {t(locale, 'storageLocationDesc')}
        </p>
        <p className="text-sm text-ag-warn leading-relaxed">
          {t(locale, 'storageLocationWarning')}
        </p>

        <div className="flex items-center gap-2 pt-2">
          <input
            aria-label={t(locale, 'storageLocationLabel')}
            type="text"
            readOnly
            value={settings.storageRoot}
            className="md-field flex-1 min-w-0 font-mono"
          />
          <button
            type="button"
            disabled={migrating}
            onClick={handleChangeStorage}
            className="md-button md-filled shrink-0"
          >
            {migrating ? (
              <Loader2 className="size-[18px] animate-spin" />
            ) : (
              <FolderOpen className="size-[18px]" />
            )}
            <span>{t(locale, 'storageChangeBtn')}</span>
          </button>
        </div>

        {migrateMsg && (
          <div className="text-xs text-ag-accent py-1">
            {migrateMsg}
          </div>
        )}

        <div className="pt-2 text-xs font-mono text-ag-muted space-y-1">
          <div>
            {settings.storageRoot}
            {pathSep}chat{pathSep}&lt;Workspace&gt;{pathSep}&lt;Session&gt;
          </div>
          <div>
            {settings.storageRoot}
            {pathSep}generated{pathSep}&lt;Workspace&gt;
          </div>
        </div>
      </section>

      {cacheStats && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-[14px] font-medium text-ag-text flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-ag-accent" />
              <span>{locale === 'zh_CN' ? '缓存与备份' : 'Cache & Backups'}</span>
            </h2>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => window.aritsia.shell.revealPath(cacheStats.cacheDir)}
                className="md-button"
              >
                <FolderOpen className="size-[18px]" />
                <span>{locale === 'zh_CN' ? '打开缓存目录' : 'Open Folder'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleClearCache(false)}
                className="md-button md-danger"
              >
                <Trash2 className="size-[18px]" />
                <span>{locale === 'zh_CN' ? '清理缓存（保留 PSD 备份）' : 'Clear Cache'}</span>
              </button>
            </div>
          </div>

          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-y border-ag-border py-4">
            {[
              [locale === 'zh_CN' ? '总计占用' : 'Total', `${fmtMb(cacheStats.totalBytes)} (${cacheStats.fileCount})`],
              [locale === 'zh_CN' ? 'PSD 提取图层' : 'PSD Layers', fmtMb(cacheStats.breakdown.psdLayersBytes)],
              [locale === 'zh_CN' ? 'PSD 自动备份' : 'PSD Backups', fmtMb(cacheStats.breakdown.psdBackupsBytes)],
              [locale === 'zh_CN' ? '办公文档渲染' : 'Office Renders', fmtMb(cacheStats.breakdown.officeRendersBytes)]
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-ag-secondary">{label}</dt>
                <dd className="mt-1 font-medium tabular-nums text-ag-text">{value}</dd>
              </div>
            ))}
          </dl>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-ag-secondary">
                {locale === 'zh_CN' ? '缓存 LRU 上限 (MB)' : 'Max Cache Quota (MB)'}
              </span>
              <NumberInput
                ariaLabel={locale === 'zh_CN' ? '缓存 LRU 上限 (MB)' : 'Max Cache Quota (MB)'}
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
                ariaLabel={locale === 'zh_CN' ? '每个 PSD 保留备份份数' : 'PSD Backup Retention Count'}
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

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-[14px] font-medium text-ag-text">
            {pythonStatus?.ready ? (
              <CheckCircle2 className="w-4 h-4 text-ag-success" />
            ) : (
              <AlertCircle className="w-4 h-4 text-ag-danger" />
            )}
            <span>
              {pythonStatus?.ready
                ? t(locale, 'pythonStatusReady')
                : t(locale, 'pythonStatusError')}
            </span>
          </div>
          <button
            type="button"
            onClick={refreshPythonStatus}
            className="md-button"
          >
            <RefreshCw className="size-[18px]" />
            <span>{locale === 'zh_CN' ? '刷新' : 'Refresh'}</span>
          </button>
        </div>

        <div className="space-y-1.5 text-[12px] font-mono text-ag-secondary pt-1">
          <div>Python: {pythonStatus?.pythonVersion || 'N/A'}</div>
          <div>Pillow: {pythonStatus?.pillowVersion || 'N/A'}</div>
          <div>psd-tools: {pythonStatus?.psdToolsVersion || 'N/A'}</div>
          <div className="break-all text-ag-muted">
            Path: {pythonStatus?.pythonPath || 'N/A'}
          </div>
          {pythonStatus?.error && (
            <div className="text-ag-danger pt-1">Error: {pythonStatus.error}</div>
          )}
        </div>
      </section>
    </>
  )
}
