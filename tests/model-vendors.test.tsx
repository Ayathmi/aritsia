import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../src/core/pure-engine'
import { ImageDelivery } from '../src/core/image-delivery'
import { detectModelVendor, detectRelayVendor, providerRelay, requestRelay, VENDOR_BRANDS } from '../src/shared/model-vendors'
import { filterImageModels, filterTextModels } from '../src/shared/models'
import { VendorIcon, VendorMark } from '../src/renderer/components/ui/VendorIcon'
import { PROVIDER_PRESETS } from '../src/renderer/components/Settings/provider-data'
import type { GeneratedImageItem, ProviderConfig } from '../src/shared/types'

const gateway: ProviderConfig = {
  id: 'shared', name: 'Company Gateway', apiKey: 'not-for-display', useCustomBaseUrl: true,
  customBaseUrl: 'https://api.openrouter.ai/api/v1', textApiType: 'chat_completions',
  imageApiType: 'images', models: []
}

describe('Model families and inference gateways', () => {
  it('recognizes model IDs and vendor namespaces without mistaking arbitrary substrings for a family', () => {
    const ids = {
      'openai/o3-mini:free': 'chatgpt', 'models/gemini-2.5-pro': 'gemini',
      'Pro/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B': 'deepseek',
      'us.anthropic.claude-sonnet-4-20250514-v1:0': 'anthropic',
      'meta-llama/llama-3.3-70b-instruct': 'meta', 'x-ai/grok-4': 'grok',
      'z-ai/glm-4.7': 'glm', 'Qwen3:14b': 'qwen', 'google/gemma-3-27b-it': 'gemma',
      'mistralai/devstral-small': 'mistral', 'cohere/command-r-plus': 'cohere',
      'nvidia/nemotron-nano': 'nvidia', 'xiaomi/mimo-v2-flash': 'mimo',
      'black-forest-labs/FLUX.1-dev': 'flux', 'stabilityai/stable-diffusion-xl-base-1.0': 'stability',
      'recraft/recraft-v3': 'recraft', 'swan-song': 'unknown', 'footsteps': 'unknown'
    }
    for (const [id, vendor] of Object.entries(ids)) expect(detectModelVendor(id), id).toBe(vendor)
    const images = ['openai/dall-e-3', 'ideogram/ideogram-v3', 'recraft/recraft-v3', 'cogview-4']
    expect(filterImageModels(images)).toHaveLength(images.length)
    expect(filterTextModels(images)).toEqual([])
  })

  it('requires the gateway hostname or a real subdomain, independent of case, port and path', () => {
    expect(providerRelay(PROVIDER_PRESETS.find((p) => p.name === 'OpenRouter'))).toBe('openrouter')
    expect(providerRelay({ ...gateway, useCustomBaseUrl: false })).toBeUndefined()
    expect(detectRelayVendor('https://API.OPENROUTER.AI.:443/api/v1')).toBe('openrouter')
    expect(detectRelayVendor('https://api.siliconflow.cn/v1')).toBe('siliconflow')
    expect(detectRelayVendor('https://ai-gateway.vercel.sh/v1')).toBe('vercel')
    expect(detectRelayVendor('https://router.huggingface.co/v1')).toBe('huggingface')
    expect(detectRelayVendor('https://bedrock-runtime.us-west-2.amazonaws.com')).toBe('bedrock')
    expect(detectRelayVendor('https://us-central1-aiplatform.googleapis.com')).toBe('vertexai')
    for (const url of [
      'https://notopenrouter.ai/', 'https://openrouter.ai.invalid/', 'https://host.test/openrouter.ai',
      'https://openrouter.ai@host.test/', 'https://api.openai.com/v1', 'file://openrouter.ai/', 'not a URL'
    ]) expect(detectRelayVendor(url), url).toBeUndefined()
  })

  it('renders the relay before the model and resolves every local icon without a bridge or network request', () => {
    const html = renderToStaticMarkup(<VendorIcon modelId="anthropic/claude-3" relay={providerRelay(gateway)} />)
    expect(html.match(/alt="[^"]+"/g)).toEqual(['alt="OpenRouter"', 'alt="Anthropic"'])
    expect(html).not.toContain(gateway.customBaseUrl)
    const direct = renderToStaticMarkup(<VendorIcon modelId="openai/gpt-4o" />)
    expect(direct.match(/alt="[^"]+"/g)).toEqual(['alt="OpenAI"'])
    expect(direct).toContain('dark:invert')
    for (const vendor of Object.keys(VENDOR_BRANDS) as Array<keyof typeof VENDOR_BRANDS>) {
      const mark = renderToStaticMarkup(<VendorMark vendor={vendor} />)
      expect(mark, vendor).toMatch(/<img src="(?!https?:)[^"]+"/)
    }
  })

  it('keeps the correct relay per image through retries and backup providers without saving credentials', () => {
    const settings = createDefaultSettings('')
    settings.providers = [gateway, { ...gateway, id: 'direct', useCustomBaseUrl: false }]
    settings.defaultImageProviderId = gateway.id
    settings.defaultTextProviderId = 'direct'
    expect(requestRelay(settings, 'text')).toBeUndefined()
    expect(requestRelay(settings, 'text', gateway.id)).toBe('openrouter')
    const delivery = new ImageDelivery({
      requestId: 'request', sessionId: 'session', itemId: 'item', settings,
      signal: new AbortController().signal, emit: () => {},
      params: { model: 'openai/gpt-image-1', prompt: 'example', size: 'auto', quality: 'auto', background: 'auto', n: 1, attachments: [] }
    })
    const files: GeneratedImageItem[] = ['one', 'two', 'three'].map((id) => ({ id, path: id + '.png' }))
    delivery.save(files[0], 'preview', 'preview')
    delivery.retry()
    delivery.save(files[1], 'preview', 'preview')
    delivery.retry('gpt-image-1', 'direct')
    delivery.save(files[2], 'done')
    expect(files.map((image) => image.receipt?.relayVendor)).toEqual(['openrouter', 'openrouter', undefined])
    expect(files[2].receipt?.model).toBe('gpt-image-1')
    expect(JSON.stringify(files)).not.toContain(gateway.apiKey)
    expect(JSON.stringify(files)).not.toContain(gateway.customBaseUrl)
  })
})
