import { extractGeminiBlockReason, isNanoBanana3, sizeToGeminiImageConfig, stripGeminiModelPrefix } from '@shared/image-response'
import { rememberImageSize } from './token-usage'
import { redactSensitiveText } from '@shared/security'
import type { ImageGenerationParams, ModelProfile } from '@shared/types'

type Data = Record<string, unknown>

export function geminiEndpoint(baseUrl: string, model: string, stream = false): string {
  const id = stripGeminiModelPrefix(model)
  if (!id) throw new Error('Select a Gemini model.')
  const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent'
  return `${baseUrl}/models/${encodeURIComponent(id)}:${method}`
}

export function geminiHeaders(baseUrl: string, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }
  // Custom gateways may additionally authenticate the caller with a Bearer token.
  if (new URL(baseUrl).hostname !== 'generativelanguage.googleapis.com') {
    headers.Authorization = 'Bearer ' + apiKey
  }
  return headers
}

// Gemini 2.5 uses token budgets. Later families expose named thinking levels.
function thinkingConfig(model: string, effort: string) {
  const id = model.toLowerCase()
  const level = effort.toLowerCase()
  const disabled = level === 'off' || level === 'none'
  if (id.includes('gemini-2.5')) {
    const budgets: Record<string, number> = { minimal: 512, low: 1024, medium: 4096, high: 8192, xhigh: 16384 }
    const thinkingBudget = disabled ? (id.includes('-pro') ? 128 : 0) : budgets[level]
    return { thinkingBudget, includeThoughts: !disabled }
  }
  if (/gemini-(?:3|4|helium)/.test(id)) {
    let name = disabled ? 'minimal' : level
    if (name === 'minimal' && !/gemini-(?:3(?:\.\d+)?-flash|helium)/.test(id)) name = 'low'
    if (name === 'minimal' && id.includes('3.8-flash')) name = 'low'
    if (name === 'medium' && id.includes('gemini-3-pro')) name = 'high'
    if (name === 'xhigh' && !/gemini-(?:4-neon|4-hydrogen|helium)/.test(id)) name = 'high'
    return { ...(name && { thinkingLevel: name.toUpperCase() }), includeThoughts: !disabled }
  }
}

export function geminiTextBody(model: string, prompt: string, system?: string, maxOutputTokens = 2048) {
  return {
    ...(system && { systemInstruction: { parts: [{ text: system }] } }),
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens, thinkingConfig: thinkingConfig(model, 'off') }
  }
}

export function readGeminiText(json: Data): string {
  const { parts, error } = geminiChunk(json)
  if (error) throw new Error(error)
  return parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('')
}

export function geminiChunk(json: Data) {
  const candidate = Array.isArray(json.candidates) ? json.candidates[0] : undefined
  const parts: Data[] = candidate?.content?.parts ?? []
  const block = extractGeminiBlockReason(json)
  const error = (json.error as Data | undefined)?.message || block ||
    (candidate?.finishReason === 'MAX_TOKENS' ? 'Gemini reached the output token limit.' : '')
  return { parts, finished: Boolean(candidate?.finishReason), error: redactSensitiveText(String(error)) }
}

function messageParts(content: unknown): Data[] {
  if (typeof content === 'string') return [{ text: content }]
  return (content as Data[]).map((part) => {
    if (part.type === 'text') return { text: part.text }
    if (part.inlineData) return part
    const url = (part.image_url as { url: string }).url
    const comma = url.indexOf(',')
    return rememberImageSize({ inlineData: { mimeType: url.slice(5, url.indexOf(';')), data: url.slice(comma + 1) } }, part)
  })
}

export function prepareGeminiTurn(
  messages: Data[], tools: Data[], profile: ModelProfile, effort: string, userIndex?: number
) {
  const system: Data[] = []
  const contents: Array<{ role: 'user' | 'model'; parts: Data[] }> = []
  let currentUserIndex: number | undefined
  for (const [index, message] of messages.entries()) {
    const parts = messageParts(message.content)
    if (message.role === 'system') {
      system.push(...parts)
      continue
    }
    const role = message.role === 'assistant' ? 'model' : 'user'
    const previous = contents.at(-1)
    // The fitter must be able to remove generated-image history independently of the current request.
    if (userIndex === index) currentUserIndex = contents.length
    if (previous?.role === role && index !== userIndex && currentUserIndex !== contents.length - 1) previous.parts.push(...parts)
    else contents.push({ role, parts })
  }
  // parametersJsonSchema keeps nested Office and MCP schemas intact.
  const functionDeclarations = tools.map((tool) => {
    const fn = tool.function as Data
    return { name: fn.name, description: fn.description, parametersJsonSchema: fn.parameters }
  })
  return {
    initialInput: contents,
    currentUserIndex: currentUserIndex ?? contents.length,
    tools: functionDeclarations.length ? [{ functionDeclarations }] : [],
    requestFields: {
      systemInstruction: { parts: system },
      generationConfig: {
        ...(profile.maxOutputTokens > 0 && { maxOutputTokens: profile.maxOutputTokens }),
        ...(profile.supportsReasoning && { thinkingConfig: thinkingConfig(profile.modelId, effort) })
      }
    }
  }
}

export function geminiImageBody(params: ImageGenerationParams, images: Data[]) {
  const size = sizeToGeminiImageConfig(params.size, params.quality, params.model)
  const nano3 = isNanoBanana3(params.model)
  const mode = nano3 ? params.geminiLayerMode : undefined
  // Raster decomposition is prompt-driven. TRANSPARENT would also erase the base plate.
  const imageConfig = !nano3 ? size : mode === 'svg'
    ? { ...size, task: 'SVG_LAYERING', imageSize: size.imageSize === '1K' ? '1K' : '2K' }
    : {
        ...size,
        background: mode === 'raster' ? 'AUTO' : params.background.toUpperCase(),
        imageOutputOptions: { mimeType: 'image/png' }
      }
  const prompt = [
    params.prompt.trim(),
    params.negativePrompt?.trim() && 'Avoid: ' + params.negativePrompt.trim(),
    mode === 'svg' && 'Create an editable layered SVG. Keep the background, movable objects and live text on separate named layers.',
    mode === 'raster' && 'Return separate, aligned, full-canvas PNG layers in back-to-front order. First give the complete opaque background without the subjects, then each foreground element on transparency at its original position. Do not combine the layers into a grid.'
  ].filter(Boolean).join('\n\n')
  const parts = prompt ? [{ text: prompt }, ...images] : images
  return {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      ...(Object.keys(imageConfig).length && { imageConfig }),
      ...(!nano3 && params.seed !== undefined && { seed: params.seed })
    }
  }
}
