import type { ImageGenerationParams, ModelCapabilities, ModelPricing, ModelProfile } from './types'
import { isImageModelId, isReasoningModel } from './models'
import { isNanoBanana3 } from './image-response'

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

  if (next.background === 'transparent' && !lower.includes('gpt-image') && !isNanoBanana3(modelId)) {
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

  if (next.n > 4 && !/gemini|nano-banana/.test(lower)) {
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
