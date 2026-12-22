import { RefreshCw, Loader2, Plus, Trash2, Copy, Check, Save } from 'lucide-react'
import type {
  Locale,
  McpServerConfig,
  McpServerRuntimeState,
  McpTerminalShell,
  McpTrustLevel
} from '@shared/types'
import { buildShellPreviewCommand } from '@shared/mcp-utils'
import { t } from '@shared/i18n'
import { MenuSelect } from '../ui/MenuSelect'
import type { McpSettings } from './useMcpSettings'

interface McpServerEditorProps {
  locale: Locale
  srv: McpServerConfig
  rt?: McpServerRuntimeState
  editor: McpSettings['editor']
}

export function McpServerEditor({ locale, srv, rt, editor }: McpServerEditorProps) {
  const {
    defaultPlatformShell, updateMcpById, handleSaveMcpServer, availableShells,
    testingMcpId, handleTestMcp, copiedCmdId, handleCopyCmd
  } = editor
  const previewCmd = buildShellPreviewCommand(srv, defaultPlatformShell)
  return (
    <div className="mt-2 mb-1 px-1 sm:px-3 py-2 space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <label>
          <span className="block text-xs text-ag-secondary mb-1">
            {t(locale, 'mcpServerName')}
          </span>
          <input
            type="text"
            value={srv.displayName || srv.name}
            onChange={(e) =>
              updateMcpById(srv.id, (s) => ({
                ...s,
                name: e.target.value,
                displayName: e.target.value
              }))
            }
            className="md-field w-full"
          />
        </label>
        <label>
          <span className="block text-xs text-ag-secondary mb-1">
            {t(locale, 'mcpCommandLabel')}
          </span>
          <input
            type="text"
            value={srv.command}
            onChange={(e) =>
              updateMcpById(srv.id, (s) => ({
                ...s,
                command: e.target.value
              }))
            }
            placeholder="npx / node / python / uvx"
            className="md-field w-full font-mono"
          />
        </label>
        <div className="min-w-0">
          <div className="text-xs text-ag-secondary mb-1">
            {t(locale, 'mcpTerminalLabel')}
          </div>
          <MenuSelect
            compact
            label={t(locale, 'mcpTerminalLabel')}
            value={srv.terminalShell || defaultPlatformShell}
            options={availableShells.map((sh) => ({ value: sh, label: sh }))}
            onChange={(value) =>
              updateMcpById(srv.id, (s) => ({
                ...s,
                terminalShell: value as McpTerminalShell
              }))
            }
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-ag-border">
        <div className="min-w-0 flex flex-wrap items-center gap-2 text-[12px]">
          <span className="text-ag-secondary">
            {locale === 'zh_CN' ? '信任等级' : 'Trust Level'}
          </span>
          <div className="min-w-0">
            <MenuSelect
              compact
              label={locale === 'zh_CN' ? '信任等级' : 'Trust Level'}
              value={srv.trustLevel || 'restricted'}
              onChange={(value) =>
                updateMcpById(srv.id, (s) => ({
                  ...s,
                  trustLevel: value as McpTrustLevel
                }))
              }
              options={[
                { value: 'restricted', label: locale === 'zh_CN' ? '需要批准' : 'Approval Required' },
                { value: 'trusted', label: locale === 'zh_CN' ? '允许运行' : 'Allow Run' },
                { value: 'untrusted', label: locale === 'zh_CN' ? '不允许运行' : 'Do Not Allow' }
              ]}
            />
          </div>
        </div>
        {srv.packageSha256 && (
          <span className="text-[10.5px] font-mono text-ag-muted">
            SHA-256: {srv.packageSha256.slice(0, 16)}…
          </span>
        )}
      </div>

      {srv.userConfigSchema && srv.userConfigSchema.length > 0 && (
        <div className="space-y-2 pt-3 border-t border-ag-border">
          <div className="text-[12px] font-medium text-ag-text">
            {t(locale, 'mcpUserConfigLabel')}
          </div>
          {srv.userConfigSchema.map((field) => (
            <label key={field.key} className="block space-y-1">
              <span className="block text-xs text-ag-secondary">
                {field.title}
                {field.required && (
                  <span className="text-ag-danger ml-1">*</span>
                )}
              </span>
              <input
                type={field.sensitive ? 'password' : 'text'}
                value={srv.userConfigValues?.[field.key] ?? ''}
                onChange={(e) =>
                  updateMcpById(srv.id, (s) => ({
                    ...s,
                    userConfigValues: {
                      ...(s.userConfigValues || {}),
                      [field.key]: e.target.value
                    }
                  }))
                }
                placeholder={
                  field.description || field.defaultValue || ''
                }
                className="md-field w-full"
              />
            </label>
          ))}
        </div>
      )}

      <div className="space-y-2 pt-3 border-t border-ag-border">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-medium text-ag-text">
            {t(locale, 'mcpArgsLabel')}
          </span>
          <button
            type="button"
            onClick={() =>
              updateMcpById(srv.id, (s) => ({
                ...s,
                args: [
                  ...s.args,
                  {
                    id: `arg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                    option: '',
                    value: ''
                  }
                ]
              }))
            }
            className="md-button"
          >
            <Plus className="size-[18px]" />
            <span>{t(locale, 'mcpAddArg')}</span>
          </button>
        </div>
        {srv.args.map((arg, idx) => (
          <div
            key={arg.id}
            className="grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)_auto] items-center gap-2"
          >
            <input
              aria-label={t(locale, 'mcpArgOptionPlaceholder')}
              type="text"
              value={arg.option}
              onChange={(e) =>
                updateMcpById(srv.id, (s) => {
                  const next = [...s.args]
                  next[idx] = { ...next[idx], option: e.target.value }
                  return { ...s, args: next }
                })
              }
              placeholder={t(locale, 'mcpArgOptionPlaceholder')}
              className="md-field min-w-0 font-mono"
            />
            <input
              aria-label={t(locale, 'mcpArgValuePlaceholder')}
              type="text"
              value={arg.value}
              onChange={(e) =>
                updateMcpById(srv.id, (s) => {
                  const next = [...s.args]
                  next[idx] = { ...next[idx], value: e.target.value }
                  return { ...s, args: next }
                })
              }
              placeholder={t(locale, 'mcpArgValuePlaceholder')}
              className="md-field min-w-0 font-mono"
            />
            <button
              type="button"
              onClick={() =>
                updateMcpById(srv.id, (s) => ({
                  ...s,
                  args: s.args.filter((_, i) => i !== idx)
                }))
              }
              aria-label={t(locale, 'delete')}
              className="md-icon-button md-danger"
            >
              <Trash2 className="size-[18px]" />
            </button>
          </div>
        ))}
      </div>

      <div className="space-y-2 pt-3 border-t border-ag-border">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-medium text-ag-text">
            {t(locale, 'mcpEnvLabel')}
          </span>
          <button
            type="button"
            onClick={() =>
              updateMcpById(srv.id, (s) => ({
                ...s,
                env: [
                  ...s.env,
                  {
                    id: `env_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                    key: '',
                    value: ''
                  }
                ]
              }))
            }
            className="md-button"
          >
            <Plus className="size-[18px]" />
            <span>{t(locale, 'mcpAddEnv')}</span>
          </button>
        </div>
        {srv.env.map((pair, idx) => (
          <div
            key={pair.id}
            className="grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)_auto] items-center gap-2"
          >
            <input
              aria-label={t(locale, 'mcpEnvKeyPlaceholder')}
              type="text"
              value={pair.key}
              onChange={(e) =>
                updateMcpById(srv.id, (s) => {
                  const next = [...s.env]
                  next[idx] = { ...next[idx], key: e.target.value }
                  return { ...s, env: next }
                })
              }
              placeholder={t(locale, 'mcpEnvKeyPlaceholder')}
              className="md-field min-w-0 font-mono"
            />
            <input
              aria-label={t(locale, 'mcpEnvValuePlaceholder')}
              type="text"
              value={pair.value}
              onChange={(e) =>
                updateMcpById(srv.id, (s) => {
                  const next = [...s.env]
                  next[idx] = { ...next[idx], value: e.target.value }
                  return { ...s, env: next }
                })
              }
              placeholder={t(locale, 'mcpEnvValuePlaceholder')}
              className="md-field min-w-0 font-mono"
            />
            <button
              type="button"
              onClick={() =>
                updateMcpById(srv.id, (s) => ({
                  ...s,
                  env: s.env.filter((_, i) => i !== idx)
                }))
              }
              aria-label={t(locale, 'delete')}
              className="md-icon-button md-danger"
            >
              <Trash2 className="size-[18px]" />
            </button>
          </div>
        ))}
      </div>

      <div className="space-y-1.5 pt-3 border-t border-ag-border">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-medium text-ag-text">
            {t(locale, 'mcpPwshPreviewLabel')}
          </span>
          <button
            type="button"
            onClick={() => handleCopyCmd(srv.id, previewCmd)}
            className="md-button"
          >
            {copiedCmdId === srv.id ? (
              <Check className="size-[18px] text-ag-success" />
            ) : (
              <Copy className="size-[18px]" />
            )}
            <span>{t(locale, 'copy')}</span>
          </button>
        </div>
        <textarea
          aria-label={t(locale, 'mcpPwshPreviewLabel')}
          readOnly
          rows={Math.min(6, Math.max(2, previewCmd.split('\n').length))}
          value={previewCmd}
          className="md-field w-full font-mono whitespace-pre-wrap [overflow-wrap:anywhere] select-text resize-y"
        />
      </div>

      <div className="flex items-center justify-between gap-3 pt-2 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="button"
            disabled={testingMcpId === srv.id}
            onClick={() => handleTestMcp(srv)}
            className="md-button md-tonal"
          >
            {testingMcpId === srv.id ? (
              <Loader2 className="size-[18px] animate-spin" />
            ) : (
              <RefreshCw className="size-[18px]" />
            )}
            <span>
              {testingMcpId === srv.id
                ? t(locale, 'mcpTesting')
                : t(locale, 'mcpTestBtn')}
            </span>
          </button>

          {rt && (
            <span
              className={`text-[12px] ${
                rt.connected ? 'text-ag-success' : 'text-ag-danger'
              }`}
            >
              {rt.connected
                ? t(locale, 'mcpConnectedTools', {
                    count: rt.tools.length
                  })
                : rt.error || t(locale, 'mcpDisconnected')}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleSaveMcpServer()}
          className="md-button md-filled"
        >
          <Save className="size-[18px]" />
          <span>{t(locale, 'saveBtn')}</span>
        </button>
      </div>
    </div>
  )
}
