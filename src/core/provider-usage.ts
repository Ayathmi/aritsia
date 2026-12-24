import { getDefaultImageBaseUrl, getDefaultTextBaseUrl, normalizeBaseUrl } from '@shared/models'
import type { Gateway, ProviderUsage, UsageMapping, UsageMetric } from '@shared/provider-check'
import { validUsagePath } from '@shared/provider-check'
import type { ProviderConfig } from '@shared/types'
import type { NetworkRecorder } from '@shared/request-audit'
import { validateEndpointBaseUrl } from '@shared/security'
import { NetworkTrace } from './network-trace'

type Row = Record<string, unknown>
function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(row) : []
}
function amount(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
}
function timestamp(value: unknown) {
  const numeric = amount(value)
  if (numeric !== undefined) return numeric > 0 ? (numeric < 1e11 ? numeric * 1000 : numeric) : undefined
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(ms) ? ms : undefined
}
function field(input: Row, path?: string) {
  if (!path || !/^[\w-]+(?:\.[\w-]+)*$/.test(path)) return
  let value: unknown = input
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) return
    value = (value as Row)[key]
  }
  return amount(value)
}

export function parseUsage(gateway: Gateway, raw: unknown, custom?: UsageMapping): Pick<ProviderUsage, 'metrics' | 'expiresAt'> {
  const input = row(raw)
  const data = row(input.data)
  const metrics: UsageMetric[] = []
  let expiresAt: number | undefined
  function add(scope: UsageMetric['scope'], label: string, unit: string, used?: unknown,
    total?: unknown, remaining?: unknown, unlimited = false, reset?: unknown) {
    const consumed = amount(used)
    const cap = unlimited ? undefined : amount(total)
    const left = unlimited ? undefined : amount(remaining) ??
      (cap !== undefined && consumed !== undefined ? Math.max(0, cap - consumed) : undefined)
    if (consumed === undefined && cap === undefined && left === undefined && !unlimited) return
    metrics.push({
      scope, label, unit, used: consumed, total: cap, remaining: left,
      unlimited, resetsAt: timestamp(reset)
    })
  }

  if (gateway === 'newapi' && input.success !== false) {
    add('key', '', 'quota', data.total_used, data.total_granted, data.total_available, data.unlimited_quota === true)
    add('account', '', 'quota', row(data.user_quota).total_used, undefined, row(data.user_quota).total_available)
    expiresAt = timestamp(data.expires_at)
  } else if (gateway === 'sub2api') {
    const quota = row(input.quota)
    const subscription = row(input.subscription)
    const usage = row(input.usage)
    expiresAt = timestamp(input.expires_at ?? subscription.expires_at)
    add('key', '', String(quota.unit || 'USD'), quota.used, quota.limit, quota.remaining)
    add('account', '', String(input.unit || 'USD'), undefined, undefined, input.balance)
    if (input.balance == null && !metrics.length) {
      add(input.subscription ? 'subscription' : 'key', '', String(input.unit || 'USD'), undefined, undefined, input.remaining)
    }
    for (const limit of rows(input.rate_limits)) {
      add('window', String(limit.window ?? ''), 'USD', limit.used, limit.limit, limit.remaining, false, limit.reset_at)
    }
    for (const period of ['daily', 'weekly', 'monthly']) {
      const cap = amount(subscription[period + '_limit_usd'])
      add('subscription', period, 'USD', subscription[period + '_usage_usd'], cap && cap > 0 ? cap : undefined)
    }
    for (const period of ['today', 'total']) {
      const record = row(usage[period])
      add('key', period, 'USD', record.actual_cost ?? record.cost)
      add('key', period, 'tokens', record.total_tokens)
      add('key', period, 'requests', record.requests)
    }
  } else if (gateway === 'codex2api') {
    const key = row(input.key)
    expiresAt = timestamp(key.expires_at)
    add('key', '', 'USD', key.quota_used, key.quota_limit, undefined, amount(key.quota_limit) === 0)
    add('key', 'total', 'USD', key.total_used)
    const summary = row(row(input.usage).summary)
    add('key', 'period', 'USD', summary.user_billed)
    add('key', 'period', 'tokens', summary.tokens)
    add('key', 'period', 'requests', summary.requests)
    for (const model of rows(input.model_request_usage)) {
      add('model', String(model.model ?? ''), 'requests', model.used, model.limit, model.remaining, false, model.reset_at)
    }
  } else if (gateway === 'openrouter') {
    const interval = ['daily', 'weekly', 'monthly'].find(period => period === data.limit_reset)
    expiresAt = timestamp(data.expires_at)
    const cap = amount(data.limit)
    const left = amount(data.limit_remaining)
    const effective = row(data.effective_budget)
    const keyLimit = effective.scope === 'key_limit' ? effective : rows(data.budgets).find(b => b.scope === 'key_limit')
    if (effective.scope !== 'key_limit') {
      add('budget', String(effective.reset_interval || ''), 'USD', effective.spend_usd, effective.limit_usd,
        effective.remaining_usd, false, effective.resets_at)
    }
    // usage is lifetime spend, whereas limit_remaining may refer to one period.
    const spent = cap !== undefined && left !== undefined ? cap - left : interval ? data['usage_' + interval] : data.usage
    add('key', interval ?? '', 'USD', keyLimit?.spend_usd ?? spent, cap, left, data.limit === null, keyLimit?.resets_at)
    if (interval) add('key', 'total', 'USD', data.usage)
    for (const period of ['daily', 'weekly', 'monthly']) {
      if (period !== interval) add('key', period, 'USD', data['usage_' + period])
    }
    add('account', '', 'USD', data.total_usage, data.total_credits)
  } else if (gateway === 'deepseek') {
    for (const balance of rows(input.balance_infos)) {
      add('account', '', String(balance.currency || 'quota'), undefined, undefined, balance.total_balance)
    }
  } else if (gateway === 'custom' && custom) {
    add('custom', '', custom.unit.trim() || 'quota', field(input, custom.used), field(input, custom.total), field(input, custom.remaining))
  }
  return { metrics, expiresAt }
}

export function usageEndpoint(provider: ProviderConfig): { gateway: Gateway; url?: string; account?: string } {
  const defaultUrl = provider.enableTextModels === false
    ? getDefaultImageBaseUrl(provider.imageApiType) : getDefaultTextBaseUrl(provider.textApiType)
  const url = normalizeBaseUrl(provider.useCustomBaseUrl, provider.customBaseUrl, defaultUrl)
  if (!validateEndpointBaseUrl(url).ok) throw new Error('Invalid endpoint')
  const { hostname, origin, pathname } = new URL(url)
  const auto = hostname === 'openrouter.ai' || hostname === 'api.openrouter.ai' ? 'openrouter'
    : hostname === 'api.deepseek.com' ? 'deepseek' : 'auto'
  const gateway = !provider.gateway || provider.gateway === 'auto' ? auto : provider.gateway
  const root = origin + pathname.replace(/\/(?:v\d+(?:beta\d*)?|v1beta\/openai)$/i, '').replace(/\/+$/, '')
  switch (gateway) {
    case 'sub2api': return { gateway, url: root + '/v1/usage' }
    case 'codex2api': return { gateway, url: root + '/api/key-usage/summary' }
    // Current New API registers GET "/" under the token usage group. Avoid Gin's 301.
    case 'newapi': return { gateway, url: root + '/api/usage/token/' }
    case 'openrouter': {
      const api = root.replace(/\/api$/, '') + '/api/v1'
      return { gateway, url: api + '/key', account: provider.includeAccountCredits ? api + '/credits' : undefined }
    }
    case 'deepseek': return { gateway, url: root + '/user/balance' }
    case 'custom': {
      const path = provider.usageMapping?.path.trim() || ''
      if (!validUsagePath(path) || (provider.apiKey && path.includes(provider.apiKey))) {
        throw new Error('Invalid usage path')
      }
      return { gateway, url: origin + path }
    }
    default: return { gateway }
  }
}

export type CheckHttp = (input: {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
  timeoutMs: number
}) => Promise<{ status: number; text: string; error?: string }>

/** Never send a key to multiple candidate APIs. Only the selected adapter makes a request. */
export async function queryProviderUsage(provider: ProviderConfig, send: CheckHttp, audit?: NetworkRecorder): Promise<ProviderUsage> {
  const usage: ProviderUsage = { gateway: provider.gateway ?? 'auto', checkedAt: Date.now(), metrics: [], status: 'error' }
  if (usage.gateway === 'disabled') return { ...usage, status: 'disabled' }

  const key = provider.apiKey.trim()
  async function query(url: string, account = false) {
    const trace = new NetworkTrace(audit, { kind: 'probe', apiKey: key, providerName: provider.name, model: '' })
    await trace.begin({ method: 'GET', url })
    return trace.run(async () => {
      const response = await send({
        url, method: 'GET', timeoutMs: 15_000,
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }
      })
      const { status } = response
      trace.received(status)
      if (account) usage.accountStatus = status
      else usage.httpStatus = status
      if (status < 200 || status >= 300) throw new Error('Usage HTTP ' + status)
      // The response can include a key, recent logs, and customer data. Only return explicit metrics.
      let payload: unknown
      try { payload = JSON.parse(response.text) } catch { throw new Error('Expected usage JSON') }
      const parsed = parseUsage(usage.gateway, payload, provider.usageMapping)
      if (!parsed.metrics.length) throw new Error('No usage metrics')
      return parsed
    })
  }
  try {
    const endpoint = usageEndpoint(provider)
    usage.gateway = endpoint.gateway
    if (!endpoint.url) return { ...usage, status: 'unsupported' }
    if (!key || /\s/.test(key)) return { ...usage, message: 'missing_key' }
    const result = await query(endpoint.url)
    usage.status = 'ok'
    usage.metrics = result.metrics
    usage.expiresAt = result.expiresAt
    if (endpoint.account) {
      try {
        const credits = await query(endpoint.account, true)
        usage.metrics.push(...credits.metrics.filter(metric => metric.scope === 'account'))
      } catch {
        usage.accountStatus ??= 0
      }
    }
  } catch {
    if (usage.httpStatus === 404 || usage.httpStatus === 405) usage.status = 'unsupported'
    if (usage.httpStatus == null && usage.gateway === 'custom') usage.message = 'invalid_path_or_network'
  }
  usage.checkedAt = Date.now()
  return usage
}
