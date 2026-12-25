import { useLayoutEffect, useRef, useState } from 'react'
import { Activity } from 'lucide-react'
import type { CheckStatus, ModelProbe, ProbeResult, ProviderHealthCheckResult, ProviderUsage } from '@shared/provider-check'
import type { Locale, ProviderConfig } from '@shared/types'
import { getDefaultImageBaseUrl, getDefaultTextBaseUrl } from '@shared/models'
import { useAppStore } from '../../store/useAppStore'
import { MenuSelect } from '../ui/MenuSelect'
import { enabledModelIds } from './provider-data'
import { GatewaySettings, UsageSummary } from './ProviderUsage'
import type { ProviderDraft } from './useProviderDraft'

interface Props {
  locale: Locale
  provider: ProviderConfig
  updateProvider: ProviderDraft['editor']['updateSelectedProvider']
}

function diagnosis(status: CheckStatus, zh: boolean) {
  return {
    ok: zh ? '成功' : 'Success',
    invalid_format: zh ? '请检查地址和密钥' : 'Check the URL and key',
    invalid_key: zh ? '身份认证失败' : 'Authentication failed',
    forbidden: zh ? '服务拒绝访问' : 'Access denied',
    rate_limited: zh ? '请求受到限流' : 'Rate limited',
    insufficient_quota: zh ? '可用额度不足' : 'Insufficient quota',
    model_mismatch: zh ? '未列出此模型' : 'Model not listed',
    service_error: zh ? '服务返回错误' : 'Service error',
    invalid_response: zh ? '响应格式不符' : 'Unexpected response',
    network_error: zh ? '网络请求失败' : 'Network request failed'
  }[status]
}

function modelListSummary(health: ProviderHealthCheckResult, success: boolean, zh: boolean) {
  const status = health.httpStatus ? 'HTTP ' + health.httpStatus : zh ? '无 HTTP 响应' : 'No HTTP response'
  const count = success ? health.modelCount : '—'
  return zh
    ? `访问模型列表请求${success ? '成功' : '失败'}(${status})，延迟为 ${health.latencyMs} ms，模型数量 ${count}`
    : `Model list request ${success ? 'succeeded' : 'failed'} (${status}), latency ${health.latencyMs} ms, model count ${count}`
}

export function ConnectionResult({ health, usage, probe, active, zh }: {
  health?: ProviderHealthCheckResult
  usage?: ProviderUsage
  probe?: ProbeResult
  active?: ModelProbe
  zh: boolean
}) {
  // A missing selection still means the provider returned a valid model list.
  const modelList = health?.ok || health?.status === 'model_mismatch'
  const authenticated = probe?.ok || usage?.status === 'ok'
  const rejected = health?.status === 'invalid_key' || probe?.status === 'invalid_key'
  return (
    <div className="space-y-2 break-words" role="status">
      {health && <>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <strong className={health.ok ? 'text-ag-success' : 'text-ag-danger'}>
            {health.ok ? (zh ? '查询成功' : 'Query succeeded') : (zh ? '查询失败' : 'Query failed')}
          </strong>
          <span>{modelListSummary(health, modelList, zh)}</span>
        </div>
        <div>{zh ? '身份认证' : 'Authentication'} · {rejected ? (zh ? '模型接口认证失败' : 'Model API authentication failed')
          : authenticated ? (zh ? '已验证' : 'Verified') : (zh ? '尚未验证' : 'Unverified')}</div>
        {health.ok && active && !probe && <div>{active.model}</div>}
        {health.status === 'model_mismatch' && <div className="text-ag-danger">
          {active?.model} · {diagnosis(health.status, zh)}
        </div>}
        {!modelList && <p className="text-ag-danger">{diagnosis(health.status, zh)} · {health.message}</p>}
      </>}
      {probe && <div className={probe.ok ? 'text-ag-success' : 'text-ag-danger'}>
        {active?.model} · {diagnosis(probe.status, zh)} · {probe.latencyMs} ms
        {!probe.ok && ' · ' + probe.message}
      </div>}
      {usage && <UsageSummary value={usage} zh={zh} />}
    </div>
  )
}

export function ProviderChecks({ provider, updateProvider, locale }: Props) {
  const zh = locale === 'zh_CN'
  const selected = useAppStore(s => s.sessions.find(item => item.id === s.activeSessionId) ?? s.draftModels)
  const settings = useAppStore(s => s.settings)
  const mode = useAppStore(s => s.composerMode)
  const probes = (['text', 'image'] as const).flatMap(kind =>
    (kind === 'text' ? provider.enableTextModels : provider.enableImageModels) === false ? [] :
      enabledModelIds(provider, kind).map(model => ({ kind, model, value: kind + '/' + model })))
  const current = mode === 'image' ? selected.selectedImageModel || settings?.defaultImageModel
    : selected.selectedTextModel || settings?.defaultTextModel
  const [choice, setChoice] = useState('')
  const active = probes.find(m => m.value === choice) ?? probes.find(m => m.kind === mode && m.model === current) ?? probes[0]
  const [health, setHealth] = useState<ProviderHealthCheckResult>()
  const [probe, setProbe] = useState<ProbeResult>()
  const [usage, setUsage] = useState<ProviderUsage>()
  const [checking, setChecking] = useState<'connection' | 'model'>()
  const [confirm, setConfirm] = useState(false)
  const [failed, setFailed] = useState(false)
  const version = useRef(0)
  const { path, unit, remaining, used, total } = provider.usageMapping ?? {}

  // Editing the route, credentials or selected model invalidates previous and in-flight diagnostics.
  useLayoutEffect(() => {
    setChecking(undefined)
    setHealth(undefined)
    setUsage(undefined)
    setProbe(undefined)
    setFailed(false)
    setConfirm(false)
    return () => { version.current++ }
  }, [provider.apiKey, provider.useCustomBaseUrl, provider.customBaseUrl, provider.gateway, provider.includeAccountCredits,
    provider.textApiType, provider.imageApiType, provider.imageDelivery, path, unit, remaining, used, total, active?.value])

  async function check(kind: 'connection' | 'model') {
    const id = ++version.current
    setChecking(kind)
    setFailed(false)
    setConfirm(false)
    const api = window.aritsia.openai
    try {
      if (kind === 'model' && active) {
        setProbe(undefined)
        const result = await api.testProviderModel(provider, { model: active.model, kind: active.kind })
        if (id === version.current) setProbe(result)
        return
      }
      const image = active ? active.kind === 'image' : provider.enableTextModels === false ||
        ['comfyui', 'sd_webui'].includes(provider.imageApiType)
      const base = image ? getDefaultImageBaseUrl(provider.imageApiType) : getDefaultTextBaseUrl(provider.textApiType)
      setHealth(undefined)
      setUsage(undefined)
      setProbe(undefined)
      await Promise.all([
        api.checkProviderHealth({
          apiKey: provider.apiKey.trim(), customBaseUrl: provider.customBaseUrl.trim(),
          useCustomBaseUrl: provider.useCustomBaseUrl, imageApiType: image ? provider.imageApiType : undefined
        }, base, active?.model).then(value => { if (id === version.current) setHealth(value) }),
        api.getProviderUsage(provider).then(value => { if (id === version.current) setUsage(value) })
      ])
    } catch {
      if (id === version.current) setFailed(true)
    } finally {
      if (id === version.current) setChecking(undefined)
    }
  }

  return (
    <section className="space-y-3 text-xs text-ag-secondary">
      <GatewaySettings provider={provider} updateProvider={updateProvider} zh={zh} />
      <div className="flex items-center flex-wrap gap-2">
        {probes.length > 0 && (
          <div className="min-w-0 flex-[1_1_190px]">
            <MenuSelect label={zh ? '检查模型' : 'Model to check'} value={active.value} onChange={setChoice}
              disabled={!!checking} searchable={false}
              options={probes.map(p => ({
                value: p.value, label: p.model,
                detail: p.kind === 'text' ? (zh ? '文本' : 'Text') : (zh ? '生图' : 'Image')
              }))} />
          </div>
        )}
        <button type="button" className="md-button md-tonal" disabled={!!checking} onClick={() => void check('connection')}>
          <Activity className={checking === 'connection' ? 'size-[18px] animate-pulse' : 'size-[18px]'} />
          {zh ? '连通性检查' : 'Check connection'}
        </button>
        {active && !confirm && (
          <button type="button" className="md-button" disabled={!!checking} onClick={() => setConfirm(true)}>
            {checking === 'model' ? (zh ? '测试中…' : 'Testing…') : (zh ? '测试当前模型' : 'Test model')}
          </button>
        )}
      </div>
      {confirm && active && (
        <div className="flex items-center gap-2 flex-wrap" role="alert">
          <span className="break-words text-ag-text">
            {active.model} · {active.kind === 'image'
              ? (zh ? '将生成一张测试图并保存到缓存，可能产生费用。' : 'Generate one image in the cache. Charges may apply.')
              : (zh ? '将发送一次简短文本请求，可能产生费用。' : 'Send one short text request. Charges may apply.')}
          </span>
          <button type="button" className="md-button" onClick={() => setConfirm(false)}>{zh ? '取消' : 'Cancel'}</button>
          <button type="button" className="md-button md-filled" onClick={() => void check('model')}>
            {zh ? '确认测试' : 'Confirm test'}
          </button>
        </div>
      )}
      {failed && <p role="alert" className="text-ag-danger">{zh ? '查询失败' : 'Query failed'}</p>}
      {(health || usage || probe) && <ConnectionResult health={health} usage={usage} probe={probe} active={active} zh={zh} />}
    </section>
  )
}
