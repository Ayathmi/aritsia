import type { ImageApiType, Locale, TextApiType } from '@shared/types'
import { t, type TranslationKey } from '@shared/i18n'

const textProtocols = {
  responses: 'apiTypeResponses',
  chat_completions: 'apiTypeChat',
  gemini: 'apiTypeGemini'
} satisfies Record<TextApiType, TranslationKey>

const imageProtocols = {
  images: 'apiTypeImages',
  responses: 'apiTypeResponsesImage',
  volcengine: 'apiTypeVolcengine',
  bailian: 'apiTypeBailian',
  scnet: 'apiTypeScnet',
  gemini: 'apiTypeGemini'
} satisfies Record<Exclude<ImageApiType, 'comfyui' | 'sd_webui'>, TranslationKey>

export function protocolOptions(locale: Locale, kind: 'text' | 'image', includeLocal = false) {
  const protocols = kind === 'text' ? textProtocols : imageProtocols
  const options = Object.entries(protocols).map(([value, key]) => ({
    value,
    label: t(locale, key)
  }))
  if (kind === 'image' && includeLocal) {
    options.push({ value: 'comfyui', label: 'ComfyUI' }, { value: 'sd_webui', label: 'SD WebUI' })
  }
  return options
}
