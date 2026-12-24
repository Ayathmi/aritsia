import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { runImageGenerationWithRetry } from '../src/main/openai-service'
import { runImageGenerationNativeWithRetry } from '../src/core/android-openai'
import { createDefaultSettings } from '../src/core/pure-engine'
import { buildGeneratedImageContext, incompleteImageResult } from '../src/core/generated-image-tools'
import { InterruptedImages, toolImages } from '../src/core/image-delivery'
import { runTextTurn } from '../src/core/text-turn'
import type { ImageApiType, ImageGenEvent, ProviderConfig, TextStreamEvent } from '../src/shared/types'

const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgSDnxHwADwAIsn7GFYgAAAABJRU5ErkJggg=='
const preview = { type: 'image_generation.partial_image', partial_image_index: 0, b64_json: base64 }
const final = { type: 'image_generation.completed', b64_json: base64 }
const call = { type: 'image_generation_call', id: 'ig123', result: base64 }
const dirs: string[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

type Reply = { json?: object; frames?: unknown[]; fail?: boolean; status?: number }
type Host = 'desktop' | 'android'
function setup(host: Host, api: ImageApiType, replies: Reply[], mode?: ProviderConfig['imageDelivery'], safeRetryOnly = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-delivery-'))
  dirs.push(dir)
  const controller = new AbortController()
  const settings = createDefaultSettings(dir)
  settings.providers = [{
    id: 'relay', name: 'test', imageApiType: api, apiKey: 'secret-test', textApiType: 'responses',
    models: [], useCustomBaseUrl: true, customBaseUrl: 'https://example.org/v1', imageDelivery: mode
  }]
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  const events: ImageGenEvent[] = []
  const next = (url: string, body: Record<string, unknown>): Reply => {
    requests.push({ url, body })
    return replies.shift() || { status: 403, json: { message: 'Unexpected request' } }
  }
  if (host === 'desktop') {
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      const { frames, fail, json, status } = next(url, typeof init.body === 'string' ? JSON.parse(init.body) :
        Object.fromEntries((init.body as FormData).entries()))
      if (json) return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } })
      const parts = frames!.map((frame) => new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\r\n\r\n'))
      const stream = new ReadableStream<Uint8Array>({
        pull(c) {
          if (parts.length) c.enqueue(parts.shift()!)
          else if (fail) c.error(new TypeError('socket timed out'))
          else c.close()
        }
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    })
  } else {
    const win = {
      __aritsiaNativeResolve: undefined as Window['__aritsiaNativeResolve'],
      __aritsiaNativeEvent: undefined as Window['__aritsiaNativeEvent'],
      AritsiaNative: {
        invoke(id: string, method: string, encoded: string) {
          const data = JSON.parse(encoded)
          const reply = (value: unknown) => win.__aritsiaNativeResolve!(id, true, JSON.stringify(value))
          if (method === 'fs.exists') return reply(true)
          if (method === 'fs.readBase64') return reply(base64)
          if (method === 'fs.writeBase64') {
            fs.writeFileSync(data.path, Buffer.from(data.base64, 'base64'))
            queueMicrotask(() => reply(true))
            return
          }
          if (method === 'http.abort') return reply(true)
          if (!['http.request', 'http.streamSse'].includes(method)) throw new Error(method)
          const { frames, fail, json, status = 200 } = next(data.url, data.multipart?.fields || JSON.parse(data.body))
          if (json && method === 'http.streamSse' && status >= 400) {
            return reply({ status, ok: false, errorText: JSON.stringify(json) })
          }
          if (json) return reply({ status, ok: status === 200, isJsonFallback: true, text: JSON.stringify(json) })
          if (method !== 'http.streamSse') throw new Error('Missing stream request')
          for (const frame of frames!) {
            win.__aritsiaNativeEvent!('http:sse', JSON.stringify({ requestId: data.requestId, data: JSON.stringify(frame) }))
          }
          reply(fail ? { status: 0, ok: false, errorText: 'socket timed out' } : { status, ok: true })
        }
      }
    }
    vi.stubGlobal('window', win)
  }
  const run = host === 'android' ? runImageGenerationNativeWithRetry : runImageGenerationWithRetry
  const generate = (model = 'gpt-image-1', n = 1, edit = false) => {
    const ref = path.join(dir, 'source.png')
    if (edit) fs.writeFileSync(ref, Buffer.from(base64, 'base64'))
    return run({
      safeRetryOnly,
      requestId: 'req1', sessionId: 'session', itemId: 'item', settings, providerId: 'relay',
      generatedDir: dir, signal: controller.signal, emit: (ev) => events.push(ev),
      params: { model, prompt: 'landscape', quality: 'auto', size: 'auto', background: 'auto', n,
        attachments: edit ? [{ name: 'source.png', kind: 'image', mimeType: 'image/png', path: ref, sourcePath: ref, id: 'source' }] : [] }
    })
  }
  return { generate, requests, controller, events, settings }
}

describe.each<Host>(['desktop', 'android'])('image delivery on %s', (host) => {
  it('retains Gemini images received alongside an HTTP 503 without generating them again', async () => {
    const { generate, requests } = setup(host, 'gemini', [{
      status: 503, json: {
        candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: base64 } }] } }],
        error: { message: 'only one completed' }
      }
    }], 'json', true)
    const { images, problem } = await toolImages(generate('gemini-3-pro-image', 2))
    expect(problem).toBeInstanceOf(InterruptedImages)
    expect(requests).toHaveLength(1)
    expect(images).toHaveLength(1)
    expect(images[0].receipt?.outcome).toBe('failed')
  })
  it.each([429, 503])('retries a rejected task image request with HTTP %i', async (status) => {
    const { generate, requests, events } = setup(host, 'images', [
      { json: { error: { message: 'busy' } }, status }, { json: { data: [final] } }
    ], 'json', true)
    const images = await generate()
    expect(requests).toHaveLength(2)
    expect(events.filter(ev => ev.type === 'retry')).toHaveLength(1)
    expect(images[0].receipt?.attempt).toBe(2)
  })

  it.each([
    { name: 'HTTP 500', reply: { status: 500, json: { error: { message: 'server error' } } } },
    { name: 'timeout without an HTTP response', reply: { frames: [], fail: true } },
    { name: '503 with a delivered image', reply: { status: 503, json: { data: [final], error: { message: 'busy' } } } },
    { name: 'a preview followed by a disconnect', reply: { frames: [preview], fail: true } }
  ])('does not replay a task after $name', async ({ reply }) => {
    const { generate, requests, events } = setup(host, 'images', [reply], 'stream', true)
    await expect(generate()).rejects.toThrow()
    expect(requests).toHaveLength(1)
    expect(events.some(ev => ev.type === 'retry')).toBe(false)
  })

  it.each(['images', 'responses'] as const)('accepts ordinary base64 JSON on %s even when streaming requested', async (api) => {
    const { generate, requests } = setup(host, api, [{ json: api === 'images' ? { data: [final] } : { output: [call] } }])
    const images = await generate()
    expect(requests[0].body.stream).toBe(true)
    expect(requests[0].body).not.toHaveProperty('response_format')
    expect(images).toHaveLength(1)
    expect(fs.readFileSync(images[0].path).toString('base64')).toEqual(base64)
  })
  it('buffers a JSON Responses call without stream-only options', async () => {
    const { generate, requests } = setup(host, 'responses', [{ json: { output: [call] } }], 'json')
    await generate()
    expect(requests[0].body.stream).toBe(false)
    expect(JSON.stringify(requests[0].body)).not.toContain('partial_images')
  })
  it('requests base64 on compatible legacy models', async () => {
    const { generate, requests } = setup(host, 'images', [{ json: { data: [final] } }])
    await generate('dall-e-3')
    expect(requests[0].body.response_format).toBe('b64_json')
    expect(requests[0].body.stream).toBeUndefined()
  })
  it('handles multipart edits with previews, publishing only the finished image on success', async () => {
    const { generate, requests, events } = setup(host, 'images', [{ frames: [preview, { ...final, type: 'image_edit.completed' }] }])
    const images = await generate('gpt-image-1', 1, true)
    expect(requests[0].url).toMatch(/images\/edits$/)
    expect(requests[0].body.stream).toBe('true')
    expect(events.some((e) => e.images?.[0].receipt?.stage === 'preview')).toBe(true)
    expect(images).toHaveLength(1)
    expect(images[0].receipt).toMatchObject({ stage: 'final', event: 'image_edit.completed' })
  })
  it('deduplicates Responses output_item.done repeated in response.completed', async () => {
    const { generate } = setup(host, 'responses', [{ frames: [
      { type: 'response.output_item.done', item: call },
      { type: 'response.completed', response: { output: [call, { ...call, id: 'ig2' }] } }
    ] }])
    const images = await generate()
    expect(images).toHaveLength(2)
    expect(images.map((i) => i.receipt?.event)).toEqual(['response.output_item.done', 'response.completed'])
  })
  it('retains finished and preview files when a multi-image response times out, without replaying it', async () => {
    const { generate, requests } = setup(host, 'images', [{ frames: [preview, final], fail: true }])
    const { images, problem } = await toolImages(generate('gpt-image-1', 2))
    expect(problem).toBeInstanceOf(InterruptedImages)
    expect(requests).toHaveLength(1)
    expect(images.map((item) => item.receipt?.stage)).toEqual(['preview', 'final'])
    expect(images.every((item) => fs.existsSync(item.path))).toBe(true)
    const result = incompleteImageResult(images, problem!)
    expect(result.payload.images[1].received).toMatchObject({ event: final.type, outcome: 'failed', attempt: 1 })
    const context = buildGeneratedImageContext({ id: 'i', role: 'image_result', mode: 'image', createdAt: 0, content: '', images })
    expect(context).toContain(images[1].id)
    expect(context).toContain('preview')
    expect(context).not.toContain(images[1].path)
  })
  it('retains preview frames across an automatic retry', async () => {
    const { generate, requests } = setup(host, 'images', [{ frames: [preview], fail: true }, { frames: [final] }])
    const images = await generate()
    expect(requests).toHaveLength(2)
    expect(images[0].receipt).toMatchObject({ stage: 'final', attempt: 2 })
    expect(images[1].receipt).toMatchObject({ stage: 'preview', attempt: 1, outcome: 'retry' })
  })
  it('handles Ark per-image SSE successes separately from an unsuccessful sibling', async () => {
    const { generate, requests } = setup(host, 'volcengine', [{ frames: [
      { type: 'image_generation.partial_succeeded', image_index: 0, b64_json: base64 },
      { type: 'image_generation.partial_failed', error: { message: 'filtered' } },
      { type: 'image_generation.completed', usage: { generated_images: 1 } }
    ] }])
    const { images, problem } = await toolImages(generate('doubao-seedream-4-0'))
    expect(requests[0].body).toMatchObject({ stream: true, response_format: 'b64_json' })
    expect(requests).toHaveLength(1)
    expect(images[0].receipt?.stage).toBe('final')
    expect(problem?.message).toContain('filtered')
  })
  it('retains a complete image in an HTTP gateway error body', async () => {
    const { generate, requests } = setup(host, 'images', [{ status: 504,
      json: { error: { message: 'partial success' }, data: [{ b64_json: base64 }] } }], 'json')
    const { problem, images } = await toolImages(generate())
    expect(problem?.message).toContain('partial success')
    expect(images[0].receipt).toMatchObject({ event: 'images.http_504', outcome: 'failed' })
    expect(requests).toHaveLength(1)
  })
  it('stops after a user abort and keeps an already written preview', async () => {
    const { generate, requests, controller, events } = setup(host, 'images', [{ frames: [preview] }])
    const record = events.push.bind(events)
    events.push = (...frames) => {
      if (frames[0].imagePath) controller.abort()
      return record(...frames)
    }
    const { images, problem } = await toolImages(generate())
    expect(requests).toHaveLength(1)
    expect(problem?.name).toBe('AbortError')
    expect(images[0].receipt).toMatchObject({ stage: 'preview', outcome: 'aborted', index: 1 })
    expect(fs.existsSync(images[0].path)).toBe(true)
  })
  it('sends OpenRouter references via the JSON image endpoint and lets the gateway set partial_images', async () => {
    const { settings, generate, requests } = setup(host, 'images', [{ frames: [final] }])
    settings.providers[0].customBaseUrl = 'https://openrouter.ai/api/v1'
    await generate('openai/gpt-image-2', 1, true)
    expect(requests[0].url).toBe('https://openrouter.ai/api/v1/images/generations')
    expect(requests[0].body).toMatchObject({
      response_format: 'b64_json', stream: true,
      input_references: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + base64 } }]
    })
    expect(requests[0].body).not.toHaveProperty('partial_images')
  })
  it('reads Wan 2.6 interleaved image URLs without duplicating cumulative frames', async () => {
    const image = 'data:image/png;base64,' + base64
    const { generate, requests } = setup(host, 'bailian', [{ frames: [
      { output: { choices: [{ message: { content: [{ image }] } }] } },
      { output: { choices: [{ finish_reason: 'stop', message: { content: [{ text: 'done' }] } }] } }
    ] }])
    const images = await generate('wan2.6-image')
    expect(images[0].receipt?.event).toBe('bailian.stream')
    expect(requests[0].body.parameters).toMatchObject({ enable_interleave: true, stream: true, max_images: 1 })
  })
  it('uses SCNet Qwen 2.0 messages and reads string results', async () => {
    const { generate, requests } = setup(host, 'scnet', [{ json: { output: { results: ['data:image/png;base64,' + base64] } } }])
    const images = await generate('Qwen-Image-2.0')
    expect(images).toHaveLength(1)
    expect(requests[0].body.input).toEqual({ messages: [{ role: 'user', content: [{ text: 'landscape' }] }] })
  })
  it('handles streamed Gemini candidates across frames', async () => {
    const part = { inlineData: { mimeType: 'image/png', data: base64 } }
    const { generate, requests } = setup(host, 'gemini', [{ frames: [
      { candidates: [{ index: 0, content: { parts: [part] } }] },
      { candidates: [{ index: 0, finishReason: 'STOP', content: { parts: [part] } }] }
    ] }], 'stream')
    const result = await generate('gemini-3-pro-image')
    expect(requests[0].url).toContain(':streamGenerateContent?alt=sse')
    expect(result).toHaveLength(2)
  })
})

it('retains an inline Responses result if the text stream fails before completion', async () => {
  const emit = vi.fn<(value: TextStreamEvent) => void>()
  const request = vi.fn(async (_body, _id, consume) => {
    consume({ data: JSON.stringify({ type: 'response.output_item.done', item: call }) })
    throw new TypeError('socket timed out')
  })
  await expect(runTextTurn({
    protocol: 'responses', model: 'test', requestId: 'turn', sessionId: 'session', itemId: 'item',
    initialInput: [], tools: [], requestFields: {},
    signal: new AbortController().signal, emit, request, saveInlineImage: () => '/output.png'
  })).rejects.toThrow('timed out')
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'inline_image', imageReceipt: expect.objectContaining({ outcome: 'failed' }) }))
  expect(request).toHaveBeenCalledTimes(1)
})

it('retains the inline preview on an explicit response.failed event', async () => {
  const emit = vi.fn()
  await expect(runTextTurn({
    protocol: 'responses', model: 'test', requestId: 'turn', sessionId: 'session', itemId: 'item',
    initialInput: [], tools: [], requestFields: {}, signal: new AbortController().signal, emit,
    saveInlineImage: () => '/preview.png',
    request: async (_body, _id, consume) => {
      consume({ data: JSON.stringify({ type: 'response.image_generation_call.partial_image', partial_image_b64: base64 }) })
      consume({ data: JSON.stringify({ type: 'response.failed', response: { status: 'failed', error: { message: 'stopped' } } }) })
      return undefined
    }
  })).rejects.toThrow('stopped')
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'inline_image',
    imageReceipt: expect.objectContaining({ stage: 'preview', outcome: 'failed' }) }))
})
