import type { AppSettings, GeneratedImageItem, ImageGenEvent, ImageGenerationParams, ImageReceipt, ProviderConfig } from '@shared/types'
import { recordAsset, taskFor } from './task-run'
import { detectRelayVendor, requestRelay, type RelayVendor } from '@shared/model-vendors'
import { extractRawImageCandidates, parseImageSseEvent, supportsGptImageStreaming, type RawImageCandidate } from '@shared/image-response'
import { isAbortError, HttpRequestError } from './pure-engine'

interface Request {
  singleAttempt?: boolean
  safeRetryOnly?: boolean
  requestId: string
  sessionId: string
  itemId: string
  settings?: AppSettings
  providerId?: string
  params: ImageGenerationParams
  emit: (ev: ImageGenEvent) => void
  signal: AbortSignal
}

export class InterruptedImages extends Error {
  constructor(message: string, readonly images: GeneratedImageItem[], aborted: boolean, cause: unknown) {
    super(message, { cause })
    if (aborted) this.name = 'AbortError'
  }
}

export function retainedImages(error: unknown, saved: GeneratedImageItem[], aborted: boolean): GeneratedImageItem[] {
  if (error instanceof InterruptedImages) return error.images
  for (const { receipt } of saved) {
    if (receipt && !receipt.outcome) receipt.outcome = aborted ? 'aborted' : 'failed'
  }
  return saved
}

export function finalImageCount(images: GeneratedImageItem[]) {
  return images.filter((image) => image.receipt?.stage !== 'preview').length
}

/** A single user/tool request may have multiple transport attempts. Record only files already saved. */
export class ImageDelivery {
  private files: GeneratedImageItem[] = []
  private accepted = false
  private attempt = 1
  private model: string
  private relayVendor?: RelayVendor
  constructor(private readonly req: Request) {
    this.model = req.params.model
    this.relayVendor = req.settings && requestRelay(req.settings, 'image', req.providerId)
  }

  get savedCount() { return this.files.length }
  get canChangeRoute() { return !this.req.singleAttempt && !this.req.safeRetryOnly }
  get hasFinal() { return this.files.some((image) => image.receipt?.stage === 'final') }

  // A task ID or image URL is evidence of acceptance even if the poll/download fails before saving.
  markAccepted() { this.accepted = true }

  canRetry(error: Error) {
    if (this.req.singleAttempt) return false
    if (!this.req.safeRetryOnly) return true
    return !this.accepted && !this.files.length && error instanceof HttpRequestError &&
      (error.status === 429 || error.status === 503)
  }

  save(image: GeneratedImageItem, event: string, stage: ImageReceipt['stage'] = 'final', index?: number) {
    const { requestId, sessionId, itemId } = this.req
    image.receipt = {
      requestId, attempt: this.attempt, model: this.model, relayVendor: this.relayVendor, stage, event,
      index: index ?? this.files.filter((file) => file.receipt?.attempt === this.attempt &&
        file.receipt.stage === stage).length + 1, receivedAt: Date.now()
    }
    this.files.push(image)
    recordAsset(this.req.signal, requestId, image)
    this.req.emit({
      requestId, sessionId, itemId, type: 'partial_image', imagePath: image.path,
      partialIndex: image.receipt.index, images: [...this.files]
    })
  }

  retry(model?: string, providerId?: string) {
    for (const { receipt } of this.files) {
      if (receipt && receipt.stage === 'preview' && receipt.attempt === this.attempt) receipt.outcome = 'retry'
    }
    this.attempt++
    if (model) {
      this.model = model
      this.relayVendor = this.req.settings && requestRelay(this.req.settings, 'image', providerId)
    }
  }

  async run(generate: () => Promise<GeneratedImageItem[]>) {
    try {
      const images = await generate()
      this.req.signal.throwIfAborted()
      // A successful attempt replaces only its own progressive previews.
      const earlier = this.files.filter((file) => file.receipt?.outcome === 'retry' && !images.includes(file))
      return [...images, ...earlier]
    } catch (error) {
      if (!this.files.length) {
        if (!this.accepted && error instanceof HttpRequestError &&
          [400, 401, 402, 403, 404, 405, 413, 415, 422, 429, 503].includes(error.status)) {
          taskFor(this.req.signal)?.rejectRequest(this.req.requestId)
        }
        throw error
      }
      const aborted = this.req.signal.aborted || isAbortError(error)
      for (const { receipt } of this.files) {
        if (receipt && !receipt.outcome) receipt.outcome = aborted ? 'aborted' : 'failed'
      }
      throw new InterruptedImages(error instanceof Error ? error.message : String(error),
        this.files, aborted, error)
    }
  }
}

export type DeliveryMode = ProviderConfig['imageDelivery']
export function streamImages(mode: DeliveryMode, model: string) {
  return mode === 'stream' || (mode !== 'json' && supportsGptImageStreaming(model))
}

export function streamArk(mode: DeliveryMode, model: string) {
  return mode === 'stream' || (mode !== 'json' && /seedream[-.]?[4-9]/i.test(model))
}

export function imageToolBody(params: ImageGenerationParams, model: string, content: unknown[], stream: boolean) {
  const tool: Record<string, unknown> = { type: 'image_generation', output_format: 'png' }
  if (stream) tool.partial_images = 2
  if (params.size && params.size !== 'auto') tool.size = params.size
  if (params.quality !== 'auto') tool.quality = params.quality
  if (params.background !== 'auto') tool.background = params.background
  return {
    model, input: [{ role: 'user', content }], tools: [tool],
    tool_choice: { type: 'image_generation' }, stream
  }
}

type Json = Record<string, unknown>
type Save = (candidate: RawImageCandidate, stage: ImageReceipt['stage']) => Promise<string>
export type ImageProtocol = 'images' | 'responses' | 'ark' | 'bailian' | 'scnet'

/** Both hosts feed already framed SSE events and ordinary JSON through this decoder. */
export class ImageDecoder {
  readonly images: GeneratedImageItem[] = []
  private outputItems = new Set<string>()
  private partialFailures: string[] = []
  private seenUrls = new Set<string>()

  constructor(
    readonly delivery: ImageDelivery, private readonly save: Save,
    readonly protocol: ImageProtocol, readonly count = 1
  ) {}

  private async receive(candidate: RawImageCandidate, event: string, index?: number, preview = false) {
    this.delivery.markAccepted()
    if (candidate.url && this.protocol === 'bailian') {
      if (this.seenUrls.has(candidate.url)) return
      this.seenUrls.add(candidate.url)
    }
    const stage = preview ? 'preview' : 'final'
    const image = {
      id: 'img_' + crypto.randomUUID(),
      path: await this.save(candidate, stage),
      revisedPrompt: candidate.revisedPrompt
    }
    this.delivery.save(image, event, stage, index)
    if (!preview) this.images.push(image)
  }

  async httpFailure(status: number, text: string): Promise<never> {
    let body: Json | undefined
    try { body = JSON.parse(text) } catch { /* plain gateway message */ }
    if (body && typeof body === 'object') {
      const { error, message, data, output } = body
      if (Array.isArray(data) || Array.isArray(output)) {
        await this.json({ data: Array.isArray(data) ? data.filter((item) => !item?.error) : [], output },
          this.protocol + '.http_' + status)
      }
      const reason = (error as Json)?.message || message || (typeof error === 'string' && error)
      throw new HttpRequestError(status, 'HTTP ' + status + (reason ? ': ' + String(reason).slice(0, 500) : ''))
    }
    throw new HttpRequestError(status, 'HTTP ' + status + (text ? ': ' + text.slice(0, 400) : ''))
  }

  async json(body: Json, event = this.protocol + '.json') {
    const output = body.output
    if (Array.isArray(output)) {
      for (const [i, item] of output.entries()) {
        if (item?.type !== 'image_generation_call' || !item.result) continue
        const id = String(item.id || i)
        if (this.outputItems.has(id)) continue
        this.outputItems.add(id)
        await this.receive({ b64: item.result, revisedPrompt: item.revised_prompt }, event)
      }
    }
    for (const c of extractRawImageCandidates(body)) {
      try {
        await this.receive(c, event)
      } catch (error) {
        if (isAbortError(error)) throw error
        this.partialFailures.push(error instanceof Error ? error.message : String(error))
      }
    }
    const errors = Array.isArray(body.data) ? body.data.flatMap((d) => d?.error ? [d.error] : []) : []
    const error = body.error || errors[0] || (body.code && body.message)
    if (error) throw new Error(String((error as Json).message || error))
    if (body.status === 'incomplete' || body.status === 'failed' || body.status === 'cancelled') {
      throw new Error('Image response ' + body.status)
    }
  }

  async event(frame: { event?: string; data: string }): Promise<boolean> {
    if (frame.data.trim() === '[DONE]') return true
    if (!frame.data.trim()) return false
    const body = JSON.parse(frame.data) as Json
    const type = String(body.type || frame.event || '')
    if (this.protocol === 'bailian') {
      await this.json(body, 'bailian.stream')
      const choices = (body.output as Json)?.choices
      return Array.isArray(choices) && choices[0]?.finish_reason === 'stop'
    }
    if (type === 'image_generation.partial_failed') {
      this.partialFailures.push(String((body.error as Json)?.message || body.message || type))
      return false
    }
    if (type === 'response.output_item.done') {
      const item = body.item as Json
      if (item?.type === 'image_generation_call' && item.result) {
        await this.json({ output: [{ ...item, id: item.id || String(body.output_index ?? 0) }] }, type)
      }
      return false
    }
    if (type.startsWith('response.') && /\.(completed|done|failed|incomplete|cancelled)$/.test(type) &&
        type.split('.').length === 2) {
      await this.json((body.response as Json) || body, type)
      if (!['response.completed', 'response.done'].includes(type)) throw new Error(String(body.message || type))
      return true
    }
    const parsed = parseImageSseEvent(body, frame.event)
    if (parsed.kind === 'error') {
      if (body.data || body.output) await this.json({ data: body.data, output: body.output }, type)
      throw new Error(parsed.message)
    }
    if (parsed.kind === 'partial') {
      await this.receive(parsed, type || 'partial_image', parsed.partialIndex, true)
      return false
    }
    if (parsed.kind === 'completed') {
      for (const c of parsed.candidates) {
        await this.receive(c, type, typeof body.image_index === 'number' ? body.image_index + 1 : undefined)
      }
    } else if (body.data || body.b64_json || body.output || body.error || body.images) {
      await this.json(body, type || this.protocol + '.stream')
    }
    if (type === 'image_generation.completed' && this.protocol === 'ark') return true
    return this.protocol === 'images' && this.images.length >= this.count
  }

  finish() {
    if (this.partialFailures.length) throw new Error(this.partialFailures.join(' · '))
    if (!this.images.length) throw new Error('Image API returned no final image data')
    if (this.protocol === 'images' && this.images.length < this.count) {
      throw new Error('Image API returned ' + this.images.length + '/' + this.count + ' images')
    }
    return this.images
  }
}

/** Negotiate only on an explicit rejection, before any image has been delivered. */
export async function requestImageMode<T>(
  mode: DeliveryMode, stream: boolean, delivery: ImageDelivery, request: (stream: boolean) => Promise<T>
) {
  try { return await request(stream) } catch (error) {
    if (!delivery.canChangeRoute || mode === 'stream' || !stream || delivery.savedCount || !(error instanceof HttpRequestError) ||
      ![400, 404, 405, 422].includes(error.status)) throw error
    return request(false)
  }
}

export function jsonHeaders(key: string) {
  return { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }
}

export async function toolImages(generation: Promise<GeneratedImageItem[]>) {
  try {
    return { images: await generation, problem: undefined }
  } catch (error) {
    if (!(error instanceof InterruptedImages)) throw error
    return { images: error.images, problem: error }
  }
}

export function openRouterImageBody(params: ImageGenerationParams, references: string[], stream: boolean) {
  return JSON.stringify({
    model: params.model, prompt: params.prompt, n: Math.max(1, Math.min(10, params.n)), stream,
    response_format: 'b64_json',
    ...(params.size !== 'auto' && (params.size.includes(':') ? { aspect_ratio: params.size } : { size: params.size })),
    ...(params.quality !== 'auto' && { quality: params.quality }),
    ...(params.background !== 'auto' && { background: params.background }),
    ...(references.length && {
      input_references: references.map((url) => ({ type: 'image_url', image_url: { url } }))
    })
  })
}

export function isOpenRouterImageApi(url: string) {
  return detectRelayVendor(url) === 'openrouter'
}

export function scnetInput(params: ImageGenerationParams, refs: string[]) {
  const structured = /qwen-image-2[.]0/i.test(params.model)
  const input = structured
    ? { messages: [{ role: 'user', content: [{ text: params.prompt }] }] }
    : { prompt: params.prompt, ...(refs.length === 1 ? { image: refs[0] } : refs.length > 1 ? { images: refs } : {}) }
  const parameters = {
    n: Math.max(1, Math.min(structured ? 6 : 4, params.n || 1)),
    ...(params.size && params.size !== 'auto' && { size: params.size.replace(/x/i, '*') }),
    ...(params.negativePrompt && { negative_prompt: params.negativePrompt })
  }
  return { input, parameters }
}
