import type { ImageApiType, Locale, ModelProfile, ProviderConfig, ProviderModelEntry, TextApiType } from '@shared/types'
import {
  autoPopulateModelProfiles,
  OFFICIAL_BAILIAN_BASE_URL,
  OFFICIAL_COMFYUI_BASE_URL,
  OFFICIAL_GEMINI_BASE_URL,
  OFFICIAL_OLLAMA_BASE_URL,
  OFFICIAL_OPENAI_BASE_URL,
  OFFICIAL_SCNET_BASE_URL,
  OFFICIAL_SD_WEBUI_BASE_URL,
  OFFICIAL_VOLCENGINE_BASE_URL
} from '@shared/models'

export const PROVIDER_PRESETS: Array<{
  name: string
  isLocal?: boolean
  textApiType: TextApiType
  imageApiType: ImageApiType
  useCustomBaseUrl: boolean
  customBaseUrl: string
  defaultModels?: ProviderModelEntry[]
}> = [
  {
    name: 'OpenAI',
    textApiType: 'responses',
    imageApiType: 'images',
    useCustomBaseUrl: false,
    customBaseUrl: OFFICIAL_OPENAI_BASE_URL
  },
  {
    name: 'Gemini',
    textApiType: 'gemini',
    imageApiType: 'gemini',
    useCustomBaseUrl: false,
    customBaseUrl: OFFICIAL_GEMINI_BASE_URL,
    defaultModels: [
      { id: 'gemini-2.5-flash', enabled: true, kind: 'text' },
      { id: 'gemini-2.5-flash-image', enabled: true, kind: 'image' },
      { id: 'gemini-3-pro-image-preview', enabled: true, kind: 'image' },
      { id: 'gemini-3.1-flash-image-preview', enabled: true, kind: 'image' },
      { id: 'gemini-nano-banana-3', enabled: true, kind: 'image' }
    ]
  },
  {
    name: 'Doubao',
    textApiType: 'chat_completions',
    imageApiType: 'volcengine',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_VOLCENGINE_BASE_URL
  },
  {
    name: 'Bailian',
    textApiType: 'chat_completions',
    imageApiType: 'bailian',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_BAILIAN_BASE_URL
  },
  {
    name: 'SCNet',
    textApiType: 'chat_completions',
    imageApiType: 'scnet',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_SCNET_BASE_URL
  },
  {
    name: 'Ollama',
    isLocal: true,
    textApiType: 'chat_completions',
    imageApiType: 'images',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_OLLAMA_BASE_URL,
    defaultModels: [
      { id: 'qwen2.5:14b', enabled: true, kind: 'text' },
      { id: 'qwen2.5vl:7b', enabled: true, kind: 'text' }
    ]
  },
  {
    name: 'ComfyUI',
    isLocal: true,
    textApiType: 'chat_completions',
    imageApiType: 'comfyui',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_COMFYUI_BASE_URL,
    defaultModels: [{ id: 'comfyui-default-checkpoint', enabled: true, kind: 'image' }]
  },
  {
    name: 'SD WebUI',
    isLocal: true,
    textApiType: 'chat_completions',
    imageApiType: 'sd_webui',
    useCustomBaseUrl: true,
    customBaseUrl: OFFICIAL_SD_WEBUI_BASE_URL,
    defaultModels: [{ id: 'sd-webui-active-model', enabled: true, kind: 'image' }]
  }
]

export type ModelKind = 'text' | 'image'

export function enabledModelIds(provider: ProviderConfig | null | undefined, kind: ModelKind) {
  return provider?.models
    .filter((m) => m.enabled && (m.kind === kind || m.kind === 'both'))
    .map((m) => m.id) ?? []
}

export function providerOptions(providers: ProviderConfig[], locale: Locale, showCounts = false) {
  return providers.map((p, idx) => {
    const name = p.name || (locale === 'zh_CN' ? `未命名供应商 ${idx + 1}` : `Provider ${idx + 1}`)
    return {
      value: p.id,
      label: showCounts ? `${name} (${p.models.filter((m) => m.enabled).length}/${p.models.length})` : name
    }
  })
}

export function mergeProviderEdits(saved: ProviderConfig[], edits: ReadonlyMap<string, ProviderConfig | null>) {
  const byId = new Map(saved.map((provider) => [provider.id, provider]))
  edits.forEach((value, id) => {
    if (value) byId.set(id, value)
    else byId.delete(id)
  })
  return [...byId.values()]
}

export function eligibleProviders(providers: ProviderConfig[], textId: string, imageId: string) {
  const textEligibleProviders = providers.filter((p) => p.enableTextModels !== false)
  const imageEligibleProviders = providers.filter((p) => p.enableImageModels !== false)

  const defaultTextProvider =
    textEligibleProviders.find((p) => p.id === textId) ||
    textEligibleProviders[0] ||
    null
  const defaultImageProvider =
    imageEligibleProviders.find((p) => p.id === imageId) ||
    imageEligibleProviders[0] ||
    null
  return { providers, textEligibleProviders, imageEligibleProviders, defaultTextProvider, defaultImageProvider }
}

export function providerSettings(
  choices: ReturnType<typeof eligibleProviders>,
  textModel: string,
  imageModel: string
) {
  const { providers, textEligibleProviders, imageEligibleProviders, defaultTextProvider, defaultImageProvider } = choices
  const allEnabledText = Array.from(
    new Set(textEligibleProviders.flatMap((p) => enabledModelIds(p, 'text')))
  )
  const allEnabledImg = Array.from(
    new Set(imageEligibleProviders.flatMap((p) => enabledModelIds(p, 'image')))
  )
  const defTextP = defaultTextProvider || providers[0]
  const defImgP = defaultImageProvider || providers[0]
  return {
    providers: providers.map((p, idx) => ({
      ...p,
      name: p.name.trim() || `Provider ${idx + 1}`
    })),
    defaultTextProviderId: defTextP?.id || '',
    defaultImageProviderId: defImgP?.id || '',
    defaultTextModel: textModel.trim(),
    defaultImageModel: imageModel.trim(),
    cachedTextModels: allEnabledText,
    cachedImageModels: allEnabledImg
  }
}

// Keep only newly detected fields in the overlay so later saves still flow through.
export function detectedProfileEdits(
  ids: string[],
  saved: Record<string, ModelProfile>,
  edits: Record<string, ModelProfile>
) {
  const current = { ...saved, ...edits }
  const detected = autoPopulateModelProfiles(ids, current)
  if (current === detected) return edits
  const next = { ...edits }
  for (const id of Object.keys(detected)) {
    if (current[id] !== detected[id]) next[id] = detected[id]
  }
  return next
}
