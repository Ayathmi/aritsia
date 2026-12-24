import type { AritsiaBridge } from '@shared/bridge-types'
import { modelTrace } from '../network-trace'
import { checkConnection, testProviderModel } from '../provider-check'
import { queryProviderUsage, type CheckHttp } from '../provider-usage'
import type { GetEnv } from './environment'
import type { AndroidAuditStore } from '../android-audit'
import { generateChatTitle } from '../chat-title'
import { invokeNative, type NativeHttpResponse } from '../native-protocol'
import { HttpRequestError, resolveEffectiveTextConfig } from '../pure-engine'
import {
  fetchModelsNative,
  runImageGenerationNativeWithRetry as runNativeImageRequest,
  runTextStreamNativeWithRetry as runNativeTextRequest
} from '../android-openai'

type Providers = Pick<AritsiaBridge['openai'],
  'generateTitle' | 'fetchModels' | 'checkProviderHealth' | 'getProviderUsage' | 'testProviderModel'>

const checkHttp: CheckHttp = input => invokeNative<NativeHttpResponse>('http.request', {
  ...input, requestId: crypto.randomUUID(), noRedirect: true
})

export function createModelRequests(audit: AndroidAuditStore, loadSettings: AritsiaBridge['settings']['get'], getEnv: GetEnv) {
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

    checkProviderHealth: (config, fallback, expectedModel) =>
      checkConnection(config, fallback, expectedModel, () => fetchModelsNative(config, fallback, audit, { expectedModel })),
    getProviderUsage: provider => queryProviderUsage(provider, checkHttp, audit),
    testProviderModel: (provider, probe) =>
      testProviderModel(provider, probe, checkHttp, async request =>
        requestImage({ ...request, generatedDir: (await getEnv()).cacheDir }), audit)
  }

  return { requestText, requestImage, providers }
}

export type ModelRequests = ReturnType<typeof createModelRequests>
