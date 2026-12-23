import type { GeneratedImageItem, ImageGenerationParams } from '@shared/types'
import type { DeliveryMode, ImageDelivery } from './image-delivery'
import { isLocalOnlyAttachment } from './pure-engine'

export interface LocalImageRequest {
  params: ImageGenerationParams
  signal: AbortSignal
  delivery: ImageDelivery
  mode: DeliveryMode
}

export type LocalJson = (url: string, signal: AbortSignal, body?: Record<string, unknown>) => Promise<unknown>

export function isLocalImageApi(api?: string): api is 'comfyui' | 'sd_webui' {
  return api === 'comfyui' || api === 'sd_webui'
}

export function localDimensions(params: ImageGenerationParams) {
  const size = /^(\d+)\s*[x*×]\s*(\d+)$/i.exec(params.size.trim())
  const pixels = (value?: string) => value ? Math.max(256, Math.min(2048, Number(value))) : 1024
  return {
    width: pixels(size?.[1]), height: pixels(size?.[2]),
    batch_size: Math.max(1, Math.min(4, params.n || 1))
  }
}

export function localCheckpoints(type: 'comfyui' | 'sd_webui', json: unknown): string[] {
  if (type === 'comfyui') {
    const info = json as { CheckpointLoaderSimple?: { input?: { required?: { ckpt_name?: unknown[] } } } }
    const list = info.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0]
    return Array.isArray(list) ? list.map(String) : []
  }
  if (!Array.isArray(json)) throw new Error('Invalid SD WebUI model list')
  return json.map((m) => String(m.model_name || m.title || '').trim()).filter(Boolean)
}

export function deliveredFile(path: string, req: LocalImageRequest, event: string): GeneratedImageItem {
  const image = { id: 'img_' + crypto.randomUUID(), path }
  req.delivery.save(image, event)
  return image
}

// AUTOMATIC1111 returns a JSON array of Base64 files. /progress is server-wide
// sampler state, so it cannot identify finished images belonging to this call.
export async function generateSdWebUi(req: LocalImageRequest, baseUrl: string, io: {
  json: LocalJson
  read: (path: string) => Promise<string> | string
  write: (base64: string) => Promise<string> | string
}) {
  const { params, signal } = req
  const dimensions = localDimensions(params)
  const body: Record<string, unknown> = {
    ...dimensions, prompt: params.prompt, negative_prompt: params.negativePrompt || '',
    steps: 24, cfg_scale: 7, send_images: true,
    seed: typeof params.seed === 'number' && Number.isFinite(params.seed) ? Math.floor(params.seed) : -1
  }
  if (params.model && params.model !== 'sd-webui-active-model') {
    body.override_settings = { sd_model_checkpoint: params.model }
  }
  const ref = params.attachments.find((attachment) => !isLocalOnlyAttachment(attachment))
  if (ref) {
    const selection = ref.selection
    const masked = selection?.submissionMode === 'inpaint_mask'
    body.init_images = [await io.read(masked ? ref.path : selection?.extractedPath || ref.path)]
    body.denoising_strength = 0.65
    if (masked && selection.inpaintMaskPath) {
      body.mask = await io.read(selection.inpaintMaskPath)
      body.inpainting_fill = 1
      body.inpaint_full_res = true
    }
  }

  const route = ref ? 'img2img' : 'txt2img'
  const response = await io.json(baseUrl + '/sdapi/v1/' + route, signal, body) as {
    images?: string[]
    info?: string | { index_of_first_image?: number }
  }
  let info = response.info
  if (typeof info === 'string') {
    try { info = JSON.parse(info) } catch { info = undefined }
  }
  // A1111 may prepend a grid before the individual samples.
  const offset = typeof info === 'object' ? info?.index_of_first_image : undefined
  const start = offset && Number.isInteger(offset) && offset > 0 ? offset : 0
  const saved: GeneratedImageItem[] = []
  for (const data of response.images?.slice(start, start + dimensions.batch_size) ?? []) {
    if (data) saved.push(deliveredFile(await io.write(data), req, 'sd_webui.' + route))
  }
  if (saved.length < dimensions.batch_size) {
    throw new Error(`SD WebUI returned ${saved.length}/${dimensions.batch_size} images`)
  }
  return saved
}
