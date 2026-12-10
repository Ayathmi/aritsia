import type {
  AppSettings,
  ImageGenerationParams,
  ModelCapabilities,
  ModelPricing,
  ModelProfile,
  ProviderConfig,
  TaskRoutingConfig
} from './types'
import {
  isImageModelId,
  isReasoningModel,
  OFFICIAL_COMFYUI_BASE_URL,
  OFFICIAL_GEMINI_BASE_URL,
  OFFICIAL_OLLAMA_BASE_URL,
  OFFICIAL_OPENAI_BASE_URL,
  OFFICIAL_SD_WEBUI_BASE_URL,
  OFFICIAL_VOLCENGINE_BASE_URL
} from './models'

/**
 * F09: Infer structured model capabilities from model ID + optional user ModelProfile override.
 */
export function inferModelCapabilities(
  modelId: string,
  profile?: ModelProfile
): Required<ModelCapabilities> {
  const m = (modelId || '').toLowerCase()
  const isImg = isImageModelId(m)
  const inferred: Required<ModelCapabilities> = {
    vision:
      !isImg &&
      (m.includes('gpt-4o') ||
        m.includes('gpt-4.1') ||
        m.includes('gpt-5') ||
        m.includes('o3') ||
        m.includes('o4') ||
        m.includes('claude') ||
        m.includes('gemini') ||
        m.includes('vl') ||
        m.includes('vision') ||
        m.includes('qvq') ||
        m.includes('doubao') ||
        m.includes('kimi-k2.5') ||
        m.includes('glm-4.5v') ||
        m.includes('glm-4v') ||
        m.includes('llava') ||
        m.includes('minicpm-v')),
    imageGen: isImg || m.includes('comfy') || m.includes('sd') || m.includes('flux'),
    inpainting:
      m.includes('gpt-image') ||
      m.includes('dall-e-2') ||
      m.includes('sd_webui') ||
      m.includes('sdxl') ||
      m.includes('flux') ||
      m.includes('comfy') ||
      m.includes('wan') ||
      m.includes('gemini') ||
      m.includes('nano-banana'),
    mask:
      m.includes('gpt-image') ||
      m.includes('dall-e-2') ||
      m.includes('sd_webui') ||
      m.includes('sdxl') ||
      m.includes('comfy'),
    streaming: !isImg || m.includes('gpt-image'),
    tools:
      !isImg &&
      !m.includes('deepseek-r1-distill') &&
      (m.includes('gpt') ||
        m.includes('o3') ||
        m.includes('o4') ||
        m.includes('claude') ||
        m.includes('gemini') ||
        m.includes('deepseek') ||
        m.includes('qwen') ||
        m.includes('glm') ||
        m.includes('kimi') ||
        m.includes('doubao') ||
        m.includes('minimax') ||
        m.includes('llama') ||
        m.includes('mistral')),
    reasoning: isReasoningModel(m),
    maxResolution: m.includes('gpt-image')
      ? '1536x1024'
      : m.includes('seedream') || m.includes('wan')
        ? '2048x2048'
        : '1024x1024'
  }

  if (profile?.capabilities) {
    return {
      ...inferred,
      ...profile.capabilities
    }
  }
  return inferred
}

/**
 * F09: Automatically downgrade/normalize image generation parameters that a target model
 * does not support, returning friendly warning messages instead of failing with opaque 400 errors.
 */
export function downgradeUnsupportedImageParams(
  modelId: string,
  params: ImageGenerationParams,
  profile?: ModelProfile
): { params: ImageGenerationParams; notices: string[] } {
  const caps = inferModelCapabilities(modelId, profile)
  const next: ImageGenerationParams = { ...params }
  const notices: string[] = []
  const lower = (modelId || '').toLowerCase()

  if (next.background === 'transparent' && !lower.includes('gpt-image')) {
    next.background = 'auto'
    notices.push(`Model "${modelId}" may not support transparent background; normalized to auto.`)
  }

  if (!caps.mask && next.attachments?.some((a) => a.selection?.submissionMode === 'inpaint_mask')) {
    next.attachments = next.attachments.map((a) =>
      a.selection?.submissionMode === 'inpaint_mask'
        ? { ...a, selection: { ...a.selection, submissionMode: 'extract' } }
        : a
    )
    notices.push(
      `Model "${modelId}" does not support alpha inpaint masks directly; downgraded to extracted region reference.`
    )
  }

  if (next.n > 4) {
    next.n = 4
    notices.push('Image count clamped to 4 per request.')
  }

  return { params: next, notices }
}

/**
 * F10: Compute estimated request or cumulative cost using ModelProfile.pricing.
 */
export function estimateModelCost(input: {
  inputTokens?: number
  outputTokens?: number
  imageCount?: number
  pricing?: ModelPricing
}): { amount: number; currency: 'USD' | 'CNY' } {
  const p = input.pricing
  if (!p) return { amount: 0, currency: 'USD' }
  const inCost = ((input.inputTokens || 0) / 1_000_000) * (p.inputPerMillion || 0)
  const outCost = ((input.outputTokens || 0) / 1_000_000) * (p.outputPerMillion || 0)
  const imgCost = (input.imageCount || 0) * (p.perImage || 0)
  return {
    amount: Number((inCost + outCost + imgCost).toFixed(6)),
    currency: p.currency || 'USD'
  }
}

/**
 * F09: Resolve the configured provider/model route for a specialized task role.
 */
export function resolveTaskRoute(
  settings: AppSettings,
  role: 'artCritique' | 'promptRewrite' | 'draftImage' | 'finalImage' | 'docSummary'
): { providerId?: string; model?: string } {
  const route = settings.taskRouting?.[role]
  if (route?.model) {
    return { providerId: route.providerId, model: route.model }
  }
  if (role === 'draftImage' || role === 'finalImage') {
    return {
      providerId: settings.defaultImageProviderId,
      model: settings.defaultImageModel
    }
  }
  return {
    providerId: settings.defaultTextProviderId,
    model: settings.defaultTextModel
  }
}

export interface OfflineStarterTemplate {
  id: string
  nameZh: string
  nameEn: string
  descriptionZh: string
  descriptionEn: string
  isLocal: boolean
  provider: Omit<ProviderConfig, 'id'>
}

/**
 * F11 & F12: Offline built-in provider starter templates (cloud & local Ollama/ComfyUI/SD WebUI).
 */
export const OFFLINE_STARTER_TEMPLATES: OfflineStarterTemplate[] = [
  {
    id: 'openai_official',
    nameZh: 'OpenAI 官方（GPT-5 + GPT-Image-1）',
    nameEn: 'OpenAI Official (GPT-5 + GPT-Image-1)',
    descriptionZh: '标准全能画师组合：支持视觉审图、思考推理、透明底与局部蒙版重绘',
    descriptionEn: 'All-in-one visual art combo supporting vision critique, reasoning, alpha PNG & masks',
    isLocal: false,
    provider: {
      name: 'OpenAI Official',
      apiKey: '',
      useCustomBaseUrl: false,
      customBaseUrl: OFFICIAL_OPENAI_BASE_URL,
      textApiType: 'responses',
      imageApiType: 'images',
      enableTextModels: true,
      enableImageModels: true,
      models: [
        { id: 'gpt-5', enabled: true, kind: 'text' },
        { id: 'gpt-4.1', enabled: true, kind: 'text' },
        { id: 'gpt-image-1', enabled: true, kind: 'image' }
      ]
    }
  },
  {
    id: 'gemini_nano_banana',
    nameZh: 'Google Gemini + Nano Banana',
    nameEn: 'Google Gemini + Nano Banana',
    descriptionZh: '超长上下文图文理解 + Google 原生图像编辑与生成',
    descriptionEn: '1M context multimodal understanding + native Google image generation',
    isLocal: false,
    provider: {
      name: 'Google Gemini',
      apiKey: '',
      useCustomBaseUrl: true,
      customBaseUrl: OFFICIAL_GEMINI_BASE_URL,
      textApiType: 'chat_completions',
      imageApiType: 'gemini',
      enableTextModels: true,
      enableImageModels: true,
      models: [
        { id: 'gemini-2.5-pro', enabled: true, kind: 'text' },
        { id: 'gemini-2.5-flash-image-preview', enabled: true, kind: 'image' }
      ]
    }
  },
  {
    id: 'volcengine_seedream',
    nameZh: '火山引擎方舟（豆包 + Seedream）',
    nameEn: 'Volcengine Ark (Doubao + Seedream)',
    descriptionZh: '国内高速直连：适合中文游戏美术提示词优化与高分辨率立绘生成',
    descriptionEn: 'Low-latency Doubao text & Seedream high-resolution art generation',
    isLocal: false,
    provider: {
      name: 'Volcengine Ark',
      apiKey: '',
      useCustomBaseUrl: true,
      customBaseUrl: OFFICIAL_VOLCENGINE_BASE_URL,
      textApiType: 'chat_completions',
      imageApiType: 'volcengine',
      enableTextModels: true,
      enableImageModels: true,
      models: [
        { id: 'doubao-1-5-pro-32k', enabled: true, kind: 'text' },
        { id: 'doubao-seedream-3-0-t2i-250415', enabled: true, kind: 'image' }
      ]
    }
  },
  {
    id: 'local_ollama',
    nameZh: '本地 Ollama（完全离线文本/视觉）',
    nameEn: 'Local Ollama (100% Offline Text/Vision)',
    descriptionZh: '连接本机 http://127.0.0.1:11434/v1，未公开原画零外传',
    descriptionEn: 'Connect to local http://127.0.0.1:11434/v1 — zero cloud upload for NDA art',
    isLocal: true,
    provider: {
      name: 'Local Ollama',
      apiKey: 'ollama',
      useCustomBaseUrl: true,
      customBaseUrl: OFFICIAL_OLLAMA_BASE_URL,
      textApiType: 'chat_completions',
      imageApiType: 'images',
      enableTextModels: true,
      enableImageModels: false,
      models: [
        { id: 'qwen2.5:14b', enabled: true, kind: 'text' },
        { id: 'qwen2.5vl:7b', enabled: true, kind: 'text' }
      ]
    }
  },
  {
    id: 'local_comfyui',
    nameZh: '本地 ComfyUI（完全离线出图）',
    nameEn: 'Local ComfyUI (100% Offline Image Gen)',
    descriptionZh: '连接本机 http://127.0.0.1:8188，支持 Seed / 负向提示词 / 本地模型生图',
    descriptionEn: 'Connect to local ComfyUI at http://127.0.0.1:8188 with seed & negative prompt',
    isLocal: true,
    provider: {
      name: 'Local ComfyUI',
      apiKey: 'local',
      useCustomBaseUrl: true,
      customBaseUrl: OFFICIAL_COMFYUI_BASE_URL,
      textApiType: 'chat_completions',
      imageApiType: 'comfyui',
      enableTextModels: false,
      enableImageModels: true,
      models: [{ id: 'comfyui-default-checkpoint', enabled: true, kind: 'image' }]
    }
  },
  {
    id: 'local_sd_webui',
    nameZh: '本地 SD WebUI / Forge（离线文生图 / 局部重绘）',
    nameEn: 'Local SD WebUI / Forge (Offline txt2img & img2img)',
    descriptionZh: '连接本机 http://127.0.0.1:7860，原生支持蒙版局部重绘、负向提示词与 Seed',
    descriptionEn: 'Connect to local Automatic1111 / Forge at http://127.0.0.1:7860 with inpaint masks',
    isLocal: true,
    provider: {
      name: 'Local SD WebUI / Forge',
      apiKey: 'local',
      useCustomBaseUrl: true,
      customBaseUrl: OFFICIAL_SD_WEBUI_BASE_URL,
      textApiType: 'chat_completions',
      imageApiType: 'sd_webui',
      enableTextModels: false,
      enableImageModels: true,
      models: [{ id: 'sd-webui-active-model', enabled: true, kind: 'image' }]
    }
  }
]
