import { modelTrace } from '../../core/network-trace'
import { generateChatTitle } from '../../core/chat-title'
import { ipcMain } from 'electron'
import type { ApiEndpointConfig } from '@shared/types'
import { filterImageModels, filterTextModels, type ModelVendor } from '@shared/models'
import { assertAuthorizedSender } from '../ipc-guard'
import { fetchVendorLogoPath } from '../vendor-logos'
import { checkProviderHealth, fetchOpenAIModels, resolveEffectiveTextConfig } from '../openai-service'
import type { IpcServices } from './services'

export function registerModelsHandlers(
  { storage, audit }: Pick<IpcServices, 'storage' | 'audit'>
): void {
  ipcMain.handle('logo:getVendorUrl', async (_ev, vendor: ModelVendor) => {
    return await fetchVendorLogoPath(vendor, storage.getCacheDir(), audit)
  })

  ipcMain.handle(
    'openai:fetchModels',
    async (_ev, config: ApiEndpointConfig & { imageApiType?: string }, fallbackBaseUrl?: string) => {
      const { all } = await fetchOpenAIModels(config, fallbackBaseUrl, audit)
      return {
        all,
        textModels: filterTextModels(all),
        imageModels: filterImageModels(all)
      }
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
