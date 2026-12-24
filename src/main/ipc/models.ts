import { modelTrace } from '../../core/network-trace'
import { generateChatTitle } from '../../core/chat-title'
import { ipcMain } from 'electron'
import type { ApiEndpointConfig, ProviderConfig } from '@shared/types'
import type { ModelProbe } from '@shared/provider-check'
import { fetchCheck, testProviderModel } from '../../core/provider-check'
import { queryProviderUsage } from '../../core/provider-usage'
import { assertAuthorizedSender } from '../ipc-guard'
import { checkProviderHealth, fetchOpenAIModels, resolveEffectiveTextConfig, runImageGenerationWithRetry } from '../openai-service'
import type { IpcServices } from './services'

export function registerModelsHandlers(
  { storage, audit }: Pick<IpcServices, 'storage' | 'audit'>
): void {
  ipcMain.handle(
    'openai:fetchModels',
    async (_ev, config: ApiEndpointConfig & { imageApiType?: string }, fallbackBaseUrl?: string) => {
      return fetchOpenAIModels(config, fallbackBaseUrl, audit)
    }
  )

  ipcMain.handle(
    'openai:checkProviderHealth',
    async (
      _ev,
      config: ApiEndpointConfig & { imageApiType?: string },
      fallbackBaseUrl?: string,
      expectedModel?: string
    ) => {
      return await checkProviderHealth(config, fallbackBaseUrl, expectedModel, audit)
    }
  )

  ipcMain.handle('openai:getProviderUsage', (event, provider: ProviderConfig) => {
    assertAuthorizedSender(event)
    return queryProviderUsage(provider, fetchCheck, audit)
  })

  ipcMain.handle('openai:testProviderModel', (event, provider: ProviderConfig, probe: ModelProbe) => {
    assertAuthorizedSender(event)
    return testProviderModel(provider, probe, fetchCheck, request =>
      runImageGenerationWithRetry({ ...request, audit, generatedDir: storage.getCacheDir() }), audit)
  })

  ipcMain.handle('openai:generateTitle', async (event, input: { providerId?: string; model: string; prompt: string }) => {
    assertAuthorizedSender(event)
    const settings = storage.getSettings()
    const endpoint = resolveEffectiveTextConfig(settings, input.providerId)
    const trace = modelTrace({ audit, settings, providerId: input.providerId }, 'text', input.model, endpoint.apiKey)
    return generateChatTitle(endpoint, input, undefined, trace)
  })
}
