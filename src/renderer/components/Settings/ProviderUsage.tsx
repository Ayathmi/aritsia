import { GATEWAYS, type Gateway, type ProviderUsage, type UsageMapping, type UsageMetric } from '@shared/provider-check'
import type { ProviderConfig } from '@shared/types'
import { MenuSelect } from '../ui/MenuSelect'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import type { ProviderDraft } from './useProviderDraft'

function gatewayName(gateway: Gateway, zh: boolean) {
  return {
    auto: zh ? '自动识别' : 'Automatic', newapi: 'New API', sub2api: 'Sub2API',
    codex2api: 'Codex2API', openrouter: 'OpenRouter', deepseek: 'DeepSeek',
    custom: zh ? '自定义同源查询' : 'Custom same-origin API',
    disabled: zh ? '不查询用量' : 'Disable usage checks'
  }[gateway]
}

interface GatewayProps {
  provider: ProviderConfig
  updateProvider: ProviderDraft['editor']['updateSelectedProvider']
  zh: boolean
}

export function GatewaySettings({ provider, updateProvider, zh }: GatewayProps) {
  const mapping = provider.usageMapping ?? { path: '', remaining: '', unit: '' }
  const fields: [keyof UsageMapping, string, string][] = [
    ['path', zh ? '查询路径' : 'GET path', '/api/usage'],
    ['unit', zh ? '计费单位' : 'Unit', 'USD'],
    ['remaining', zh ? '剩余字段' : 'Remaining', 'data.remaining'],
    ['used', zh ? '已用字段' : 'Used', 'data.used'],
    ['total', zh ? '总量字段' : 'Limit', 'data.limit']
  ]
  const gateway = provider.gateway || 'auto'
  const usageLabel = zh ? '用量查询' : 'Usage check'
  const accountLabel = zh ? '同时查询 OpenRouter 账户余额（需相应权限）' : 'Include OpenRouter account credits (requires access)'
  return (
    <>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <span className="text-sm text-ag-text">{usageLabel}</span>
        <MenuSelect
          compact
          width={260}
          value={gateway}
          label={usageLabel}
          options={GATEWAYS.map(value => ({ value, label: gatewayName(value, zh) }))}
          onChange={value => updateProvider(p => ({ ...p, gateway: value as Gateway, includeAccountCredits: false }))}
        />
      </div>
      {(gateway === 'openrouter' || (gateway === 'auto' && provider.useCustomBaseUrl &&
        /^https:\/\/(?:api\.)?openrouter\.ai(?:[/:]|$)/i.test(provider.customBaseUrl.trim()))) && (
        <div className="flex items-center justify-between gap-3">
          <span>{accountLabel}</span>
          <ToggleSwitch size="sm" ariaLabel={accountLabel} checked={!!provider.includeAccountCredits}
            onChange={val => updateProvider(p => ({ ...p, includeAccountCredits: val }))} />
        </div>
      )}
      {gateway === 'custom' && (
        <>
          <p>{zh ? '用当前密钥在同一站点发送 Bearer GET。请按供应商文档填写路径和至少一个 JSON 字段，不要在路径中填写密钥。' :
            'Uses a Bearer GET on the same origin. Enter a path and at least one JSON field. Never put keys in the path.'}</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {fields.map(([field, label, example]) => (
              <label key={field} className="min-w-0 space-y-1">
                <span>{label}</span>
                <input className="md-field w-full" placeholder={example} value={mapping[field] ?? ''}
                  autoComplete="off" spellCheck={false} onChange={e => {
                    const value = e.target.value
                    updateProvider(p => ({ ...p, usageMapping: { ...(p.usageMapping ?? mapping), [field]: value } }))
                  }} />
              </label>
            ))}
          </div>
        </>
      )}
    </>
  )
}

function Metric({ item, zh }: { item: UsageMetric; zh: boolean }) {
  const { used, total, remaining, unit, label, scope } = item
  const number = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 6 })
  const scopeName = {
    key: zh ? '当前密钥' : 'Key', subscription: zh ? '订阅' : 'Subscription', account: zh ? '账户' : 'Account',
    model: zh ? '模型' : 'Model', window: zh ? '限额窗口' : 'Window', custom: zh ? '自定义' : 'Custom',
    budget: zh ? '实际生效的预算' : 'Effective budget'
  }[scope]
  const terms: Record<string, string> = zh ? {
    daily: '本日', weekly: '本周', monthly: '本月', total: '累计', today: '今天', period: '统计周期',
    requests: '次请求', quota: '额度'
  } : {}
  const fmt = (value: number) => number(value) + ' ' + (terms[unit] || unit)
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-1.5 tabular-nums">
      <span>{scopeName} {terms[label] || label}</span>
      <span className="flex flex-wrap gap-x-3 text-ag-text">
        {remaining !== undefined && <strong>{zh ? '剩余 ' : 'Left '}{fmt(remaining)}</strong>}
        {item.unlimited && <span>{zh ? '未设上限' : 'Uncapped'}</span>}
        {used !== undefined && <span>{zh ? '已用 ' : 'Used '}{fmt(used)}</span>}
        {total !== undefined && <span>{zh ? '总量 ' : 'Limit '}{fmt(total)}</span>}
      </span>
      {total !== undefined && total > 0 && used !== undefined &&
        <progress className="h-1.5 w-full accent-ag-accent" value={used} max={total} />}
      {item.resetsAt && <span>{zh ? '重置于 ' : 'Resets '}{new Date(item.resetsAt).toLocaleString()}</span>}
    </div>
  )
}

export function UsageSummary({ value, zh }: { value: ProviderUsage; zh: boolean }) {
  const { gateway, status, metrics, checkedAt, httpStatus, expiresAt, accountStatus } = value
  if (status === 'disabled') return <p>{zh ? '已关闭用量查询' : 'Usage checks disabled'}</p>
  if (gateway === 'auto' && status === 'unsupported') {
    return <p>{zh ? '无法自动识别用量接口。可手动选择网关。' : 'Usage API unknown. Choose a gateway to query usage.'}</p>
  }
  return (
    <div>
      <div className="flex justify-between flex-wrap gap-2">
        <strong>{zh ? '供应商类型：' : 'Provider type: '}{gatewayName(gateway, zh)}</strong>
        <span>{new Date(checkedAt).toLocaleString()}</span>
      </div>
      {metrics.map((item, index) => <Metric key={index} item={item} zh={zh} />)}
      {status !== 'ok' && <div>
        {status === 'unsupported' ? (zh ? '站点未开放此用量接口' : 'Usage API unavailable')
          : value.message === 'missing_key' ? (zh ? '请填写密钥后查询' : 'Enter a key to check usage')
          : httpStatus === 200 ? (zh ? '未识别到用量字段' : 'No usage fields found')
          : (zh ? '无法查询用量，请检查网关、路径和访问权限' : 'Check the gateway, path and access rights')}
        {httpStatus ? ' · HTTP ' + httpStatus : ''}
      </div>}
      {accountStatus !== undefined && accountStatus !== 200 && <div>
        {zh ? '无法读取账户总余额' : 'Account balance unavailable'}{accountStatus ? ' · HTTP ' + accountStatus : ''}
      </div>}
      {expiresAt && <div>{zh ? '到期时间 ' : 'Expires '}{new Date(expiresAt).toLocaleString()}</div>}
    </div>
  )
}
