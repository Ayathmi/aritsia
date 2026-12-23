import {
  extractGeminiBlockReason, extractGeminiImageGroups, imageFileExtension, parseBase64ImageData,
  type RawImageCandidate
} from '@shared/image-response'
import type { GeneratedImageItem, ImageGenEvent, ImageGenerationParams } from '@shared/types'
import { redactSensitiveText } from '@shared/security'
import { isAbortError, withAutoRetry } from './pure-engine'

/** Once a provider has produced a result, failover would repeat a billable operation. */
export class GeminiImageResultError extends Error {}

interface GeminiRequest {
  requestId: string
  sessionId: string
  itemId: string
  params: ImageGenerationParams
  signal: AbortSignal
  emit: (event: ImageGenEvent) => void
}

type ImageSource = { base64: string } | { url: string }
type Save = (fileName: string, source: ImageSource) => Promise<string>

function imagePart(raw: RawImageCandidate) {
  if (raw.b64) {
    const { base64, ext } = parseBase64ImageData(raw.b64, raw.mimeType)
    return { source: { base64 }, ext, revisedPrompt: raw.revisedPrompt }
  }
  const url = raw.url!
  const mime = raw.mimeType || (/\.svg(?:[?#]|$)/i.test(url) ? 'image/svg+xml' : 'image/png')
  return { source: { url }, ext: imageFileExtension(mime), revisedPrompt: raw.revisedPrompt }
}

async function saveGroup(req: GeminiRequest, group: RawImageCandidate[], save: Save) {
  const parts = group.map(imagePart)
  const svg = parts.find((part) => part.ext === 'svg')
  const images = parts.filter((part) => part.ext !== 'svg')
  if (svg && !images.length) throw new Error('Gemini returned a layered SVG without its PNG preview.')
  const groupId = crypto.randomUUID()
  const stem = 'gen_' + groupId
  const raster = req.params.geminiLayerMode === 'raster' && !svg
  const saved: GeneratedImageItem[] = []
  for (const [index, part] of images.entries()) {
    req.signal.throwIfAborted()
    const suffix = images.length > 1 ? '_' + String(index).padStart(2, '0') : ''
    const item: GeneratedImageItem = {
      id: 'img_' + groupId + suffix,
      path: await save(stem + suffix + '.' + part.ext, part.source),
      revisedPrompt: part.revisedPrompt
    }
    if (raster) item.geminiLayer = { groupId, index, count: images.length }
    if (svg && index === 0) {
      req.signal.throwIfAborted()
      item.layeredSvgPath = await save(stem + suffix + '.svg', svg.source)
    } else if (!svg && req.params.geminiLayerMode === 'svg') {
      item.layeredSvgMissing = true
    }
    saved.push(item)
  }
  return saved
}

/** Count whole results for explicit layer requests. Never cut a native candidate between parts. */
export async function collectGeminiImages(
  req: GeminiRequest, send: () => Promise<string>, save: Save
): Promise<GeneratedImageItem[]> {
  const target = Math.max(1, Math.min(10, req.params.n))
  const out: GeneratedImageItem[] = []
  let completed = 0
  let received = false
  const { requestId, sessionId, itemId, signal } = req
  try {
    while (completed < target) {
      const { result: body } = await withAutoRetry(send, {
        signal,
        onRetry: (retryAttempt, retryDelayMs, error) => req.emit({
          requestId, sessionId, itemId, type: 'retry', retryAttempt, retryDelayMs,
          error: redactSensitiveText(error.message)
        })
      })
      received = true
      signal.throwIfAborted()
      const json = JSON.parse(body) as Record<string, unknown>
      const groups = extractGeminiImageGroups(json)
      if (!groups.length) {
        throw new Error(extractGeminiBlockReason(json) || 'Google Gemini / Nano Banana returned no image data')
      }
      for (const group of groups) {
        const images = await saveGroup(req, group, save)
        signal.throwIfAborted()
        out.push(...images)
        completed += req.params.geminiLayerMode ? 1 : images.length
        if (completed >= target) break
        req.emit({ requestId, sessionId, itemId, type: 'partial_image', imagePath: images[0].path, partialIndex: completed })
      }
    }
  } catch (error) {
    if (!received || isAbortError(error)) throw error
    throw new GeminiImageResultError(error instanceof Error ? error.message : String(error), { cause: error })
  }
  return out
}
