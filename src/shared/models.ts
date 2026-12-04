import type { ModelProfile, ReasoningEffortLevel } from './types'

/**
 * OpenAI model filtering, context window table, vendor recognition, and reasoning model helpers.
 * Per specification:
 * - Image model list ONLY shows models whose name contains "image" (case-insensitive).
 * - Text model list EXCLUDES models whose name contains "image".
 */

export function isImageModelId(modelId: string): boolean {
  return modelId.toLowerCase().includes('image')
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
      if (lower.includes('image')) return false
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
  | 'unknown'

/**
 * Automatic model vendor recognition via case-insensitive substring matching.
 * Supports: DeepSeek, GLM, Kimi, MiniMax, Qwen, ChatGPT (GPT), Anthropic (claude),
 * Gemini (Gemini), Step / 阶跃星辰 (step).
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
  return 'unknown'
}

export const DEFAULT_REASONING_LEVELS: ReasoningEffortLevel[] = [
  { id: 'low', label: 'Low', apiValue: 'low' },
  { id: 'medium', label: 'Medium', apiValue: 'medium' },
  { id: 'high', label: 'High', apiValue: 'high' }
]

/**
 * Default context window lookup table (in tokens) when user has not overridden via Model Management.
 */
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
  if (m.includes('gpt-4.1')) return 32_768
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

export function normalizeBaseUrl(useCustom: boolean, customBaseUrl: string): string {
  if (!useCustom || !customBaseUrl.trim()) {
    return OFFICIAL_OPENAI_BASE_URL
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
