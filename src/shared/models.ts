import type { ImageApiType, ModelProfile, ReasoningEffortLevel } from './types'

/**
 * Multi-provider image model recognition & filtering:
 * Supports OpenAI (image), Volcengine Ark (seedream/seedance), Alibaba Bailian (wan/wanx/happyhorse),
 * and SCNet (qwen-image/flux/sdxl/kolors).
 */
const IMAGE_MODEL_KEYWORDS = [
  'image',
  'seedream',
  'seedance',
  'wanx',
  'wan2.',
  'wan-2',
  'happyhorse',
  'flux',
  'kolors',
  'sdxl',
  'stable-diffusion'
]

export function isImageModelId(modelId: string): boolean {
  const lower = (modelId || '').toLowerCase()
  return IMAGE_MODEL_KEYWORDS.some((kw) => lower.includes(kw))
}

const EXCLUDED_NON_CHAT_PATTERNS = [
  'embedding',
  'whisper',
  'tts',
  'moderation',
  'davinci',
  'babbage',
  'transcribe',
  'realtime',
  'audio-preview',
  'dall-e',
  'sora',
  'omni-moderation',
  'codex-mini'
]

export function filterImageModels(allModelIds: string[]): string[] {
  const unique = Array.from(new Set(allModelIds.map((m) => m.trim()).filter(Boolean)))
  return unique
    .filter((id) => isImageModelId(id))
    .sort((a, b) => a.localeCompare(b))
}

export function filterTextModels(allModelIds: string[]): string[] {
  const unique = Array.from(new Set(allModelIds.map((m) => m.trim()).filter(Boolean)))
  return unique
    .filter((id) => {
      const lower = id.toLowerCase()
      if (isImageModelId(lower)) return false
      if (EXCLUDED_NON_CHAT_PATTERNS.some((p) => lower.includes(p))) return false
      return true
    })
    .sort((a, b) => a.localeCompare(b))
}

export function isReasoningModel(modelId: string): boolean {
  const lower = (modelId || '').toLowerCase()
  return (
    /^o[134]/.test(lower) ||
    lower.includes('gpt-5') ||
    lower.includes('reasoning') ||
    lower.includes('codex') ||
    lower.includes('deepseek-r1') ||
    lower.includes('thinking')
  )
}

export type ModelVendor =
  | 'deepseek'
  | 'glm'
  | 'kimi'
  | 'minimax'
  | 'qwen'
  | 'chatgpt'
  | 'anthropic'
  | 'gemini'
  | 'step'
  | 'doubao'
  | 'bailian'
  | 'unknown'

/**
 * Automatic model vendor recognition via case-insensitive substring matching.
 */
export function detectModelVendor(modelId: string): ModelVendor {
  const lower = (modelId || '').toLowerCase()
  if (lower.includes('deepseek')) return 'deepseek'
  if (lower.includes('glm')) return 'glm'
  if (lower.includes('kimi')) return 'kimi'
  if (lower.includes('minimax')) return 'minimax'
  if (lower.includes('qwen')) return 'qwen'
  if (lower.includes('gpt')) return 'chatgpt'
  if (lower.includes('claude')) return 'anthropic'
  if (lower.includes('gemini')) return 'gemini'
  if (lower.includes('step')) return 'step'
  if (lower.includes('doubao') || lower.includes('seedream') || lower.includes('seedance')) {
    return 'doubao'
  }
  if (lower.includes('wan') || lower.includes('happyhorse') || lower.includes('bailian')) {
    return 'bailian'
  }
  return 'unknown'
}

/** Public LobeHub static dark PNG icon slug mapping per vendor */
export const VENDOR_LOGO_SLUGS: Record<Exclude<ModelVendor, 'unknown'>, string> = {
  chatgpt: 'openai',
  anthropic: 'claude-color',
  gemini: 'gemini-color',
  deepseek: 'deepseek-color',
  glm: 'zhipu-color',
  kimi: 'kimi-color',
  minimax: 'minimax-color',
  qwen: 'qwen-color',
  step: 'stepfun-color',
  doubao: 'doubao-color',
  bailian: 'bailian-color'
}

export const DEFAULT_REASONING_LEVELS: ReasoningEffortLevel[] = [
  { id: 'low', label: 'Low', apiValue: 'low' },
  { id: 'medium', label: 'Medium', apiValue: 'medium' },
  { id: 'high', label: 'High', apiValue: 'high' }
]

/** Updated presets per modify_2.md Item #8 */
export const CONTEXT_LENGTH_PRESETS = [
  { label: '128K', value: 128_000 },
  { label: '256K', value: 256_000 },
  { label: '272K', value: 272_000 },
  { label: '500K', value: 500_000 },
  { label: '1M', value: 1_047_576 }
] as const

export const MAX_OUTPUT_PRESETS = [
  { label: '16K', value: 16_384 },
  { label: '64K', value: 65_536 },
  { label: '128K', value: 128_000 },
  { label: '256K', value: 256_000 },
  { label: '384K', value: 384_000 }
] as const

export function getModelContextLimit(
  modelId: string,
  modelProfiles?: Record<string, ModelProfile>
): number {
  const custom = modelProfiles?.[modelId]?.contextLength
  if (typeof custom === 'number' && custom > 0) return custom

  const m = (modelId || '').toLowerCase()
  if (m.includes('gpt-4.1') || m.includes('gemini')) return 1_047_576
  if (
    m.includes('gpt-5.4') ||
    m.includes('gpt-5.3') ||
    m.includes('gpt-5.2') ||
    m.includes('gpt-5.1') ||
    m.includes('gpt-5')
  ) {
    return 400_000
  }
  if (m.includes('o3') || m.includes('o4-mini') || m.includes('o1') || m.includes('claude')) {
    return 200_000
  }
  if (m.includes('gpt-4o') || m.includes('gpt-4-turbo') || m.includes('chatgpt-4o')) return 128_000
  if (m.includes('gpt-4-32k')) return 32_768
  if (m.includes('gpt-4')) return 8_192
  if (m.includes('gpt-3.5')) return 16_385
  return 128_000
}

export function getDefaultMaxOutputTokens(modelId: string): number {
  const m = (modelId || '').toLowerCase()
  if (m.includes('gpt-5') || m.includes('o3') || m.includes('o4')) return 128_000
  if (m.includes('gpt-4.1')) return 65_536
  return 16_384
}

export function resolveModelProfile(
  modelId: string,
  modelProfiles?: Record<string, ModelProfile>
): ModelProfile {
  const existing = modelProfiles?.[modelId]
  if (existing) {
    return {
      ...existing,
      reasoningLevels:
        existing.reasoningLevels && existing.reasoningLevels.length > 0
          ? existing.reasoningLevels
          : DEFAULT_REASONING_LEVELS.map((l) => ({ ...l }))
    }
  }
  return {
    modelId,
    contextLength: getModelContextLimit(modelId),
    maxOutputTokens: getDefaultMaxOutputTokens(modelId),
    supportsReasoning: isReasoningModel(modelId),
    reasoningLevels: DEFAULT_REASONING_LEVELS.map((l) => ({ ...l }))
  }
}

export const OFFICIAL_OPENAI_BASE_URL = 'https://api.openai.com/v1'
export const OFFICIAL_VOLCENGINE_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
export const OFFICIAL_BAILIAN_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1'
export const OFFICIAL_SCNET_BASE_URL = 'https://api.scnet.cn/api/llm/v1'

export function getDefaultImageBaseUrl(apiType: ImageApiType): string {
  switch (apiType) {
    case 'volcengine':
      return OFFICIAL_VOLCENGINE_BASE_URL
    case 'bailian':
      return OFFICIAL_BAILIAN_BASE_URL
    case 'scnet':
      return OFFICIAL_SCNET_BASE_URL
    case 'images':
    case 'responses':
    default:
      return OFFICIAL_OPENAI_BASE_URL
  }
}

export function normalizeBaseUrl(
  useCustom: boolean,
  customBaseUrl: string,
  fallbackUrl: string = OFFICIAL_OPENAI_BASE_URL
): string {
  if (!useCustom || !customBaseUrl.trim()) {
    return fallbackUrl.replace(/\/+$/, '')
  }
  return customBaseUrl.trim().replace(/\/+$/, '')
}

export const SUPPORTED_IMAGE_EXTENSIONS = [
  '.psd',
  '.png',
  '.jpg',
  '.jpeg',
  '.bmp',
  '.webp',
  '.gif'
] as const

export function isSupportedArtFile(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return SUPPORTED_IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext))
}
