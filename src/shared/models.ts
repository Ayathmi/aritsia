import type { ImageApiType, ModelProfile, ReasoningEffortLevel, TextApiType } from './types'

/**
 * Multi-provider image model recognition & filtering:
 * Supports OpenAI (image), Volcengine Ark (seedream/seedance), Alibaba Bailian (wan/wanx/happyhorse),
 * and SCNet (qwen-image/flux/sdxl/kolors).
 */
const IMAGE_MODEL_KEYWORDS = [
  'image',
  'nano-banana',
  'imagen',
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
    /(?:^|[/-])o[134](?:$|[.-])/.test(lower) ||
    (/gemini-(?:2\.5|3|4|helium)/.test(lower) && !isImageModelId(lower)) ||
    lower.includes('gpt-5') ||
    lower.includes('reasoning') ||
    lower.includes('codex') ||
    lower.includes('deepseek-r1') ||
    lower.includes('deepseek-reasoner') ||
    lower.includes('qwq') ||
    lower.includes('qvq') ||
    lower.includes('glm-z1') ||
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
  if (lower.includes('kimi') || lower.includes('moonshot')) return 'kimi'
  if (lower.includes('minimax') || lower.includes('abab')) return 'minimax'
  if (lower.includes('qwen') || lower.includes('qwq') || lower.includes('qvq')) return 'qwen'
  if (lower.includes('gpt') || /(?:^|\/)o[134](?:$|[-.])/.test(lower)) return 'chatgpt'
  if (lower.includes('claude')) return 'anthropic'
  if (lower.includes('gemini') || lower.includes('nano-banana') || lower.includes('imagen')) {
    return 'gemini'
  }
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

/**
 * Curated context window database for 2024+ text models across all supported icon vendors:
 * OpenAI (chatgpt), Anthropic (claude), Google (gemini), DeepSeek, Zhipu (glm),
 * Moonshot (kimi), MiniMax, Alibaba (qwen/bailian), StepFun (step), and ByteDance (doubao).
 *
 * Best-effort lookup: returns `undefined` when a model is unrecognized so callers leave it blank.
 */
export function lookupKnownTextModelContextLength(modelId: string): number | undefined {
  const raw = (modelId || '').trim().toLowerCase()
  if (!raw || isImageModelId(raw)) return undefined

  // Strip optional namespace/org prefixes (e.g. "openai/gpt-5", "Pro/deepseek-ai/DeepSeek-R1")
  const base = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw
  // Strip trailing routing tags (e.g. ":free", ":thinking")
  const m = base.replace(/:[^:]+$/, '')

  // --- 1. OpenAI (chatgpt) ---
  if (m.includes('gpt-5.4')) return 1_050_000
  if (m.includes('gpt-5')) return 400_000
  if (m.includes('gpt-4.1')) return 1_047_576
  if (m.includes('gpt-4.5')) return 128_000
  if (m.includes('gpt-4o') || m.includes('chatgpt-4o') || m.includes('gpt-4-turbo')) return 128_000
  if (m.includes('gpt-4-0125') || m.includes('gpt-4-1106')) return 128_000
  if (m.includes('gpt-4-32k')) return 32_768
  if (/^gpt-4(?:$|[-_])/.test(m)) return 8_192
  if (m.includes('gpt-3.5')) return 16_385
  if (/^o1-(preview|mini)/.test(m)) return 128_000
  if (/^(o1|o3|o4-mini)(?:$|[-_.])/.test(m)) return 200_000

  // --- 2. Anthropic (claude) ---
  if (m.includes('claude')) {
    if (
      /claude-(?:[5-9]|(?:opus|sonnet|haiku)-(?:4[.-]6|[5-9])|4[.-]6)/.test(m)
    ) {
      return 1_000_000
    }
    if (/claude-(?:3[.-]?[57]|3-|4|(?:opus|sonnet|haiku)-4)/.test(m)) {
      return 200_000
    }
    return undefined
  }

  // --- 3. Google (gemini) ---
  if (m.includes('gemini')) {
    if (m.includes('gemini-1.5-pro')) return 2_097_152
    if (/gemini-(?:1\.5-flash|2\.0|2\.5|3|4)/.test(m)) return 1_048_576
    return undefined
  }

  // --- 4. DeepSeek ---
  if (m.includes('deepseek')) {
    if (m.includes('deepseek-v4') || m.includes('deepseek-flash')) return 1_000_000
    if (
      m.includes('deepseek-v3') ||
      m.includes('deepseek-v2') ||
      m.includes('deepseek-r1') ||
      m.includes('deepseek-chat') ||
      m.includes('deepseek-reasoner') ||
      m.includes('deepseek-coder-v2')
    ) {
      return 128_000
    }
    return undefined
  }

  // --- 5. Zhipu GLM (glm) ---
  if (m.includes('glm')) {
    if (m.includes('glm-4-long') || m.includes('glm-5.2')) return 1_000_000
    if (m.includes('glm-5') || m.includes('glm-4.7') || m.includes('glm-4.6')) return 200_000
    if (m.includes('glm-4.5v')) return 65_536
    if (m.includes('glm-4v')) return 8_192
    if (m.includes('glm-4.5') || m.includes('glm-4') || m.includes('glm-z1')) return 128_000
    return undefined
  }

  // --- 6. Moonshot Kimi (kimi) ---
  if (m.includes('kimi') || m.includes('moonshot')) {
    if (/kimi-k[3-9]/.test(m)) return 1_000_000
    if (
      m.includes('kimi-k2.5') ||
      m.includes('kimi-k2.6') ||
      m.includes('kimi-k2-thinking') ||
      m.includes('kimi-k2-0905')
    ) {
      return 256_000
    }
    if (m.includes('moonshot-v1-8k')) return 8_192
    if (m.includes('moonshot-v1-32k')) return 32_768
    if (
      m.includes('moonshot-v1-128k') ||
      m.includes('kimi-k2') ||
      m.includes('kimi-k1.5') ||
      m.includes('kimi-latest')
    ) {
      return 128_000
    }
    return undefined
  }

  // --- 7. MiniMax ---
  if (m.includes('minimax') || m.includes('abab')) {
    if (
      m.includes('minimax-text-01') ||
      m.includes('minimax-vl-01') ||
      m.includes('minimax-01') ||
      m.includes('minimax-m1') ||
      /minimax-m[3-9]/.test(m)
    ) {
      return 1_000_000
    }
    if (m.includes('minimax-m2.7') || m.includes('minimax-m2.5') || m.includes('minimax-m2.1')) {
      return 204_800
    }
    if (m.includes('minimax-m2')) return 192_000
    if (m.includes('abab6.5')) return 245_760
    return undefined
  }

  // --- 8. Alibaba Qwen & Bailian ---
  if (m.includes('qwen') || m.includes('qwq') || m.includes('qvq')) {
    if (m.includes('qwen-long')) return 10_000_000
    if (
      /qwen(?:3\.[5-9]|4)/.test(m) ||
      m.includes('qwen2.5-turbo') ||
      m.includes('qwen-turbo-latest') ||
      m.includes('qwen-plus-latest')
    ) {
      return 1_000_000
    }
    if (m.includes('qwen3-coder') || m.includes('qwen3-max')) return 262_144
    if (m.includes('qwen2.5-max') || /^qwen-max(?:$|[-_])/.test(m)) return 32_768
    if (
      m.includes('qwen3') ||
      m.includes('qwen2.5') ||
      m.includes('qwen2') ||
      m.includes('qwen-plus') ||
      m.includes('qwen-turbo') ||
      m.includes('qwen-vl') ||
      m.includes('qwq') ||
      m.includes('qvq')
    ) {
      return 131_072
    }
    return undefined
  }

  // --- 9. StepFun (step) ---
  if (m.includes('step')) {
    if (m.includes('step-3.7') || m.includes('step-3.5') || m.includes('step-1-256k')) {
      return 256_000
    }
    if (m.includes('step-1-128k') || m.includes('step-1-flash')) return 128_000
    if (m.includes('step-3') || m.includes('step3') || m.includes('step-r1')) return 65_536
    if (
      m.includes('step-1-32k') ||
      m.includes('step-1v-32k') ||
      m.includes('step-1.5v') ||
      m.includes('step-2-mini') ||
      m.includes('step-1o')
    ) {
      return 32_768
    }
    if (m.includes('step-2-16k') || /^step-2(?:$|[-_])/.test(m)) return 16_384
    if (m.includes('step-1-8k') || m.includes('step-1v-8k')) return 8_192
    return undefined
  }

  // --- 10. ByteDance Doubao (doubao) ---
  if (m.includes('doubao')) {
    if (m.includes('256k')) return 256_000
    if (m.includes('128k')) return 128_000
    if (m.includes('64k')) return 65_536
    if (m.includes('32k')) return 32_768
    if (m.includes('4k')) return 4_096
    if (/doubao-seed-(?:1[.-][68]|[2-9])/.test(m)) return 256_000
    if (m.includes('doubao-1-5') || m.includes('doubao-1.5')) return 128_000
    return undefined
  }

  return undefined
}

export function getModelContextLimit(
  modelId: string,
  modelProfiles?: Record<string, ModelProfile>
): number {
  const custom = modelProfiles?.[modelId]?.contextLength
  if (typeof custom === 'number' && custom > 0) return custom

  const known = lookupKnownTextModelContextLength(modelId)
  if (typeof known === 'number' && known > 0) return known

  return 128_000
}

export function getDefaultMaxOutputTokens(modelId: string): number {
  const m = (modelId || '').toLowerCase()
  if (m.includes('gpt-5') || m.includes('o3') || m.includes('o4')) return 128_000
  if (m.includes('claude') && /4[.-]6|[5-9]/.test(m)) return 128_000
  if (m.includes('gpt-4.1') || m.includes('gemini-2.5') || m.includes('gemini-3')) return 65_536
  if (m.includes('deepseek-r1') || m.includes('deepseek-reasoner')) return 65_536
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
    contextLength: lookupKnownTextModelContextLength(modelId),
    maxOutputTokens: getDefaultMaxOutputTokens(modelId),
    supportsReasoning: isReasoningModel(modelId),
    reasoningLevels: DEFAULT_REASONING_LEVELS.map((l) => ({ ...l }))
  }
}

/**
 * Best-effort auto-population of ModelProfiles when models are detected/added.
 * - Never overwrites an already-configured model profile.
 * - Only writes `contextLength` when the model is recognized in our 2024+ vendor database.
 * - Leaves unrecognized models untouched (blank).
 */
export function autoPopulateModelProfiles(
  modelIds: string[],
  existingProfiles: Record<string, ModelProfile> = {}
): Record<string, ModelProfile> {
  let mutated = false
  const next: Record<string, ModelProfile> = { ...existingProfiles }

  for (const rawId of modelIds) {
    const id = (rawId || '').trim()
    if (!id || isImageModelId(id)) continue
    const existing = next[id]
    if (existing && typeof existing.contextLength === 'number' && existing.contextLength > 0) {
      continue
    }
    const detectedCtx = lookupKnownTextModelContextLength(id)
    if (detectedCtx !== undefined) {
      next[id] = existing
        ? { ...existing, contextLength: detectedCtx }
        : {
            modelId: id,
            contextLength: detectedCtx,
            maxOutputTokens: getDefaultMaxOutputTokens(id),
            supportsReasoning: isReasoningModel(id),
            reasoningLevels: DEFAULT_REASONING_LEVELS.map((l) => ({ ...l }))
          }
      mutated = true
    }
  }

  return mutated ? next : existingProfiles
}

export const OFFICIAL_OPENAI_BASE_URL = 'https://api.openai.com/v1'
export const OFFICIAL_VOLCENGINE_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
export const OFFICIAL_BAILIAN_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1'
export const OFFICIAL_SCNET_BASE_URL = 'https://api.scnet.cn/api/llm/v1'
export const OFFICIAL_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'
export const OFFICIAL_OLLAMA_BASE_URL = 'http://127.0.0.1:11434/v1'
export const OFFICIAL_COMFYUI_BASE_URL = 'http://127.0.0.1:8188'
export const OFFICIAL_SD_WEBUI_BASE_URL = 'http://127.0.0.1:7860'

export function getDefaultTextBaseUrl(apiType: TextApiType): string {
  return apiType === 'gemini' ? OFFICIAL_GEMINI_BASE_URL : OFFICIAL_OPENAI_BASE_URL
}

export function getDefaultImageBaseUrl(apiType: ImageApiType): string {
  switch (apiType) {
    case 'volcengine':
      return OFFICIAL_VOLCENGINE_BASE_URL
    case 'bailian':
      return OFFICIAL_BAILIAN_BASE_URL
    case 'scnet':
      return OFFICIAL_SCNET_BASE_URL
    case 'gemini':
      return OFFICIAL_GEMINI_BASE_URL
    case 'comfyui':
      return OFFICIAL_COMFYUI_BASE_URL
    case 'sd_webui':
      return OFFICIAL_SD_WEBUI_BASE_URL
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
  const url = customBaseUrl.trim().replace(/\/+$/, '')
  if (fallbackUrl === OFFICIAL_GEMINI_BASE_URL) {
    // Native Gemini routes are versioned. A relay may publish just its origin as the base URL.
    if (/^https?:\/\/[^/?#]+$/i.test(url)) return url + '/v1beta'
    // Only Google's own OpenAI compatibility URL aliases its native endpoint.
    if (url === OFFICIAL_GEMINI_BASE_URL + '/openai') return OFFICIAL_GEMINI_BASE_URL
  }
  return url
}

export const SUPPORTED_IMAGE_EXTENSIONS = [
  '.psd',
  '.psb',
  '.png',
  '.jpg',
  '.jpeg',
  '.bmp',
  '.webp',
  '.gif'
] as const

export const SUPPORTED_OFFICE_EXTENSIONS = [
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.pdf'
] as const

export function isOfficeDocFile(filePath: string): boolean {
  const lower = (filePath || '').toLowerCase()
  return SUPPORTED_OFFICE_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

export function guessOfficeMimeType(filePath: string): string {
  const lower = (filePath || '').toLowerCase()
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  if (lower.endsWith('.doc')) return 'application/msword'
  if (lower.endsWith('.xlsx')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel'
  if (lower.endsWith('.pptx')) {
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  }
  if (lower.endsWith('.ppt')) return 'application/vnd.ms-powerpoint'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  return 'application/octet-stream'
}

export function isSupportedArtFile(filePath: string): boolean {
  const lower = (filePath || '').toLowerCase()
  return (
    SUPPORTED_IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext)) ||
    SUPPORTED_OFFICE_EXTENSIONS.some((ext) => lower.endsWith(ext))
  )
}
