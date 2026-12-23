import { afterEach, expect, it, vi } from 'vitest'
import { fetchModelsNative } from '../src/core/android-openai'
import { fetchOpenAIModels } from '../src/main/openai-service'
import { autoPopulateModelProfiles, catalogEntries, OFFICIAL_OPENAI_BASE_URL } from '../src/shared/models'
import { listRemoteModels } from '../src/core/model-discovery'

const config = { apiKey: 'fixture', useCustomBaseUrl: true, customBaseUrl: 'https://openrouter.ai/api/v1/' }
const data = [
  { id: 'maker/image-reader', architecture: { input_modalities: ['image'], output_modalities: ['text'] }, context_length: 75000 },
  { id: 'maker/painter', architecture: { output_modalities: ['image'] } },
  { id: 'google/gemini-image', architecture: { output_modalities: ['image', 'text'] }, context_length: 131072 },
  { id: 'maker/embedding', architecture: { output_modalities: ['embeddings'] } },
  { id: 'openai/gpt-4o', architecture: { output_modalities: ['text'] }, context_length: 80000 },
  { id: 'openai/gpt-image-1' }
]

afterEach(() => vi.unstubAllGlobals())

it.each(['desktop', 'android'])('discovers OpenRouter text, image and multimodal outputs on %s', async (platform) => {
  const urls: string[] = []
  function send(url: string) {
    urls.push(url)
    return JSON.stringify({ data })
  }
  vi.stubGlobal('fetch', async (url: string) => new Response(send(url)))
  const bridge = {
    __aritsiaNativeResolve: undefined as Window['__aritsiaNativeResolve'],
    AritsiaNative: {
      invoke(id: string, method: string, payload: string) {
        expect(method).toBe('http.request')
        const result = { ok: true, status: 200, text: send(JSON.parse(payload).url) }
        bridge.__aritsiaNativeResolve?.(id, true, JSON.stringify(result))
      }
    }
  }
  vi.stubGlobal('window', bridge)
  const catalog = await (platform === 'desktop' ? fetchOpenAIModels : fetchModelsNative)(config)
  expect(urls).toEqual(['https://openrouter.ai/api/v1/models?output_modalities=text,image'])
  expect(catalog.textModels).toEqual(['google/gemini-image', 'maker/image-reader', 'openai/gpt-4o'])
  expect(catalog.imageModels).toEqual(['google/gemini-image', 'maker/painter', 'openai/gpt-image-1'])
  expect(catalogEntries(catalog).map(({ id, kind }) => [id, kind])).toEqual([
    ['google/gemini-image', 'both'], ['maker/image-reader', 'text'], ['maker/painter', 'image'],
    ['openai/gpt-4o', 'text'], ['openai/gpt-image-1', 'image']
  ])
  const edits = autoPopulateModelProfiles(catalog.textModels, {}, catalog.contextLengths)
  expect(edits['google/gemini-image']?.contextLength).toBe(131072)
  expect(edits['maker/image-reader']?.contextLength).toBe(75000)
  expect(edits['openai/gpt-4o']?.contextLength).toBe(80000)
  // A user's previous setting takes precedence even after refreshing the provider.
  const changed = { ...edits, 'openai/gpt-4o': { ...edits['openai/gpt-4o'], contextLength: 65536 } }
  expect(autoPopulateModelProfiles(catalog.textModels, changed, catalog.contextLengths)).toBe(changed)
})

it('does not send OpenRouter-specific query parameters to other hosts', async () => {
  const base = 'https://openrouter.ai.example.com/v1'
  const get = vi.fn(async () => ({ data: ['gpt-4o', 'gpt-image-1'] }))
  const catalog = await listRemoteModels(base, 'fixture', OFFICIAL_OPENAI_BASE_URL, get)
  expect(get).toHaveBeenCalledWith(base + '/models', expect.anything())
  expect(catalog).toEqual({ all: ['gpt-4o', 'gpt-image-1'], textModels: ['gpt-4o'], imageModels: ['gpt-image-1'] })
})
