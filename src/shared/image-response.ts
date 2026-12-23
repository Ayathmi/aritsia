/**
 * Shared pure-TypeScript image generation response & SSE stream parsers.
 * Handles:
 * - Universal Base64 / data-URI / URL extraction across OpenAI, Volcengine, Bailian, SCNet, proxies
 * - OpenAI GPT-Image streaming SSE events (partial_images + completed on /images/generations, /images/edits, /responses)
 * - Google Gemini / Nano Banana native generateContent responses (inlineData / inline_data + aspectRatio/imageSize mapping)
 */

export interface RawImageCandidate {
  b64?: string
  mimeType?: string
  url?: string
  revisedPrompt?: string
}

export function supportsGptImageStreaming(modelId: string): boolean {
  const m = (modelId || '').toLowerCase()
  return m.includes('gpt-image') || m.includes('chatgpt-image')
}

export function isGeminiApiUrlOrKey(baseUrl: string, apiKey?: string): boolean {
  const u = (baseUrl || '').toLowerCase()
  if (u.endsWith('/openai')) return false
  if (u.includes('generativelanguage.googleapis.com')) return true
  if (apiKey && apiKey.trim().startsWith('AIza') && !u.includes('/v1/')) return true
  return false
}

export function stripGeminiModelPrefix(modelId: string): string {
  return (modelId || '').trim().replace(/^models\//i, '')
}

export function isNanoBanana3(modelId: string): boolean {
  return /(?:^|\/)(?:gemini-)?nano-banana-3(?:$|[-:])/i.test(modelId.trim())
}

export function parseBase64ImageData(
  rawInput: string,
  fallbackMime?: string
): { base64: string; mimeType: string; ext: string } {
  let mimeType = (fallbackMime || '').trim().toLowerCase()
  let b64 = (rawInput || '').trim()

  const dataUriMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(b64)
  if (dataUriMatch) {
    mimeType = dataUriMatch[1].trim().toLowerCase()
    b64 = dataUriMatch[2]
  } else if (b64.includes(',')) {
    const idx = b64.indexOf(',')
    const header = b64.slice(0, idx)
    if (header.toLowerCase().includes('base64')) {
      b64 = b64.slice(idx + 1)
    }
  }

  // Strip stray whitespace/newlines sometimes inserted by proxies
  b64 = b64.replace(/\s+/g, '')

  // Infer MIME from base64 magic header when omitted
  if (!mimeType) {
    if (b64.startsWith('/9j/')) mimeType = 'image/jpeg'
    else if (b64.startsWith('UklGR')) mimeType = 'image/webp'
    else if (b64.startsWith('R0lGOD')) mimeType = 'image/gif'
    else mimeType = 'image/png'
  }

  return { base64: b64, mimeType, ext: imageFileExtension(mimeType) }
}

export function imageFileExtension(mimeType: string): string {
  const type = mimeType.toLowerCase().split(';')[0].trim()
  if (type === 'image/svg+xml') return 'svg'
  if (type.includes('jpeg') || type.includes('jpg')) return 'jpg'
  if (type.includes('webp')) return 'webp'
  if (type.includes('gif')) return 'gif'
  return 'png'
}

function pushIfPresent(
  out: RawImageCandidate[],
  entry: { b64?: unknown; mimeType?: unknown; url?: unknown; revisedPrompt?: unknown }
): void {
  const b64 = typeof entry.b64 === 'string' && entry.b64.trim() ? entry.b64.trim() : undefined
  const url = typeof entry.url === 'string' && entry.url.trim() ? entry.url.trim() : undefined
  const mimeType =
    typeof entry.mimeType === 'string' && entry.mimeType.trim() ? entry.mimeType.trim() : undefined
  const revisedPrompt =
    typeof entry.revisedPrompt === 'string' && entry.revisedPrompt.trim()
      ? entry.revisedPrompt.trim()
      : undefined

  if (b64) {
    out.push({ b64, mimeType, revisedPrompt })
  } else if (url) {
    if (url.startsWith('data:')) {
      out.push({ b64: url, mimeType, revisedPrompt })
    } else {
      out.push({ url, mimeType, revisedPrompt })
    }
  }
}

function extractFromMarkdownOrString(text: string, out: RawImageCandidate[]): void {
  if (!text) return
  const dataUriRegex = /data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+/gi
  let m: RegExpExecArray | null
  while ((m = dataUriRegex.exec(text)) !== null) {
    out.push({ b64: m[0] })
  }
}

function geminiFileUrl(uri: string): string | undefined {
  if (/^https?:\/\//i.test(uri)) return uri
  // Cloud Storage output requires a readable object. Never forward provider credentials.
  const storage = /^gs:\/\/([\w.-]+)\/(.+)$/.exec(uri)
  if (storage) return 'https://storage.googleapis.com/' + storage[1] + '/' +
    storage[2].split('/').map(encodeURIComponent).join('/')
}

function extractFromGeminiParts(parts: unknown[], out: RawImageCandidate[]): void {
  const textNotes: string[] = []
  const startIdx = out.length

  for (const rawPart of parts) {
    if (!rawPart || typeof rawPart !== 'object') continue
    const part = rawPart as Record<string, unknown>
    if (part.thought === true) continue

    if (typeof part.text === 'string' && part.text.trim()) {
      textNotes.push(part.text.trim())
      extractFromMarkdownOrString(part.text, out)
    }

    const inline = (part.inlineData || part.inline_data) as Record<string, unknown> | undefined
    if (inline && typeof inline === 'object' && typeof inline.data === 'string' && inline.data.trim()) {
      const mime =
        typeof inline.mimeType === 'string'
          ? inline.mimeType
          : typeof inline.mime_type === 'string'
            ? inline.mime_type
            : 'image/png'
      if (/^image\//i.test(mime)) out.push({ b64: inline.data.trim(), mimeType: mime })
    }

    const fileData = (part.fileData || part.file_data) as Record<string, unknown> | undefined
    if (fileData && typeof fileData === 'object') {
      const uri = fileData.fileUri || fileData.file_uri
      const mime = fileData.mimeType || fileData.mime_type
      const url = typeof uri === 'string' && geminiFileUrl(uri)
      if (url && (!mime || (typeof mime === 'string' && /^image\//i.test(mime)))) {
        out.push(typeof mime === 'string' ? { url, mimeType: mime } : { url })
      }
    }
  }

  if (textNotes.length > 0 && out.length > startIdx) {
    const note = textNotes.join('\n').slice(0, 1200)
    for (let i = startIdx; i < out.length; i++) {
      if (!out[i].revisedPrompt) out[i].revisedPrompt = note
    }
  }
}

/** Each native candidate is an independent result. Keep related parts together. */
function geminiGroups(candidates: unknown): RawImageCandidate[][] {
  const groups: RawImageCandidate[][] = []
  if (!Array.isArray(candidates)) return groups
  for (const candidate of candidates) {
    const parts = candidate?.content?.parts
    if (!Array.isArray(parts)) continue
    const images: RawImageCandidate[] = []
    extractFromGeminiParts(parts, images)
    if (images.length) groups.push(images)
  }
  return groups
}

export function extractGeminiImageGroups(json: Record<string, unknown>): RawImageCandidate[][] {
  const groups = geminiGroups(json.candidates)
  if (groups.length) return groups
  // Some compatible gateways use a flat data[] / images[] envelope.
  const flat = extractRawImageCandidates({ ...json, candidates: undefined })
  return flat.length ? [flat] : []
}

/**
 * Universal image candidate extractor supporting:
 * - OpenAI Images API / Volcengine (`data: [{ b64_json, b64, base64, image_base64, url, image_url }]`)
 * - Google Gemini / Nano Banana native (`candidates[].content.parts[].inlineData` / `inline_data`, `generatedImages[]`)
 * - OpenAI-compatible multimodal/chat proxies (`choices[].message.content`, `choices[].message.images`)
 * - Alibaba Bailian (DashScope) & SCNet (`output.results[]`, `output.choices[]`, `output.image_url`)
 * - Direct top-level `b64_json` / `base64` / `image_base64` / `images[]`
 */
export function extractRawImageCandidates(json: Record<string, unknown>): RawImageCandidate[] {
  const candidates: RawImageCandidate[] = []
  if (!json || typeof json !== 'object') return candidates

  // 1. OpenAI / Volcengine / Proxy `data[]`
  if (Array.isArray(json.data)) {
    for (const item of json.data as Array<Record<string, unknown>>) {
      if (!item || typeof item !== 'object') continue
      const b64 =
        item.b64_json ?? item.b64 ?? item.base64 ?? item.image_base64 ?? item.imageBytes
      const url = item.url ?? item.image_url ?? (typeof item.image === 'string' ? item.image : undefined)
      pushIfPresent(candidates, {
        b64,
        url,
        mimeType: item.mime_type ?? item.mimeType ?? item.media_type,
        revisedPrompt: item.revised_prompt ?? item.revisedPrompt
      })
    }
  }

  // 2. Google Gemini / Nano Banana native `candidates[].content.parts[]`
  for (const group of geminiGroups(json.candidates)) candidates.push(...group)

  // 2b. Google Imagen `generatedImages[]` / `predictions[]`
  if (Array.isArray(json.generatedImages)) {
    for (const gi of json.generatedImages as Array<Record<string, unknown>>) {
      const imgObj = (gi?.image || gi) as Record<string, unknown> | undefined
      pushIfPresent(candidates, {
        b64: imgObj?.imageBytes ?? imgObj?.bytesBase64Encoded ?? imgObj?.b64_json,
        mimeType: imgObj?.mimeType,
        revisedPrompt: gi?.enhancedPrompt
      })
    }
  }
  if (Array.isArray(json.predictions)) {
    for (const pred of json.predictions as Array<Record<string, unknown>>) {
      pushIfPresent(candidates, {
        b64: pred?.bytesBase64Encoded ?? pred?.imageBytes ?? pred?.b64_json,
        mimeType: pred?.mimeType
      })
    }
  }

  // 3. OpenAI Chat-style proxies (including Nano Banana proxies returning base64 in choices[])
  if (Array.isArray(json.choices)) {
    for (const ch of json.choices as Array<Record<string, unknown>>) {
      const msg = ch?.message as Record<string, unknown> | undefined
      if (!msg) continue
      if (typeof msg.content === 'string') {
        extractFromMarkdownOrString(msg.content, candidates)
      } else if (Array.isArray(msg.content)) {
        for (const part of msg.content as Array<Record<string, unknown>>) {
          if (!part || typeof part !== 'object') continue
          const imgUrlObj = part.image_url as Record<string, unknown> | string | undefined
          const inline = (part.inlineData || part.inline_data) as Record<string, unknown> | undefined
          pushIfPresent(candidates, {
            b64:
              part.b64_json ??
              part.b64 ??
              part.base64 ??
              inline?.data,
            mimeType: inline?.mimeType ?? inline?.mime_type,
            url:
              typeof imgUrlObj === 'string'
                ? imgUrlObj
                : typeof imgUrlObj?.url === 'string'
                  ? imgUrlObj.url
                  : typeof part.image === 'string'
                    ? part.image
                    : undefined
          })
          if (typeof part.text === 'string') {
            extractFromMarkdownOrString(part.text, candidates)
          }
        }
      }
      if (Array.isArray(msg.images)) {
        for (const im of msg.images as Array<Record<string, unknown> | string>) {
          if (typeof im === 'string') {
            pushIfPresent(candidates, /^(?:https?:|data:)/i.test(im) ? { url: im } : { b64: im })
          } else if (im && typeof im === 'object') {
            const imgUrlObj = im.image_url as Record<string, unknown> | string | undefined
            pushIfPresent(candidates, {
              b64: im.b64_json ?? im.b64 ?? im.base64,
              url:
                typeof imgUrlObj === 'string'
                  ? imgUrlObj
                  : typeof imgUrlObj?.url === 'string'
                    ? imgUrlObj.url
                    : im.url
            })
          }
        }
      }
    }
  }

  // 4. DashScope / Bailian / SCNet `output`
  const output = json.output as Record<string, unknown> | undefined
  if (output && typeof output === 'object') {
    if (Array.isArray(output.results)) {
      for (const r of output.results as Array<Record<string, unknown> | string>) {
        if (typeof r === 'string') {
          pushIfPresent(candidates, { url: r })
          continue
        }
        if (!r || typeof r !== 'object') continue
        pushIfPresent(candidates, {
          url: r.url ?? r.image_url,
          b64: r.b64_json ?? r.b64 ?? r.base64 ?? r.image_base64,
          revisedPrompt: r.actual_prompt ?? r.revised_prompt
        })
      }
    }
    if (Array.isArray(output.choices)) {
      for (const ch of output.choices as Array<Record<string, unknown>>) {
        const msg = ch?.message as Record<string, unknown> | undefined
        const content = msg?.content
        if (Array.isArray(content)) {
          for (const part of content as Array<Record<string, unknown>>) {
            pushIfPresent(candidates, {
              url: part?.image ?? part?.image_url,
              b64: part?.b64_json ?? part?.b64 ?? part?.base64
            })
          }
        }
      }
    }
    pushIfPresent(candidates, {
      url: output.image_url ?? output.url,
      b64: output.b64_json ?? output.base64 ?? output.image_base64
    })
  }

  // 5. Direct top-level fields (single-image proxies / SSE completed payloads)
  if (candidates.length === 0) {
    pushIfPresent(candidates, {
      b64: json.b64_json ?? json.b64 ?? json.base64 ?? json.image_base64,
      url: json.url ?? json.image_url,
      mimeType: json.mime_type ?? json.media_type ?? json.mimeType,
      revisedPrompt: json.revised_prompt
    })
    if (Array.isArray(json.images)) {
      for (const im of json.images as Array<Record<string, unknown> | string>) {
        if (typeof im === 'string') {
          pushIfPresent(candidates, /^(?:https?:|data:)/i.test(im) ? { url: im } : { b64: im })
        } else if (im && typeof im === 'object') {
          pushIfPresent(candidates, {
            b64: im.b64_json ?? im.b64 ?? im.base64,
            url: im.url ?? im.image_url
          })
        }
      }
    }
  }

  return candidates
}

export type ParsedImageSseEvent =
  | { kind: 'partial'; b64: string; mimeType?: string; partialIndex?: number }
  | { kind: 'completed'; candidates: RawImageCandidate[] }
  | { kind: 'error'; message: string }
  | { kind: 'ignore' }

/**
 * Classifies an OpenAI GPT-Image SSE event from /images/generations, /images/edits, or /responses.
 */
export function parseImageSseEvent(
  ev: Record<string, unknown>,
  eventName?: string
): ParsedImageSseEvent {
  const evType = String(ev.type || eventName || '').toLowerCase()

  if (evType === 'error' || evType === 'image_generation.error' || evType === 'response.failed' || evType.endsWith('.failed')) {
    const errObj = (ev.error ||
      (ev.response as Record<string, unknown> | undefined)?.error ||
      {}) as Record<string, unknown>
    return {
      kind: 'error',
      message: String(errObj.message || ev.message || 'Image generation stream failed')
    }
  }

  // Partial image frames (GPT-Image /images/generations, /images/edits, and /responses)
  const partialB64 =
    typeof ev.partial_image_b64 === 'string'
      ? ev.partial_image_b64
      : evType.includes('partial_image') && typeof ev.b64_json === 'string'
        ? ev.b64_json
        : evType.includes('partial_image') && typeof ev.b64 === 'string'
          ? ev.b64
          : ''

  if (partialB64) {
    const rawIdx =
      typeof ev.partial_image_index === 'number'
        ? ev.partial_image_index
        : typeof ev.index === 'number'
          ? ev.index
          : undefined
    const fmt = typeof ev.output_format === 'string' ? ev.output_format.toLowerCase() : ''
    const mimeType =
      fmt === 'jpeg' || fmt === 'jpg'
        ? 'image/jpeg'
        : fmt === 'webp'
          ? 'image/webp'
          : 'image/png'
    return {
      kind: 'partial',
      b64: partialB64,
      mimeType,
      partialIndex: rawIdx !== undefined ? rawIdx + 1 : undefined
    }
  }

  // Completed image frames
  if (
    evType === 'image_generation.partial_succeeded' ||
    evType === 'image_generation.completed' ||
    evType === 'image_edit.completed' ||
    evType.endsWith('.completed')
  ) {
    const cands = extractRawImageCandidates(ev)
    if (cands.length > 0) {
      return { kind: 'completed', candidates: cands }
    }
  }

  if (evType === 'response.output_item.done') {
    const item = ev.item as Record<string, unknown> | undefined
    if (item?.type === 'image_generation_call' && typeof item.result === 'string') {
      return {
        kind: 'completed',
        candidates: [
          {
            b64: item.result,
            revisedPrompt: item.revised_prompt ? String(item.revised_prompt) : undefined
          }
        ]
      }
    }
  }

  return { kind: 'ignore' }
}

const GEMINI_ASPECT_RATIOS: ReadonlyArray<{ label: string; ratio: number }> = [
  { label: '1:1', ratio: 1 },
  { label: '2:3', ratio: 2 / 3 },
  { label: '3:2', ratio: 3 / 2 },
  { label: '3:4', ratio: 3 / 4 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '4:5', ratio: 4 / 5 },
  { label: '5:4', ratio: 5 / 4 },
  { label: '9:16', ratio: 9 / 16 },
  { label: '16:9', ratio: 16 / 9 },
  { label: '21:9', ratio: 21 / 9 }
]

/**
 * Maps Aritsia size ("1024x1024", "1536x1024", "16:9", "auto") + quality to Gemini imageConfig.
 */
export function sizeToGeminiImageConfig(
  size: string | undefined,
  quality: string | undefined,
  modelId: string
): { aspectRatio?: string; imageSize?: string } {
  const cfg: { aspectRatio?: string; imageSize?: string } = {}
  const raw = (size || '').trim()
  const flash31 = /gemini-3\.1-flash-image/i.test(modelId)
  const expanded = flash31 || /nano-banana-(?:2\.1|3)/i.test(modelId)
  const supportsImageSize = expanded || /gemini-3|nano-banana-pro/i.test(modelId)
  const dimensions = /^(\d+)\s*([xX*×:])\s*(\d+)$/.exec(raw)
  if (dimensions) {
    const w = Number(dimensions[1])
    const h = Number(dimensions[3])
    if (w && h) {
      const target = w / h
      const ratios = expanded ? [
        ...GEMINI_ASPECT_RATIOS,
        { label: '1:4', ratio: 1 / 4 }, { label: '4:1', ratio: 4 },
        { label: '1:8', ratio: 1 / 8 }, { label: '8:1', ratio: 8 }
      ] : GEMINI_ASPECT_RATIOS
      cfg.aspectRatio = ratios.reduce((best, ar) =>
        Math.abs(target - ar.ratio) < Math.abs(target - best.ratio) ? ar : best
      ).label
      if (dimensions[2] !== ':' && supportsImageSize) {
        const maxDim = Math.max(w, h)
        if (isNanoBanana3(modelId) && maxDim >= 6400) cfg.imageSize = '8K'
        else if (maxDim >= 3200) cfg.imageSize = '4K'
        else if (maxDim >= 1800) cfg.imageSize = '2K'
        else if (flash31 && maxDim <= 512) cfg.imageSize = '512'
        else if (isNanoBanana3(modelId) && quality !== 'high') cfg.imageSize = '1K'
      }
    }
  }
  if (!cfg.imageSize && supportsImageSize && quality === 'high') cfg.imageSize = '2K'
  return cfg
}

export function extractGeminiBlockReason(json: Record<string, unknown>): string | null {
  const fb = json.promptFeedback as Record<string, unknown> | undefined
  if (fb?.blockReason) {
    return `Gemini blocked prompt: ${String(fb.blockReason)}${fb.blockReasonMessage ? ` (${String(fb.blockReasonMessage)})` : ''}`
  }
  const cands = json.candidates as Array<Record<string, unknown>> | undefined
  if (Array.isArray(cands) && cands[0]) {
    const reason = String(cands[0].finishReason || '')
    if (reason && reason !== 'STOP' && reason !== 'MAX_TOKENS') {
      const msg = cands[0].finishMessage ? ` (${String(cands[0].finishMessage)})` : ''
      return `Gemini stopped with reason: ${reason}${msg}`
    }
  }
  return null
}
