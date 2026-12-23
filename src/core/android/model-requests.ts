import type { AritsiaBridge } from '@shared/bridge-types'
import { modelTrace } from '../network-trace'
import { redactSensitiveText, validateEndpointBaseUrl } from '@shared/security'
import type { AndroidAuditStore } from '../android-audit'
import { generateChatTitle } from '../chat-title'
import { invokeNative, type NativeHttpResponse } from '../native-protocol'
import { HttpRequestError, resolveEffectiveTextConfig } from '../pure-engine'
import { isLocalImageApi } from '../local-images'
import {
  fetchModelsNative,
  runImageGenerationNativeWithRetry as runNativeImageRequest,
  runTextStreamNativeWithRetry as runNativeTextRequest
} from '../android-openai'

type Providers = Pick<AritsiaBridge['openai'], 'generateTitle' | 'fetchModels' | 'checkProviderHealth'>

export function createModelRequests(audit: AndroidAuditStore, loadSettings: AritsiaBridge['settings']['get']) {
  const requestText: typeof runNativeTextRequest = (request) => runNativeTextRequest({ ...request, audit })
  const requestImage: typeof runNativeImageRequest = (request) => runNativeImageRequest({ ...request, audit })

  const providers: Providers = {
    generateTitle: async (input) => {
      const settings = await loadSettings()
      const endpoint = resolveEffectiveTextConfig(settings, input.providerId)
      const trace = modelTrace({ audit, settings, providerId: input.providerId }, 'text', input.model, endpoint.apiKey)
      return generateChatTitle(endpoint, input, async ({ url, headers, body }) => {
        const response = await invokeNative<NativeHttpResponse>('http.request', {
          requestId: crypto.randomUUID(), method: 'POST', url, headers, body, timeoutMs: 30000
        })
        trace.received(response.status, !response.ok ? response.text : undefined)
        if (!response.ok) throw new HttpRequestError(response.status, response.error || response.text || 'Title request failed')
        return JSON.parse(response.text)
      }, trace)
    },
    fetchModels: (config, fallback) => fetchModelsNative(config, fallback, audit),

    checkProviderHealth: async (config, fallbackBaseUrl, expectedModel) => {
      const started = Date.now()
      const targetUrl =
        config.useCustomBaseUrl && config.customBaseUrl.trim()
          ? config.customBaseUrl.trim()
          : fallbackBaseUrl || 'https://api.openai.com/v1'
      const urlCheck = validateEndpointBaseUrl(targetUrl)
      if (!urlCheck.ok) {
        return {
          ok: false,
          httpStatus: 0,
          status: 'invalid_format' as const,
          latencyMs: Date.now() - started,
          modelCount: 0,
          isLocalLoopback: false,
          message: urlCheck.error || 'Invalid Base URL'
        }
      }
      if (!config.apiKey.trim() && !urlCheck.isLocalLoopback && !isLocalImageApi(config.imageApiType)) {
        return {
          ok: false,
          httpStatus: 400,
          status: 'invalid_format' as const,
          latencyMs: Date.now() - started,
          modelCount: 0,
          isLocalLoopback: false,
          message: 'API Key is empty'
        }
      }
      try {
        const fetched = await fetchModelsNative(config, fallbackBaseUrl, audit, { expectedModel })
        const latencyMs = Date.now() - started
        if (
          expectedModel &&
          fetched.all.length > 0 &&
          !fetched.all.some((m) => m.toLowerCase() === expectedModel.toLowerCase())
        ) {
          return {
            ok: false,
            httpStatus: 404,
            status: 'model_mismatch' as const,
            latencyMs,
            modelCount: fetched.all.length,
            isLocalLoopback: urlCheck.isLocalLoopback,
            message: `Model "${expectedModel}" not found`
          }
        }
        return {
          ok: true,
          httpStatus: 200,
          status: 'ok' as const,
          latencyMs,
          modelCount: fetched.all.length,
          isLocalLoopback: urlCheck.isLocalLoopback,
          message: 'OK'
        }
      } catch (err) {
        const msg = redactSensitiveText(err instanceof Error ? err.message : String(err))
        const codeMatch = /\bHTTP\s*(\d{3})\b|\b(400|401|402|403|404|422|429|500|502|503|504)\b/i.exec(msg)
        const parsedCode = codeMatch ? Number(codeMatch[1] || codeMatch[2]) : 0
        const status = /\b401\b|\b403\b|unauthoriz|invalid.*key/i.test(msg)
          ? ('invalid_key' as const)
          : /\b402\b|\b429\b|quota|balance|insufficient/i.test(msg)
            ? ('insufficient_quota' as const)
            : ('network_error' as const)
        return {
          ok: false,
          httpStatus: parsedCode || (status === 'invalid_key' ? 401 : status === 'insufficient_quota' ? 429 : 0),
          status,
          latencyMs: Date.now() - started,
          modelCount: 0,
          isLocalLoopback: urlCheck.isLocalLoopback,
          message: msg
        }
      }
    }
  }

  return { requestText, requestImage, providers }
}

export type ModelRequests = ReturnType<typeof createModelRequests>
