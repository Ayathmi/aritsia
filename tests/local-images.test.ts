import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchModelsNative, runImageGenerationNativeWithRetry } from '../src/core/android-openai'
import { createDefaultSettings } from '../src/core/pure-engine'
import { runImageGenerationWithRetry } from '../src/main/openai-service'
import type { ImageGenerationParams, ImageGenEvent } from '../src/shared/types'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'aritsia-local-')) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  rmSync(root, { recursive: true, force: true })
})

class Socket {
  static current: Socket
  static CONNECTING = 0
  readyState = 0
  onopen?: () => void
  onmessage?: (event: { data: unknown }) => void
  close = vi.fn()
  constructor(readonly url: string) {
    Socket.current = this
    queueMicrotask(() => { this.readyState = 1; this.onopen?.() })
  }
  files(prompt_id: string, filename: string, node = '9', type = 'output') {
    const data = { node, prompt_id, output: { images: [{ filename, type }] } }
    this.onmessage!({ data: JSON.stringify({ type: 'executed', data }) })
  }
}

function stubTransport(handle: (url: string, body?: string) => unknown) {
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const response = handle(url, init.body as string)
    return typeof response === 'string' ? new Response(response) : Response.json(response)
  })
  const bridge: Partial<Window> = {
    AritsiaNative: {
      invoke(id, method, encoded) {
        const p = JSON.parse(encoded)
        let result: unknown
        switch (method) {
          case 'http.request':
            result = { ok: true, status: 200, text: JSON.stringify(handle(p.url, p.body)) }
            break
          case 'http.downloadFile':
            writeFileSync(p.destPath, String(handle(p.url)))
            result = { path: p.destPath }
            break
          case 'fs.readBase64': result = readFileSync(p.path).toString('base64'); break
          case 'fs.writeBase64': writeFileSync(p.path, Buffer.from(p.base64, 'base64')); result = true; break
          default: throw new Error('Unexpected call ' + method)
        }
        bridge.__aritsiaNativeResolve!(id, true, JSON.stringify(result))
      }
    }
  }
  vi.stubGlobal('window', bridge)
}

const endpoint = { apiKey: '', useCustomBaseUrl: true, customBaseUrl: 'https://local.example/engine' }

describe.each(['desktop', 'android'])('local image engines on %s', host => {
  const generate = host === 'desktop' ? runImageGenerationWithRetry : runImageGenerationNativeWithRetry
  function setup(imageApiType: 'comfyui' | 'sd_webui') {
    const settings = createDefaultSettings(root)
    settings.providers = [{ ...endpoint, imageApiType, id: 'local', name: 'Local', textApiType: 'responses', models: [] }]
    const controller = new AbortController()
    const events: ImageGenEvent[] = []
    const params: ImageGenerationParams = {
      model: 'my-checkpoint', prompt: 'draw', n: 2, size: '640x480', attachments: [], quality: 'auto', background: 'auto'
    }
    const request = {
      params, settings, signal: controller.signal, generatedDir: root,
      sessionId: 's', itemId: 'i', requestId: 'r', emit: (e: ImageGenEvent) => { events.push(e) }
    }
    return { request, controller, events }
  }

  it('uses executed files from our SaveImage node only and merges history without duplicates', async () => {
    vi.useFakeTimers()
    const { request, events } = setup('comfyui')
    const seen: string[] = []
    stubTransport((url, body) => {
      const route = new URL(url)
      if (route.pathname.endsWith('/prompt')) {
        const ws = Socket.current
        const client = JSON.parse(body!).client_id
        expect(ws.url).toBe('wss://local.example/engine/ws?clientId=' + client)
        ws.onmessage!({ data: new Uint8Array([1, 2]) })
        ws.files('other', 'unrelated.png')
        ws.files('mine', 'other-node.png', '3')
        ws.files('mine', 'temp.png', '9', 'temp')
        ws.files('mine', 'first.png')
        return { prompt_id: 'mine' }
      }
      if (route.pathname.endsWith('/history/mine')) {
        return { mine: { outputs: { '9': { images: [{ filename: 'first.png' }, { filename: 'second.png' }] } } } }
      }
      seen.push(route.searchParams.get('filename')!)
      return 'file'
    })
    // The fake clock controls polling. Real asynchronous disk writes complete
    // independently, so wait for the persisted frame before advancing history.
    const firstImage = new Promise<void>(resolve => {
      request.emit = event => {
        events.push(event)
        if (event.type === 'partial_image') resolve()
      }
    })
    const task = generate(request)
    await Promise.race([firstImage, task])
    expect(events.at(-1)?.images?.[0].receipt).toMatchObject({ event: 'comfyui.executed', stage: 'final', index: 1 })
    await vi.advanceTimersByTimeAsync(1200)
    expect((await task).map(image => image.receipt?.event)).toEqual(['comfyui.executed', 'comfyui.history'])
    expect(seen).toEqual(['first.png', 'second.png'])
    expect(Socket.current.close).toHaveBeenCalledOnce()
  })

  it('retains an executed image when interrupted before the next output', async () => {
    const { request, controller, events } = setup('comfyui')
    stubTransport(url => {
      if (!url.endsWith('/prompt')) return 'file'
      Socket.current.files('mine', 'first.png')
      return { prompt_id: 'mine' }
    })
    request.emit = event => {
      events.push(event)
      if (event.type === 'partial_image') controller.abort()
    }
    await expect(generate(request)).rejects.toMatchObject({
      name: 'AbortError', images: [{ receipt: { event: 'comfyui.executed', outcome: 'aborted' } }]
    })
    expect(readFileSync(events.at(-1)!.imagePath!, 'utf8')).toBe('file')
    expect(Socket.current.close).toHaveBeenCalledOnce()
  })

  it('still retrieves later files from history when a batch download fails and sockets are blocked', async () => {
    vi.useFakeTimers()
    const { request, events } = setup('comfyui')
    request.params.model = 'comfyui-default-checkpoint'
    stubTransport(url => {
      if (url.endsWith('/CheckpointLoaderSimple')) return {
        CheckpointLoaderSimple: { input: { required: { ckpt_name: [['test-model']] } } }
      }
      if (url.endsWith('/prompt')) return { prompt_id: 'mine' }
      if (url.endsWith('/history/mine')) return {
        mine: { outputs: { '9': { images: [{ filename: 'gone.png' }, { filename: 'ok.png' }] } } }
      }
      if (url.includes('gone.png')) throw new Error('No such file')
      return 'remaining image'
    })
    vi.stubGlobal('WebSocket', undefined)
    const task = expect(generate(request)).rejects.toMatchObject({
      message: 'No such file',
      images: [{ receipt: { event: 'comfyui.history', outcome: 'failed' } }]
    })
    await vi.advanceTimersByTimeAsync(1200)
    await task
    expect(readFileSync(events.at(-1)!.imagePath!, 'utf8')).toBe('remaining image')
  })

  it('saves each SD WebUI Base64 sample, omitting the optional batch grid', async () => {
    const { request } = setup('sd_webui')
    const calls: string[] = []
    stubTransport((url, body) => {
      calls.push(url)
      expect(JSON.parse(body!)).toMatchObject({ send_images: true, width: 640, height: 480, batch_size: 2 })
      return { images: ['Z3JpZA==', 'YQ==', 'data:image/png;base64,Yg=='], info: '{"index_of_first_image":1}' }
    })
    const images = await generate(request)
    expect(calls).toEqual([endpoint.customBaseUrl + '/sdapi/v1/txt2img'])
    expect(images.map(image => readFileSync(image.path, 'utf8'))).toEqual(['a', 'b'])
    expect(images[1].receipt).toMatchObject({ event: 'sd_webui.txt2img', index: 2, stage: 'final' })
  })

  it('sends a selection mask and retains partial SD WebUI results without retrying the request', async () => {
    const { request } = setup('sd_webui')
    const path = join(root, 'ref.png')
    const mask = join(root, 'mask.png')
    writeFileSync(path, 'a')
    writeFileSync(mask, 'b')
    request.params.attachments.push({
      id: 'ref', name: 'selection', kind: 'selection', path, sourcePath: path, mimeType: 'image/png',
      selection: {
        extractedPath: 'wrong-path', inpaintMaskPath: mask, submissionMode: 'inpaint_mask',
        width: 1, height: 1, sourceWidth: 2, sourceHeight: 2,
        bbox: { left: 0, right: 1, top: 0, bottom: 1, width: 1, height: 1 }
      }
    })
    const calls: string[] = []
    stubTransport((url, body) => {
      calls.push(url)
      expect(JSON.parse(body!)).toMatchObject({ init_images: ['YQ=='], mask: 'Yg==' })
      return { images: ['YQ=='] }
    })
    await expect(generate(request)).rejects.toMatchObject({
      images: [{ receipt: { event: 'sd_webui.img2img', outcome: 'failed' } }]
    })
    expect(calls).toEqual([endpoint.customBaseUrl + '/sdapi/v1/img2img'])
  })
})

it('lists native Android checkpoints using the configured local protocol without an API key', async () => {
  const urls: string[] = []
  stubTransport(url => {
    urls.push(url)
    return url.endsWith('/sd-models') ? [{ title: 'A' }] :
      { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['B']] } } } }
  })
  expect((await fetchModelsNative({ ...endpoint, imageApiType: 'sd_webui' })).imageModels).toEqual(['A'])
  expect((await fetchModelsNative({ ...endpoint, imageApiType: 'comfyui' })).imageModels).toEqual(['B'])
  expect(urls).toEqual([endpoint.customBaseUrl + '/sdapi/v1/sd-models', endpoint.customBaseUrl + '/object_info/CheckpointLoaderSimple'])
})
