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
    return await fetchVendorLogoPath(vendor, storage.getCacheDir())
  })

  ipcMain.handle(
    'openai:fetchModels',
    async (_ev, config: ApiEndpointConfig & { imageApiType?: string }, fallbackBaseUrl?: string) => {
      const { all } = await fetchOpenAIModels(config, fallbackBaseUrl)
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
      return await checkProviderHealth(config, fallbackBaseUrl, expectedModel)
    }
  )

  ipcMain.handle('openai:generateTitle', async (event, input: { providerId?: string; model: string; prompt: string }) => {
    assertAuthorizedSender(event)
    const settings = storage.getSettings()
    const endpoint = resolveEffectiveTextConfig(settings, input.providerId)
    const provider = settings.providers.find((p) => p.id === (input.providerId || settings.defaultTextProviderId))
    let status: 'ok' | 'error' = 'error'
    try {
      const title = await generateChatTitle(endpoint, input)
      status = 'ok'
      return title
    } finally {
      audit.recordNetwork({
        kind: 'text', model: input.model, status,
        endpointHost: new URL(endpoint.baseUrl).host,
        providerName: provider?.name || 'Default',
        estimatedBytes: Buffer.byteLength(input.prompt.slice(0, 2400)), attachmentKinds: []
      })
    }
  })
}
