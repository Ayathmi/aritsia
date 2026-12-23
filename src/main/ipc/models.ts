import { modelTrace } from '../../core/network-trace'
import { generateChatTitle } from '../../core/chat-title'
import { ipcMain } from 'electron'
import type { ApiEndpointConfig } from '@shared/types'
import { assertAuthorizedSender } from '../ipc-guard'
import { checkProviderHealth, fetchOpenAIModels, resolveEffectiveTextConfig } from '../openai-service'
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

  ipcMain.handle('openai:generateTitle', async (event, input: { providerId?: string; model: string; prompt: string }) => {
    assertAuthorizedSender(event)
    const settings = storage.getSettings()
    const endpoint = resolveEffectiveTextConfig(settings, input.providerId)
    const trace = modelTrace({ audit, settings, providerId: input.providerId }, 'text', input.model, endpoint.apiKey)
    return generateChatTitle(endpoint, input, undefined, trace)
  })
}
