import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkConnection, describeFailure, fetchCheck, testProviderModel } from '../src/core/provider-check'
import { parseUsage, queryProviderUsage, usageEndpoint } from '../src/core/provider-usage'
import { createDefaultSettings, HttpRequestError } from '../src/core/pure-engine'
import { importSafeConfigTemplate, stripSecretsForExport } from '../src/shared/safe-config'
import { createModelRequests } from '../src/core/android/model-requests'
import { runImageGenerationWithRetry } from '../src/main/openai-service'
import type { ProviderConfig } from '../src/shared/types'

const provider: ProviderConfig = {
  id: 'fixture', name: 'Gateway', apiKey: 'fixture-secret', useCustomBaseUrl: true,
  customBaseUrl: 'https://mock.invalid/proxy/v1beta/', imageApiType: 'images', textApiType: 'responses',
  models: [{ id: 'fixture-model', enabled: true, kind: 'both' }]
}

afterEach(() => vi.unstubAllGlobals())

describe('usage queries', () => {
  it('requires an explicit gateway for unknown hosts and never sends credentials across origins', async () => {
    const send = vi.fn()
    expect((await queryProviderUsage(provider, send)).status).toBe('unsupported')
    expect((await queryProviderUsage({ ...provider, gateway: 'disabled' }, send)).status).toBe('disabled')
    for (const path of ['//example.net', '/v1/../x', '/a?key=123', 'https://example.net', '/a%2fb']) {
      expect((await queryProviderUsage({
        ...provider, gateway: 'custom', usageMapping: { path, remaining: 'left', unit: 'credits' }
      }, send)).status).toBe('error')
    }
    expect(send).not.toHaveBeenCalled()
    expect(usageEndpoint({ ...provider, gateway: 'newapi' }).url).toBe('https://mock.invalid/proxy/api/usage/token/')
    expect(usageEndpoint({ ...provider, gateway: 'sub2api' }).url).toBe('https://mock.invalid/proxy/v1/usage')
    expect(usageEndpoint({ ...provider, gateway: 'codex2api' }).url).toBe('https://mock.invalid/proxy/api/key-usage/summary')
    expect(usageEndpoint({ ...provider, customBaseUrl: 'https://api.deepseek.com/v1' }).url).toBe('https://api.deepseek.com/user/balance')
    expect(usageEndpoint({ ...provider, customBaseUrl: 'https://openrouter.ai.other.net/v1' }).url).toBeUndefined()
  })

  it('keeps key and account balances distinct, including when account access is denied', async () => {
    const router = { ...provider, customBaseUrl: 'https://openrouter.ai/api/v1', includeAccountCredits: true }
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      data: { limit: 50, limit_remaining: 40, usage: 78, usage_monthly: 10, limit_reset: 'monthly' }
    })).mockResolvedValueOnce(Response.json({ error: 'forbidden' }, { status: 403 }))
    vi.stubGlobal('fetch', fetch)
    const usage = await queryProviderUsage(router, fetchCheck)
    expect(usage).toMatchObject({ status: 'ok', gateway: 'openrouter', accountStatus: 403 })
    expect(usage.metrics[0]).toMatchObject({ total: 50, used: 10, remaining: 40, scope: 'key', label: 'monthly' })
    expect(usage.metrics[1]).toMatchObject({ used: 78, label: 'total' })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://openrouter.ai/api/v1/key', 'https://openrouter.ai/api/v1/credits'])
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Authorization: 'Bearer fixture-secret' } })
  })

  it('keeps raw quota units and expiry, does not display zero for uncapped keys', () => {
    const { metrics, expiresAt } = parseUsage('newapi', {
      data: { total_used: 124, total_available: 0, unlimited_quota: true, expires_at: 1712345678,
        user_quota: { total_used: 5000, total_available: 5200 } }
    })
    expect(metrics[0]).toMatchObject({ unit: 'quota', unlimited: true, remaining: undefined, used: 124 })
    expect(metrics[1]).toMatchObject({ scope: 'account', remaining: 5200 })
    expect(expiresAt).toBe(1712345678000)
    expect(parseUsage('deepseek', { balance_infos: [{ currency: 'CNY', total_balance: '0.00' }] }).metrics[0])
      .toMatchObject({ unit: 'CNY', remaining: 0 })
  })

  it('distinguishes key usage, rate windows, wallet balance and subscription data', () => {
    const result = parseUsage('sub2api', {
      quota: { limit: 40, used: 11, remaining: 29 }, rate_limits: [{ window: '5h', used: 3, limit: 10 }],
      usage: { today: { actual_cost: 4.5, cost: 7.3, total_tokens: 11 } }
    })
    expect(result.metrics).toMatchObject([
      { scope: 'key', total: 40, remaining: 29 }, { scope: 'window', label: '5h', remaining: 7 },
      { label: 'today', used: 4.5 }, { unit: 'tokens', used: 11 }
    ])
    expect(parseUsage('sub2api', { balance: 16.8 }).metrics[0]).toMatchObject({ scope: 'account', remaining: 16.8 })
    expect(parseUsage('sub2api', { subscription: { daily_usage_usd: 2, daily_limit_usd: 5 } }).metrics[0])
      .toMatchObject({ scope: 'subscription', remaining: 3, label: 'daily' })
  })

  it('omits Codex2API request logs and secrets from results and audit', async () => {
    const audit = { recordNetwork: vi.fn() }
    const result = await queryProviderUsage({ ...provider, gateway: 'codex2api' }, async () => ({
      status: 200, text: JSON.stringify({
        key: { quota_limit: 8, quota_used: 1, key: provider.apiKey }, usage: { recent_logs: ['hidden-request'] },
        model_request_usage: [{ model: 'model', used: 3, remaining: 1, limit: 4 }]
      })
    }), audit)
    expect(result.metrics).toMatchObject([{ scope: 'key', remaining: 7 }, { scope: 'model', unit: 'requests', remaining: 1 }])
    expect(JSON.stringify([result, audit.recordNetwork.mock.calls])).not.toMatch(/fixture-secret|hidden-request/)
    const disabled = await queryProviderUsage({ ...provider, gateway: 'codex2api' }, async () => ({ status: 404, text: 'N/A' }))
    expect(disabled).toMatchObject({ status: 'unsupported', metrics: [], httpStatus: 404 })
  })

  it('round trips a same-origin custom mapping without transferring credentials to a new route', async () => {
    const settings = createDefaultSettings('')
    const mapping = { path: '/usage', unit: 'points', remaining: 'data.0.balance' }
    settings.providers = [{ ...provider, gateway: 'custom', usageMapping: mapping }]
    const exported = stripSecretsForExport(settings)
    expect(JSON.stringify(exported)).not.toContain(provider.apiKey)
    const changed = { ...settings, providers: [{ ...settings.providers[0], usageMapping: { ...mapping, path: '/other' } }] }
    const { patch } = importSafeConfigTemplate(exported, changed)
    expect(patch.providers).toHaveLength(2)
    expect(patch.providers[1]).toMatchObject({ usageMapping: mapping, apiKey: '' })
    const result = await queryProviderUsage(settings.providers[0], async ({ url }) => {
      expect(url).toBe('https://mock.invalid/usage')
      return { status: 200, text: '{"data":[{"balance":"7.1"}]}' }
    })
    expect(result.metrics[0]).toMatchObject({ unit: 'points', remaining: 7.1 })
  })
})

describe('connectivity and model probes', () => {
  it.each([
    [403, '服务拥挤请重试', 'forbidden'], [401, 'Unauthorized', 'invalid_key'],
    [429, 'Slow down', 'rate_limited'], [429, 'insufficient_quota', 'insufficient_quota']
  ] as const)('classifies %s %s', (code, message, status) => {
    expect(describeFailure(new HttpRequestError(code, message + provider.apiKey), provider.apiKey))
      .toMatchObject({ httpStatus: code, message: message + '[REDACTED]', status })
  })

  it('reports a missing model separately from HTTP success and tests only after explicit dispatch', async () => {
    const send = vi.fn().mockResolvedValue({ status: 200, text: '{"output_text":"OK"}' })
    expect(await checkConnection(provider, undefined, 'fixture-model', async () => ({ all: [], textModels: [], imageModels: [] })))
      .toMatchObject({ httpStatus: 200, status: 'model_mismatch' })
    expect(send).not.toHaveBeenCalled()
    const probe = await testProviderModel(provider, { model: 'fixture-model', kind: 'text' }, send, vi.fn())
    expect(probe.status).toBe('ok')
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].body).not.toMatch(/tools|previous_response_id/)
  })

  it('does not retry a billable image probe after a failed request', async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json({ error: { message: 'busy' } }, { status: 503 }))
    vi.stubGlobal('fetch', fetch)
    const result = await testProviderModel(provider, { model: 'fixture-model', kind: 'image' }, vi.fn(),
      req => runImageGenerationWithRetry({ ...req, generatedDir: 'unused' }))
    expect(result.ok).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('uses native HTTP with redirects disabled for Android usage', async () => {
    const invoke = vi.fn((id: string, method: string, raw: string) => {
      expect(method).toBe('http.request')
      const params = JSON.parse(raw)
      expect(params.noRedirect).toBe(true)
      window.__aritsiaNativeResolve!(id, true, JSON.stringify({
        ok: true, status: 200, text: '{"balance":12}'
      }))
    })
    vi.stubGlobal('window', { AritsiaNative: { invoke } })
    const { providers } = createModelRequests({ recordNetwork: vi.fn() } as never, vi.fn(), vi.fn())
    const result = await providers.getProviderUsage({ ...provider, gateway: 'sub2api' })
    expect(result.metrics[0]).toMatchObject({ unit: 'USD', remaining: 12 })
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
