import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchModelsNative, runImageGenerationNativeWithRetry } from '../src/core/android-openai'
import { runContextCompaction } from '../src/core/compaction'
import { geminiImageBody, prepareGeminiTurn } from '../src/core/gemini'
import { createDefaultSettings, resolveEffectiveImageConfig, resolveEffectiveTextConfig } from '../src/core/pure-engine'
import { requestShortText } from '../src/core/short-text'
import {
  fetchOpenAIModels, runImageGenerationWithRetry,
  resolveEffectiveTextConfig as desktopTextConfig, resolveEffectiveImageConfig as desktopImageConfig
} from '../src/main/openai-service'
import { sizeToGeminiImageConfig } from '../src/shared/image-response'
import { OFFICIAL_GEMINI_BASE_URL, resolveModelProfile } from '../src/shared/models'
import { importSafeConfigTemplate, stripSecretsForExport } from '../src/shared/safe-config'
import type { ImageGenerationParams, ProviderConfig, TimelineItem } from '../src/shared/types'

const google: ProviderConfig = {
  id: 'google', name: 'Google', apiKey: 'fixture-key',
  textApiType: 'gemini', imageApiType: 'gemini', useCustomBaseUrl: false,
  customBaseUrl: '', enableTextModels: true, enableImageModels: true, models: []
}
const image: ImageGenerationParams = {
  model: 'models/gemini-3.1-flash-image-preview', prompt: 'Make a sprite', seed: 0,
  negativePrompt: 'text', background: 'auto', size: '512x512', quality: 'auto', n: 1, attachments: []
}
const endpoint = { apiKey: google.apiKey, apiType: google.textApiType, baseUrl: OFFICIAL_GEMINI_BASE_URL }

afterEach(() => vi.unstubAllGlobals())

it('keeps native protocols when sharing a credential-free provider', () => {
  const settings = createDefaultSettings('/test')
  settings.providers = [google]
  settings.defaultTextProviderId = google.id
  expect(resolveEffectiveTextConfig(settings)).toEqual(endpoint)
  const exported = stripSecretsForExport(settings)
  expect(JSON.stringify(exported)).not.toContain(google.apiKey)
  const imported = importSafeConfigTemplate(exported, createDefaultSettings('/test')).patch.providers
  expect(imported).toMatchObject([{ textApiType: 'gemini', imageApiType: 'gemini', apiKey: '' }])
})

it('preserves the OpenAI compatibility URL for legacy chat and uses native Google paths for images', () => {
  const settings = createDefaultSettings('/test')
  const legacy = OFFICIAL_GEMINI_BASE_URL + '/openai'
  settings.providers = [{ ...google, textApiType: 'chat_completions', useCustomBaseUrl: true, customBaseUrl: legacy + '/' }]
  expect(resolveEffectiveTextConfig(settings, google.id).baseUrl).toBe(legacy)
  expect(resolveEffectiveImageConfig(settings, google.id).baseUrl).toBe(OFFICIAL_GEMINI_BASE_URL)
})

it.each([
  ['', '/v1beta'], ['/', '/v1beta'], ['/v1beta/', '/v1beta'], ['/v1', '/v1'], ['/relay/v1beta', '/relay/v1beta']
])('adds a native version only to a bare Gemini origin (path "%s")', (path, expected) => {
  const settings = createDefaultSettings('/test')
  const origin = 'https://relay.example:8443'
  const provider = { ...google, useCustomBaseUrl: true, customBaseUrl: origin + path }
  settings.providers = [provider]
  expect(resolveEffectiveImageConfig(settings).baseUrl).toBe(origin + expected)
  expect(resolveEffectiveTextConfig(settings).baseUrl).toBe(origin + expected)
  provider.textApiType = 'chat_completions'
  expect(resolveEffectiveTextConfig(settings).baseUrl).toBe(origin + path.replace(/\/$/, ''))
})

it('uses generateContent and ignores thought summaries for short answers and context compaction', async () => {
  const model = 'gemini-2.5-pro'
  const send = vi.fn(async () => ({
    candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'work' }, { text: 'Answer' }] } }]
  }))
  const text = await requestShortText({ endpoint, model, system: 'Title', prompt: 'A', maxTokens: 384 }, send)
  expect(text).toBe('Answer')
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    url: OFFICIAL_GEMINI_BASE_URL + '/models/' + model + ':generateContent',
    headers: { 'x-goog-api-key': google.apiKey, 'Content-Type': 'application/json' },
    body: expect.stringContaining('"maxOutputTokens":384')
  }))
  const items: TimelineItem[] = Array.from({ length: 6 }, (_, i) => ({
    role: 'user', mode: 'text', content: String(i), id: String(i), createdAt: i
  }))
  expect(await runContextCompaction({ endpoint, model, items }, send)).toMatchObject({ summary: 'Answer' })
  expect(send).toHaveBeenCalledTimes(2)
})

it('maps multimodal chat input and turn roles to Gemini parts without sending OpenAI fields', () => {
  const result = prepareGeminiTurn([
    { role: 'system', content: 'Instructions' },
    { role: 'user', content: 'Question' },
    { role: 'assistant', content: 'Answer' },
    { role: 'user', content: [{ type: 'text', text: 'Analyze' }, { type: 'image_url', image_url: { url: 'data:image/webp;base64,QUJD' } }] }
  ], [], resolveModelProfile('gemini-2.5-flash'), 'off')
  expect(result.requestFields).toMatchObject({
    systemInstruction: { parts: [{ text: 'Instructions' }] },
    generationConfig: { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } }
  })
  expect(result.initialInput).toEqual([
    { role: 'user', parts: [{ text: 'Question' }] },
    { role: 'model', parts: [{ text: 'Answer' }] },
    { role: 'user', parts: [{ text: 'Analyze' }, { inlineData: { mimeType: 'image/webp', data: 'QUJD' } }] }
  ])
})

it('selects image settings according to the target model', () => {
  expect(geminiImageBody(image, []).generationConfig).toEqual({
    responseModalities: ['TEXT', 'IMAGE'], seed: 0, imageConfig: { aspectRatio: '1:1', imageSize: '512' }
  })
  expect(sizeToGeminiImageConfig('4096x512', 'auto', image.model)).toEqual({ aspectRatio: '8:1', imageSize: '4K' })
  expect(sizeToGeminiImageConfig('4096x512', 'auto', 'gemini-2.5-flash-image')).toEqual({ aspectRatio: '21:9' })
})

type Request = { url: string; headers: Record<string, string>; body?: string }
type Host = 'desktop' | 'android'

function mockHttp(host: Host, respond: (request: Request) => unknown) {
  const requests: Request[] = []
  const handle = (request: Request) => {
    requests.push(request)
    return JSON.stringify(respond(request))
  }
  if (host === 'desktop') {
    vi.stubGlobal('fetch', async (url: string, init: Request) => new Response(handle({ ...init, url })))
  } else {
    const bridge = {
      __aritsiaNativeResolve: undefined as Window['__aritsiaNativeResolve'],
      AritsiaNative: {
        invoke(id: string, method: string, encoded: string) {
          const params = JSON.parse(encoded)
          let result: unknown
          switch (method) {
            case 'http.request': result = { ok: true, status: 200, text: handle(params) }; break
            case 'fs.exists': result = fs.existsSync(params.path); break
            case 'fs.readBase64': result = fs.readFileSync(params.path).toString('base64'); break
            case 'fs.writeBase64': fs.writeFileSync(params.path, Buffer.from(params.base64, 'base64')); result = true; break
            default: throw new Error('Unexpected bridge call ' + method)
          }
          bridge.__aritsiaNativeResolve?.(id, true, JSON.stringify(result))
        }
      }
    }
    vi.stubGlobal('window', bridge)
  }
  return requests
}

describe.each<Host>(['desktop', 'android'])('native Gemini on %s', (host) => {
  it('uses the selected keyless loopback endpoint instead of the default remote provider', async () => {
    const settings = createDefaultSettings('/test')
    const local: ProviderConfig = {
      ...google, id: 'dev', name: 'Local', apiKey: '  ', useCustomBaseUrl: true,
      customBaseUrl: 'http://localhost:11434/v1/', textApiType: 'chat_completions', imageApiType: 'images'
    }
    settings.providers = [google, local]
    settings.defaultTextProviderId = settings.defaultImageProviderId = google.id
    settings.textApi = { ...google, apiType: 'gemini' }
    settings.imageApi = { ...google, apiType: 'gemini' }
    const text = host === 'desktop' ? desktopTextConfig : resolveEffectiveTextConfig
    const image = host === 'desktop' ? desktopImageConfig : resolveEffectiveImageConfig
    const route = { apiKey: 'local', baseUrl: 'http://localhost:11434/v1' }
    expect(text(settings, local.id)).toEqual({ ...route, apiType: 'chat_completions' })
    expect(image(settings, local.id)).toEqual({ ...route, apiType: 'images' })
    expect(text(settings)).toEqual(endpoint)
    expect(image(settings)).toEqual(endpoint)
    const requests = mockHttp(host, () => ({ data: [{ id: 'local-text' }] }))
    const list = host === 'desktop' ? fetchOpenAIModels : fetchModelsNative
    expect((await list(local)).all).toEqual(['local-text'])
    expect(requests[0].url).toBe(route.baseUrl + '/models')
    expect(requests[0].headers.Authorization).toBeUndefined()
    local.customBaseUrl = 'https://other.example/v1'
    expect(text(settings, local.id)).toEqual({ apiType: 'chat_completions', baseUrl: local.customBaseUrl, apiKey: '' })
    expect(image(settings, local.id)).toEqual({ apiType: 'images', baseUrl: local.customBaseUrl, apiKey: '' })
    await expect(list(local)).rejects.toThrow('API key is empty')
    expect(requests).toHaveLength(1)
  })

  it('discovers Gemini models at the same versioned root used for generation', async () => {
    const relay = { ...google, useCustomBaseUrl: true, customBaseUrl: 'https://creative.tokenfree.dev/' }
    const requests = mockHttp(host, () => ({ models: [{ name: 'models/gemini-3-pro-image' }] }))
    const list = host === 'desktop' ? fetchOpenAIModels : fetchModelsNative
    expect((await list(relay, OFFICIAL_GEMINI_BASE_URL)).all).toEqual(['gemini-3-pro-image'])
    expect(requests.map((request) => request.url)).toEqual(['https://creative.tokenfree.dev/v1beta/models'])
  })

  it('paginates model discovery and omits non-generative endpoints', async () => {
    const requests = mockHttp(host, ({ url }) => url.includes('?') ? {
      models: [{ name: 'models/gemini-3.1-flash-image-preview' }]
    } : {
      models: [
        { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] }
      ],
      nextPageToken: 'part/2'
    })
    const list = host === 'desktop' ? fetchOpenAIModels : fetchModelsNative
    expect((await list(google, OFFICIAL_GEMINI_BASE_URL)).all).toEqual(['gemini-2.5-pro', 'gemini-3.1-flash-image-preview'])
    expect(requests.map((req) => req.url)).toEqual([
      OFFICIAL_GEMINI_BASE_URL + '/models', OFFICIAL_GEMINI_BASE_URL + '/models?pageToken=part%2F2'
    ])
    expect(requests[0].headers['x-goog-api-key']).toBe(google.apiKey)
  })

  it('edits a reference image and saves only the final image, excluding thought previews', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-gemini-'))
    try {
      const ref = path.join(dir, 'source.png')
      fs.writeFileSync(ref, 'ABC')
      const settings = createDefaultSettings(dir)
      settings.providers = [google]
      const requests = mockHttp(host, () => ({
        candidates: [{ finishReason: 'STOP', content: { parts: [
          { thought: true, inlineData: { data: 'QUJD', mimeType: 'image/png' } },
          { text: 'Sprite' }, { inlineData: { data: 'REVG', mimeType: 'image/png' } }
        ] } }]
      }))
      const run = host === 'desktop' ? runImageGenerationWithRetry : runImageGenerationNativeWithRetry
      const saved = await run({
        requestId: 'image', itemId: 'item', sessionId: 'session', settings, providerId: google.id,
        params: { ...image, attachments: [{ id: 'ref', name: 'source.png', path: ref, sourcePath: ref, mimeType: 'image/png', kind: 'image' }] },
        generatedDir: dir, emit: vi.fn(), signal: new AbortController().signal
      })
      expect(requests).toHaveLength(1)
      expect(requests[0].url).toBe(OFFICIAL_GEMINI_BASE_URL + '/' + image.model + ':generateContent')
      expect(JSON.parse(requests[0].body!).contents[0].parts).toEqual([
        { text: 'Make a sprite\n\nAvoid: text' }, { inlineData: { mimeType: 'image/png', data: 'QUJD' } }
      ])
      expect(saved).toHaveLength(1)
      expect(saved[0].revisedPrompt).toBe('Sprite')
      expect(fs.readFileSync(saved[0].path, 'utf8')).toBe('DEF')
      expect(fs.readdirSync(dir)).toHaveLength(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
