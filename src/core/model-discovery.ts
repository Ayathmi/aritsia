import { isGeminiApiUrlOrKey, stripGeminiModelPrefix } from '@shared/image-response'
import { OFFICIAL_GEMINI_BASE_URL } from '@shared/models'
import { geminiHeaders } from './gemini'

interface ModelInfo {
  id?: string
  model?: string
  name?: string
  supportedGenerationMethods?: string[]
}
type ModelList = Array<ModelInfo | string>
type ModelsPage = { data?: ModelList; models?: ModelList; nextPageToken?: string }

export async function listRemoteModels(
  baseUrl: string,
  key: string,
  defaultUrl: string,
  getPage: (url: string, headers: Record<string, string>) => Promise<ModelsPage | ModelList>
): Promise<string[]> {
  const native = defaultUrl === OFFICIAL_GEMINI_BASE_URL || isGeminiApiUrlOrKey(baseUrl, key)
  const headers: Record<string, string> = native
    ? geminiHeaders(baseUrl, key)
    : { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) }
  const ids = new Set<string>()
  const pages = new Set<string>()
  let token: string | undefined
  do {
    const query = token ? '?pageToken=' + encodeURIComponent(token) : ''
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
      if (name) ids.add(name)
    }
    token = native && !Array.isArray(page) ? page.nextPageToken : undefined
    if (token) {
      if (pages.has(token)) throw new Error('Gemini returned a repeated model list page token.')
      pages.add(token)
    }
  } while (token)
  return [...ids]
}
