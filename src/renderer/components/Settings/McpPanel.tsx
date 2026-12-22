import { Loader2, Plus, Trash2, Plug, Package, SlidersHorizontal, ShieldCheck } from 'lucide-react'
import type { Locale } from '@shared/types'
import { t } from '@shared/i18n'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import type { McpSettings } from './useMcpSettings'
import { McpServerEditor } from './McpServerEditor'

export function McpPanel({ locale, mcp }: { locale: Locale; mcp: McpSettings }) {
  const { mcpServers, editor, list } = mcp
  const { updateMcpById, defaultPlatformShell } = editor
  const {
    expandedMcpId, setExpandedMcpId, mcpStates, importingMcpb,
    handleImportMcpb, handleAddCustomMcp, handleDeleteMcp
  } = list
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="flex items-center gap-2"><Plug className="size-4 text-ag-secondary" aria-hidden />{t(locale, 'mcpTitle')}</h2>
        <div className="flex items-center flex-wrap gap-2">
          <button
            type="button"
            disabled={importingMcpb}
            onClick={handleImportMcpb}
            className="md-button"
          >
            {importingMcpb ? (
              <Loader2 className="size-[18px] animate-spin" />
            ) : (
              <Package className="size-[18px]" />
            )}
            <span>{t(locale, 'mcpImportMcpb')}</span>
          </button>
          <button
            type="button"
            onClick={handleAddCustomMcp}
            className="md-button md-filled"
          >
            <Plus className="size-[18px]" />
            <span>{t(locale, 'mcpAddCustom')}</span>
          </button>
        </div>
      </div>

      {mcpServers.length === 0 ? (
        <div className="py-8 text-center text-sm text-ag-muted">
          {t(locale, 'mcpNoServers')}
        </div>
      ) : (
        <div className="divide-y divide-ag-border">
          {mcpServers.map((srv) => {
            const rt = mcpStates[srv.id]
            const isExpanded = expandedMcpId === srv.id

            return (
              <div key={srv.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedMcpId((cur) => (cur === srv.id ? '' : srv.id))
                    }
                    aria-expanded={isExpanded}
                    className="ag-settings-disclosure flex-1"
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        rt?.connected
                          ? 'bg-ag-success'
                          : rt?.error
                            ? 'bg-ag-danger'
                            : 'bg-ag-muted'
                      }`}
                    />
                    <span className="min-w-0">
                      <span className={`block text-sm truncate ${srv.enabled ? 'text-ag-text' : 'text-ag-muted line-through'}`}>
                        {srv.displayName || srv.name}
                      </span>
                      <span className="flex flex-wrap gap-x-2 text-xs text-ag-secondary">
                        <span className="uppercase">{srv.source}</span>
                        <span className="font-mono">{srv.terminalShell || defaultPlatformShell}</span>
                        {rt?.connected && (
                          <span className="text-ag-success">
                            {locale === 'zh_CN' ? `${rt.tools.length} 个工具` : `${rt.tools.length} tools`}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedMcpId((cur) => (cur === srv.id ? '' : srv.id))
                      }
                      aria-expanded={isExpanded}
                      className="md-icon-button"
                      title={t(locale, 'mcpTitle')}
                    >
                      <SlidersHorizontal className="size-[18px]" />
                    </button>

                    <ToggleSwitch
                      ariaLabel={srv.displayName || srv.name}
                      size="sm"
                      checked={srv.enabled}
                      onChange={(val) =>
                        updateMcpById(srv.id, (x) => ({ ...x, enabled: val }))
                      }
                    />

                    <button
                      type="button"
                      onClick={() => handleDeleteMcp(srv.id)}
                      className="md-icon-button md-danger"
                      title={t(locale, 'delete')}
                    >
                      <Trash2 className="size-[18px]" />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <McpServerEditor locale={locale} srv={srv} rt={rt} editor={editor} />
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

export function McpInspection({
  locale, inspection
}: { locale: Locale; inspection: McpSettings['inspection'] }) {
  const { pendingMcpbInspect, setPendingMcpbInspect, confirmImportMcpb } = inspection
  if (!pendingMcpbInspect) return null
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="mcp-inspection-title" className="md-dialog w-full max-w-[520px] max-h-[85dvh] overflow-y-auto [overflow-wrap:anywhere] p-6 space-y-4">
        <div className="flex items-center gap-2 text-ag-text">
          <ShieldCheck className="w-4 h-4 text-ag-warn" />
          <h3 id="mcp-inspection-title" className="text-xl">
            {locale === 'zh_CN' ? '导入 MCP 包前安全审查' : 'Pre-Import MCP Bundle Inspection'}
          </h3>
        </div>
        <div className="space-y-2 text-[12px] text-ag-secondary">
          <div>
            <span className="text-ag-muted">Package: </span>
            <span className="text-ag-text font-medium">{pendingMcpbInspect.info.displayName}</span>
            <span className="text-ag-muted"> ({pendingMcpbInspect.info.fileName})</span>
          </div>
          <div className="font-mono text-xs break-all">
            SHA-256: {pendingMcpbInspect.info.sha256}
          </div>
          <div className="p-2.5 rounded-lg bg-ag-bg border border-ag-border font-mono text-xs text-ag-text break-all">
            $ {pendingMcpbInspect.info.command} {pendingMcpbInspect.info.args.join(' ')}
          </div>
          {pendingMcpbInspect.info.envKeys.length > 0 && (
            <div>
              <span className="text-ag-muted">Env Keys: </span>
              <span className="font-mono">{pendingMcpbInspect.info.envKeys.join(', ')}</span>
            </div>
          )}
          {pendingMcpbInspect.info.dangerousWarning && (
            <div className="p-2.5 rounded-lg bg-ag-danger/15 dark:bg-ag-hover border border-ag-danger/35 text-ag-danger">
              {pendingMcpbInspect.info.dangerousWarning}
            </div>
          )}
          <div className="text-xs text-ag-warn">
            {locale === 'zh_CN'
              ? '导入后默认标记为「需要批准」信任等级，敏感调用将要求审批。'
              : 'Imported bundles default to Approval Required trust level until elevated.'}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setPendingMcpbInspect(null)}
            className="md-button"
          >
            {t(locale, 'cancel')}
          </button>
          <button
            type="button"
            onClick={() => void confirmImportMcpb(pendingMcpbInspect.filePath)}
            className="md-button md-filled"
          >
            {locale === 'zh_CN' ? '确认安全并导入' : 'Confirm & Import'}
          </button>
        </div>
      </div>
    </div>
  )
}
