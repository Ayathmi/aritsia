import { isGeminiApiUrlOrKey, stripGeminiModelPrefix } from '@shared/image-response'
import { filterImageModels, filterTextModels, OFFICIAL_GEMINI_BASE_URL } from '@shared/models'
import { detectRelayVendor } from '@shared/model-vendors'
import type { ModelCatalog } from '@shared/types'
import { geminiHeaders } from './gemini'

interface ModelInfo {
  id?: string
  model?: string
  name?: string
  supportedGenerationMethods?: string[]
  architecture?: { output_modalities?: string[] }
  context_length?: number
}
type ModelList = Array<ModelInfo | string>
type ModelsPage = { data?: ModelList; models?: ModelList; nextPageToken?: string }

export async function listRemoteModels(
  baseUrl: string,
  key: string,
  defaultUrl: string,
  getPage: (url: string, headers: Record<string, string>) => Promise<ModelsPage | ModelList>
): Promise<ModelCatalog> {
  const native = defaultUrl === OFFICIAL_GEMINI_BASE_URL || isGeminiApiUrlOrKey(baseUrl, key)
  // OpenRouter's unfiltered endpoint excludes image-only models.
  const openRouter = !native && detectRelayVendor(baseUrl) === 'openrouter'
  const headers: Record<string, string> = native
    ? geminiHeaders(baseUrl, key)
    : { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) }
  const ids = new Set<string>()
  const modalities = new Map<string, string[]>()
  const contextLengths: Record<string, number> = Object.create(null)
  const pages = new Set<string>()
  let token: string | undefined
  do {
    const query = openRouter ? '?output_modalities=text,image' : token ? '?pageToken=' + encodeURIComponent(token) : ''
    const page = await getPage(baseUrl + '/models' + query, headers)
    const entries = Array.isArray(page) ? page : page.data ?? page.models ?? []
    for (const entry of entries) {
      if (!entry) continue
      let id: string
      if (typeof entry === 'string') {
        id = entry
      } else {
        if (native && entry.supportedGenerationMethods && !entry.supportedGenerationMethods.includes('generateContent')) continue
        id = entry.id || entry.model || entry.name || ''
      }
      const name = stripGeminiModelPrefix(id)
      if (!name) continue
      if (openRouter && typeof entry !== 'string') {
        const outputs = entry.architecture?.output_modalities
        if (outputs?.length) {
          if (!outputs.includes('text') && !outputs.includes('image')) continue
          modalities.set(name, outputs)
        }
        const length = entry.context_length
        if (length && Number.isSafeInteger(length) && length > 0) contextLengths[name] = length
      }
      ids.add(name)
    }
    token = native && !Array.isArray(page) ? page.nextPageToken : undefined
    if (token) {
      if (pages.has(token)) throw new Error('Gemini returned a repeated model list page token.')
      pages.add(token)
    }
  } while (token)
  const all = [...ids]
  if (!openRouter) return { all, textModels: filterTextModels(all), imageModels: filterImageModels(all) }
  // Input vision does not imply image generation. Output capabilities can also overlap.
  const untyped = all.filter((id) => !modalities.has(id))
  const textModels = filterTextModels(untyped)
  const imageModels = filterImageModels(untyped)
  for (const [id, outputs] of modalities) {
    if (outputs.includes('text')) textModels.push(id)
    if (outputs.includes('image')) imageModels.push(id)
  }
  return { all, textModels: textModels.sort(), imageModels: imageModels.sort(), contextLengths }
}
