import { normalizeBaseUrl, getDefaultTextBaseUrl, OFFICIAL_OPENAI_BASE_URL } from '@shared/models'
import type { NetworkRecorder } from '@shared/request-audit'
import type { ApiEndpointConfig, GeneratedImageItem, ImageGenerationParams, ModelCatalog, ProviderConfig } from '@shared/types'
import type { CheckStatus, ModelProbe, ProbeResult, ProviderHealthCheckResult } from '@shared/provider-check'
import { redactSensitiveText, validateEndpointBaseUrl } from '@shared/security'
import { finalImageCount } from './image-delivery'
import { isLocalImageApi } from './local-images'
import { NetworkTrace } from './network-trace'
import { createDefaultSettings, HttpRequestError } from './pure-engine'
import type { CheckHttp } from './provider-usage'
import { requestShortText } from './short-text'

export function describeFailure(error: unknown, secret: string): Pick<ProbeResult, 'status' | 'message' | 'httpStatus'> {
  const msg = error instanceof Error ? error.message : String(error)
  const message = redactSensitiveText(secret ? msg.split(secret).join('[REDACTED]') : msg).slice(0, 500)
  const httpStatus = error instanceof HttpRequestError ? error.status
    : Number(message.match(/\b(?:HTTP\s+|status[:\s]+)(\d{3})\b/i)?.[1] ?? 0)
  let status: CheckStatus
  if (httpStatus === 401 || /invalid[_ ](?:api[_ ])?key|authentication[_ ]error|unauthorized|密钥无效/i.test(message)) status = 'invalid_key'
  else if (httpStatus === 402 || /insufficient[_ ](?:quota|balance|credit)|(?:quota|balance|credit)[_ ]exhausted|余额不足|额度不足/i.test(message)) status = 'insufficient_quota'
  else if (httpStatus === 429 || /rate[_ ]limit|too many requests|请求频率/i.test(message)) status = 'rate_limited'
  else if (httpStatus === 403) status = 'forbidden'
  else if (httpStatus >= 300) status = 'service_error'
  else if (error instanceof SyntaxError || /empty response|no image/i.test(message)) status = 'invalid_response'
  else status = 'network_error'
  return { status, message, httpStatus }
}

export async function checkConnection(
  config: ApiEndpointConfig & { imageApiType?: string },
  fallback: string = OFFICIAL_OPENAI_BASE_URL,
  expectedModel: string | undefined, discover: () => Promise<ModelCatalog>
): Promise<ProviderHealthCheckResult> {
  const started = Date.now()
  const base = normalizeBaseUrl(config.useCustomBaseUrl, config.customBaseUrl, fallback)
  const check = validateEndpointBaseUrl(base)
  const key = config.apiKey.trim()
  const needsKey = !check.isLocalLoopback && !isLocalImageApi(config.imageApiType)
  const info = { ok: false, httpStatus: 0, latencyMs: 0, modelCount: 0, isLocalLoopback: check.isLocalLoopback }
  if (!check.ok || (needsKey && !key) || /\s/.test(key)) {
    return { ...info, status: 'invalid_format', message: check.error || (key ? 'Invalid API key format' : 'API key is empty') }
  }
  try {
    const { all } = await discover()
    const found = !expectedModel || all.some(m => m.toLowerCase() === expectedModel.toLowerCase())
    return {
      ...info, httpStatus: 200, latencyMs: Date.now() - started, modelCount: all.length,
      ok: found, status: found ? 'ok' : 'model_mismatch', message: found ? 'OK' : 'Model not listed'
    }
  } catch (error) {
    return { ...info, latencyMs: Date.now() - started, ...describeFailure(error, key) }
  }
}

export const fetchCheck: CheckHttp = async ({ url, timeoutMs, ...init }) => {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' })
  return { status: response.status, text: await response.text() }
}

type ImageProbe = (request: {
  singleAttempt: true
  requestId: string
  sessionId: string
  itemId: string
  settings: ReturnType<typeof createDefaultSettings>
  providerId: string
  params: ImageGenerationParams
  signal: AbortSignal
  emit: () => void
}) => Promise<GeneratedImageItem[]>

/** Separate voluntary billable probe. Never send a conversation, tools or fallback routing. */
export async function testProviderModel(
  provider: ProviderConfig, probe: ModelProbe, send: CheckHttp, generate: ImageProbe, audit?: NetworkRecorder
): Promise<ProbeResult> {
  const started = Date.now()
  const apiKey = provider.apiKey.trim()
  const { kind, model } = probe
  if (!model || !provider.models.some(m => m.enabled && m.id === model && (m.kind === kind || m.kind === 'both')) ||
      (kind === 'image' ? provider.enableImageModels : provider.enableTextModels) === false) {
    return { ok: false, status: 'invalid_format', httpStatus: 0, latencyMs: 0, message: 'Select an enabled model' }
  }
  try {
    if (kind === 'text') {
      const apiType = provider.textApiType
      const baseUrl = normalizeBaseUrl(provider.useCustomBaseUrl, provider.customBaseUrl, getDefaultTextBaseUrl(apiType))
      const trace = new NetworkTrace(audit, { kind: 'probe', apiKey, providerName: provider.name, model })
      await requestShortText({
        endpoint: { apiKey, baseUrl, apiType }, model, maxTokens: 128,
        system: 'This is a connectivity check. Reply with OK.', prompt: 'Ping', trace
      }, async ({ url, headers, body }) => {
        const response = await send({ url, method: 'POST', headers, body, timeoutMs: 45_000 })
        trace.received(response.status)
        if (response.status < 200 || response.status >= 300) {
          throw new HttpRequestError(response.status, (response.error || response.text || 'HTTP ' + response.status).slice(0, 500))
        }
        return JSON.parse(response.text)
      })
    } else {
      const requestId = crypto.randomUUID()
      const images = await generate({
        singleAttempt: true, requestId, sessionId: 'probe', itemId: requestId, providerId: provider.id,
        settings: { ...createDefaultSettings(''), providers: [provider], defaultImageProviderId: provider.id },
        params: {
          model, prompt: 'A simple blue circle on a white background.', size: '1024x1024',
          quality: 'auto', background: 'auto', n: 1, attachments: []
        },
        signal: AbortSignal.timeout(180_000), emit: () => {}
      })
      if (!finalImageCount(images)) throw new Error('No image returned')
    }
    return { ok: true, status: 'ok', httpStatus: 200, latencyMs: Date.now() - started, message: 'OK' }
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, ...describeFailure(error, apiKey) }
  }
}
