import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchModelsNative, runImageGenerationNativeWithRetry } from '../src/core/android-openai'
import { runContextCompaction } from '../src/core/compaction'
import { geminiImageBody, prepareGeminiTurn } from '../src/core/gemini'
import { describeGeneratedImage } from '../src/core/generated-image-tools'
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

function mockHttp(host: Host, respond: (request: Request) => unknown, download?: (request: Request) => Buffer) {
  const requests: Request[] = []
  const handle = (request: Request) => {
    requests.push(request)
    return JSON.stringify(respond(request))
  }
  if (host === 'desktop') {
    vi.stubGlobal('fetch', async (url: string, init: Request) => {
      const req = { ...init, url }
      if (download && !req.body) return new Response(new Uint8Array(download(req)))
      return new Response(handle(req))
    })
  } else {
    const bridge = {
      __aritsiaNativeResolve: undefined as Window['__aritsiaNativeResolve'],
      AritsiaNative: {
        invoke(id: string, method: string, encoded: string) {
          const params = JSON.parse(encoded)
          let result: unknown
          switch (method) {
            case 'http.request': result = { ok: true, status: 200, text: handle(params) }; break
            case 'http.downloadFile':
              fs.writeFileSync(params.destPath, download!(params))
              result = { path: params.destPath }
              break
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
  const model = 'models/gemini-nano-banana-3'
  // Real RGBA PNGs, identical except for the alpha byte (255, 123, 0).
  const pngs = [
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgSDnxHwADwAIsn7GFYgAAAABJRU5ErkJggg==',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgSDlRDQADPAGo6yJr0gAAAABJRU5ErkJggg==',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgSDnBAAACwQEtIAb+eQAAAABJRU5ErkJggg=='
  ]
  const plate = { inlineData: { data: pngs[0], mimeType: 'image/png' } }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><g id="label"><text>A</text></g></svg>'
  const candidate = (...parts: unknown[]) => ({ finishReason: 'STOP', content: { parts } })

  function layerRequest(overrides: Partial<ImageGenerationParams> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-layers-'))
    const settings = createDefaultSettings(dir)
    settings.providers = [google]
    const emit = vi.fn()
    const run = host === 'desktop' ? runImageGenerationWithRetry : runImageGenerationNativeWithRetry
    const controller = new AbortController()
    const generate = () => run({
      requestId: 'image', itemId: 'item', sessionId: 'session', settings, providerId: google.id,
      params: { ...image, model, size: '2048x2048', ...overrides },
      generatedDir: dir, emit, signal: controller.signal
    })
    return { generate, emit, controller, dir, clean: () => fs.rmSync(dir, { recursive: true, force: true }) }
  }

  it('keeps the entire ordered PNG stack per requested result, including identical layers and remote parts', async () => {
    const { generate, emit, clean } = layerRequest({ geminiLayerMode: 'raster', n: 2, background: 'transparent' })
    const download = vi.fn((req: Request) => {
      expect(req.url).toBe('https://cdn.example/layer?signature=signed')
      expect(req.headers).toBeUndefined()
      return Buffer.from(pngs[2], 'base64')
    })
    try {
      const requests = mockHttp(host, () => ({
        candidates: [candidate(
          { thought: true, ...plate }, { text: 'Back to front' }, plate,
          { inline_data: { mime_type: 'image/png', data: pngs[1] } },
          { file_data: { file_uri: 'https://cdn.example/layer?signature=signed', mime_type: 'image/png' } },
          { inlineData: { mimeType: 'image/png', data: pngs[2] } }
        )]
      }), download)
      const result = await generate()
      expect(requests).toHaveLength(2)
      const body = JSON.parse(requests[0].body!)
      expect(body.generationConfig).not.toHaveProperty('seed')
      expect(body.generationConfig.imageConfig).toEqual({
        aspectRatio: '1:1', imageSize: '2K', background: 'AUTO', imageOutputOptions: { mimeType: 'image/png' }
      })
      expect(body.contents[0].parts[0].text).toContain('back-to-front')
      expect(download).toHaveBeenCalledTimes(2)
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'partial_image', partialIndex: 1 }))
      expect(result).toHaveLength(8)
      expect(new Set(result.map((item) => item.id)).size).toBe(8)
      expect(new Set(result.map((item) => item.geminiLayer!.groupId)).size).toBe(2)
      for (const [i, item] of result.entries()) {
        expect(item.geminiLayer).toEqual({ groupId: result[i < 4 ? 0 : 4].geminiLayer!.groupId, index: i % 4, count: 4 })
        expect(item.revisedPrompt).toBe('Back to front')
        expect(fs.readFileSync(item.path).toString('base64')).toBe(pngs[Math.min(2, i % 4)])
        expect(describeGeneratedImage(item).layer).toEqual(item.geminiLayer)
      }
    } finally { clean() }
  })

  it('keeps multipart responses without an explicit mode and separates independent candidates', async () => {
    const { generate, clean } = layerRequest({ model: image.model })
    try {
      const requests = mockHttp(host, () => ({ candidates: [
        candidate(plate, { inlineData: { data: pngs[1] } }, { inlineData: { data: pngs[2] } }), candidate(plate)
      ] }))
      const result = await generate()
      expect(requests).toHaveLength(1)
      expect(result.map((item) => fs.readFileSync(item.path).toString('base64'))).toEqual(pngs)
      expect(result.every((item) => !item.geminiLayer)).toBe(true)
    } finally { clean() }
  })

  it.each(['inline', 'file'])('saves %s SVG beside its composite, keeping only the PNG in the image pipeline', async (source) => {
    const { generate, dir, clean } = layerRequest({ geminiLayerMode: 'svg', size: '4096x4096' })
    const url = 'https://cdn.example/result'
    const part = source === 'inline'
      ? { inlineData: { mimeType: 'image/svg+xml', data: Buffer.from(svg).toString('base64') } }
      : { fileData: { mimeType: 'image/svg+xml', fileUri: url } }
    try {
      const requests = mockHttp(host, () => ({ candidates: [candidate({ thought: true, ...plate }, part, plate)] }), (req) => {
        expect(req.url).toBe(url)
        expect(req.headers).toBeUndefined()
        return Buffer.from(svg)
      })
      const result = await generate()
      expect(requests).toHaveLength(1)
      expect(JSON.parse(requests[0].body!).generationConfig.imageConfig).toEqual({
        aspectRatio: '1:1', imageSize: '2K', task: 'SVG_LAYERING'
      })
      expect(result).toHaveLength(1)
      const [preview] = result
      expect(path.extname(preview.path)).toBe('.png')
      expect(path.extname(preview.layeredSvgPath!)).toBe('.svg')
      expect(fs.readFileSync(preview.path).toString('base64')).toBe(pngs[0])
      expect(fs.readFileSync(preview.layeredSvgPath!, 'utf8')).toBe(svg)
      expect(fs.readdirSync(dir)).toHaveLength(2)
      expect(describeGeneratedImage(preview).layered_svg).toBe(true)
      expect(JSON.stringify(describeGeneratedImage(preview))).not.toContain(preview.layeredSvgPath)
    } finally { clean() }
  })

  it('reports a preview-only response without claiming there is an SVG to export', async () => {
    const { generate, clean } = layerRequest({ geminiLayerMode: 'svg' })
    try {
      mockHttp(host, () => ({ candidates: [candidate(plate)] }))
      const [preview] = await generate()
      expect(preview.layeredSvgMissing).toBe(true)
      expect(preview.layeredSvgPath).toBeUndefined()
    } finally { clean() }
  })

  it('keeps two candidate stacks separate and resolves readable Cloud Storage output in order', async () => {
    const { generate, clean } = layerRequest({ geminiLayerMode: 'raster', n: 2 })
    try {
      const requests = mockHttp(host, () => ({ candidates: [
        candidate(plate, { fileData: { fileUri: 'gs://bucket/folder/layer 1.png', mimeType: 'image/png' } }),
        candidate(plate, plate, plate)
      ] }), (req) => {
        expect(req.url).toBe('https://storage.googleapis.com/bucket/folder/layer%201.png')
        expect(req.headers).toBeUndefined()
        return Buffer.from(pngs[1], 'base64')
      })
      const result = await generate()
      expect(requests).toHaveLength(1)
      expect(result.map((item) => item.geminiLayer?.count)).toEqual([2, 2, 3, 3, 3])
      expect(result[1].geminiLayer!.groupId).not.toBe(result[2].geminiLayer!.groupId)
      expect(fs.readFileSync(result[1].path).toString('base64')).toBe(pngs[1])
    } finally { clean() }
  })

  it('rejects an SVG without its required raster preview instead of handing SVG to bitmap tools', async () => {
    const { generate, dir, clean } = layerRequest({ geminiLayerMode: 'svg' })
    try {
      const requests = mockHttp(host, () => ({ candidates: [candidate(
        { inline_data: { mime_type: 'image/svg+xml', data: Buffer.from(svg).toString('base64') } },
        { thought: true, ...plate }
      )] }))
      await expect(generate()).rejects.toThrow('without its PNG preview')
      expect(requests).toHaveLength(1)
      expect(fs.readdirSync(dir)).toEqual([])
    } finally { clean() }
  })

  it('retries only the interrupted request when a later layer set hits a transport failure', async () => {
    const { generate, clean } = layerRequest({ geminiLayerMode: 'raster', n: 2 })
    try {
      let calls = 0
      const requests = mockHttp(host, () => {
        if (++calls === 2) throw new Error('Connection interrupted')
        return { candidates: [candidate(plate, plate)] }
      })
      expect(await generate()).toHaveLength(4)
      expect(requests).toHaveLength(3)
    } finally { clean() }
  })

  it('retains a standalone transparent background on Nano Banana 3', async () => {
    const { generate, clean } = layerRequest({ background: 'transparent' })
    try {
      const requests = mockHttp(host, () => ({ candidates: [candidate(plate)] }))
      await generate()
      expect(JSON.parse(requests[0].body!).generationConfig.imageConfig).toMatchObject({
        background: 'TRANSPARENT', imageOutputOptions: { mimeType: 'image/png' }
      })
    } finally { clean() }
  })

  it('stops between groups after cancellation', async () => {
    const { generate, emit, controller, clean } = layerRequest({ n: 2, geminiLayerMode: 'raster' })
    try {
      const requests = mockHttp(host, () => ({ candidates: [candidate(plate, plate)] }))
      emit.mockImplementation((ev) => { if (ev.type === 'partial_image') controller.abort() })
      await expect(generate()).rejects.toMatchObject({ name: 'AbortError' })
      expect(requests).toHaveLength(1)
    } finally { clean() }
  })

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
