import type { ImageDelivery } from './image-delivery'
import {
  extractGeminiBlockReason, extractGeminiImageGroups, imageFileExtension, parseBase64ImageData,
  type RawImageCandidate
} from '@shared/image-response'
import type { GeneratedImageItem, ImageGenEvent, ImageGenerationParams } from '@shared/types'
import { HttpRequestError, isAbortError, retryEvent, withAutoRetry } from './pure-engine'
import type { NetworkTrace } from './network-trace'

/** Once a provider has produced a result, failover would repeat a billable operation. */
export class GeminiImageResultError extends Error {}

interface GeminiRequest {
  delivery: ImageDelivery
  trace?: NetworkTrace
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

async function saveGroup(req: GeminiRequest, group: RawImageCandidate[], save: Save, event: string) {
  const parts = group.map(imagePart)
  const svg = parts.find((part) => part.ext === 'svg')
  const images = parts.filter((part) => part.ext !== 'svg')
  if (svg && !images.length) throw new Error('Gemini returned a layered SVG without its PNG preview.')
  if (images.length) req.delivery.markAccepted()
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
    req.delivery.save(item, event)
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

type Frame = { data: string; event?: string }
type Send = (accept: (frame: Frame) => Promise<boolean>) => Promise<string | undefined>

/** Some gateways return completed candidates and a non-2xx status in the same response. */
export async function geminiHttpFailure(
  status: number, text: string, accept: (frame: Frame) => Promise<boolean>
): Promise<never> {
  let json: { candidates?: unknown[]; error?: { message?: string }; message?: string }
  try { json = JSON.parse(text) } catch {
    throw new HttpRequestError(status, 'HTTP ' + status + (text ? ': ' + text.slice(0, 400) : ''))
  }
  if (json?.candidates?.length) await accept({ event: 'gemini.http_' + status, data: JSON.stringify({ candidates: json.candidates }) })
  const message = json?.error?.message || json?.message
  throw new HttpRequestError(status, message ? status + ': ' + String(message).slice(0, 500) : 'HTTP ' + status)
}

/** Count whole results for explicit layer requests. Never cut a native candidate between parts. */
export async function collectGeminiImages(
  req: GeminiRequest, send: Send, save: Save
): Promise<GeneratedImageItem[]> {
  const target = Math.max(1, Math.min(10, req.params.n))
  const out: GeneratedImageItem[] = []
  let completed = 0
  let received = false
  const { requestId, sessionId, itemId, signal } = req
  try {
    while (completed < target) {
      const before = out.length
      const written = req.delivery.savedCount
      const groups = new Map<number, GeneratedImageItem[]>()
      const svgs = new Map<number, ReturnType<typeof imagePart>>()
      let reason: string | null = null
      const accept = async ({ data, event }: Frame) => {
        if (data.trim() === '[DONE]') return true
        const json = JSON.parse(data)
        if (json.error) throw new Error(String(json.error.message || json.error))
        reason = extractGeminiBlockReason(json) || reason
        const candidates = Array.isArray(json.candidates) ? json.candidates : [undefined]
        for (const [i, candidate] of candidates.entries()) {
          const key = candidate?.index ?? i
          const stack = groups.get(key) || []
          for (const group of extractGeminiImageGroups(candidate ? { candidates: [candidate] } : json)) {
            const bitmaps = group.filter((part) => {
              const image = imagePart(part)
              if (image.ext !== 'svg') return true
              svgs.set(key, image)
              return false
            })
            const images = await saveGroup(req, bitmaps, save, event?.startsWith('gemini.http_') ? event : 'gemini.streamGenerateContent')
            stack.push(...images)
            out.push(...images)
            if (stack.length) groups.set(key, stack)
            const id = stack[0]?.geminiLayer?.groupId
            if (id) stack.forEach((image, index) => {
              image.geminiLayer = { groupId: id, index, count: stack.length }
            })
            if (svgs.has(key) && stack.length) {
              stack[0].layeredSvgPath = await save('gen_' + crypto.randomUUID() + '.svg', svgs.get(key)!.source)
              delete stack[0].layeredSvgMissing
              svgs.delete(key)
            }
          }
        }
        return candidates.length > 0 && candidates.every((candidate: { finishReason?: string }) => !!candidate?.finishReason)
      }
      const { result: body } = await withAutoRetry(() => send(accept), {
        signal,
        shouldRetry: error => req.delivery.canRetry(error) && req.delivery.savedCount === written && !svgs.size && !reason,
        onRetry: (attempt, _delay, error, limit) => {
          req.delivery.retry()
          req.emit({ requestId, sessionId, itemId, ...retryEvent(attempt, limit, error, req.trace) })
        }
      })
      received = true
      if (body !== undefined) {
        const json = JSON.parse(body)
        reason = extractGeminiBlockReason(json)
        for (const group of extractGeminiImageGroups(json)) {
          const images = await saveGroup(req, group, save, 'gemini.generateContent')
          out.push(...images)
          completed += req.params.geminiLayerMode ? 1 : images.length
          if (completed >= target) break
        }
      } else {
        if (svgs.size) throw new Error('Gemini returned a layered SVG without its PNG preview.')
        completed += req.params.geminiLayerMode ? groups.size : out.length - before
      }
      signal.throwIfAborted()
      if (reason || out.length === before) {
        throw new Error(reason || 'Google Gemini / Nano Banana returned no image data')
      }
    }
  } catch (error) {
    if (!received || isAbortError(error)) throw error
    throw new GeminiImageResultError(error instanceof Error ? error.message : String(error), { cause: error })
  }
  return out
}
