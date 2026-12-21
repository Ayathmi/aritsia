import { afterEach, expect, it, vi } from 'vitest'
import { createAndroidAritsiaBridge } from '../src/core/android-bridge'

const prompt = 'A poster of a lighthouse'
const imageModel = 'gemini-3-pro-image'
const config = {
  enableSystemNotifications: false, dryRunHighRiskTools: false,
  defaultTextProviderId: 'chat', defaultImageProviderId: 'chat', defaultImageModel: 'other-image',
  providers: [
    {
      id: 'chat', name: 'Chat', apiKey: '__ARITSIA_KEYSTORE_ENC__:aks:chat-key',
      useCustomBaseUrl: true, customBaseUrl: 'https://chat.example/v1',
      textApiType: 'chat_completions', imageApiType: 'images'
    },
    {
      id: 'creative', name: 'Creative', apiKey: '__ARITSIA_KEYSTORE_ENC__:aks:image-key',
      useCustomBaseUrl: true, customBaseUrl: 'https://creative.tokenfree.dev',
      enableTextModels: false, textApiType: 'responses', imageApiType: 'gemini'
    }
  ]
}

interface NativeHttpRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

// Stub only native I/O. The text turn must dispatch a real generate_image tool and
// feed its result into the next text request, even if the image gateway refuses it.
function createHost(status: number) {
  const text: NativeHttpRequest[] = []
  const images: NativeHttpRequest[] = []
  const saved: string[] = []
  const files = new Map([['/app/config.json', JSON.stringify(config)]])
  const host: Pick<Window, 'AritsiaNative' | '__aritsiaNativeResolve'> = {
    AritsiaNative: {
      invoke(id, method, json) {
        const params = JSON.parse(json)
        const reply = (value: unknown) => host.__aritsiaNativeResolve!(id, true, JSON.stringify(value))
        switch (method) {
          case 'env.getInfo': return reply({ storageRoot: '/app', generatedDir: '/app/generated', cacheDir: '/app/cache' })
          case 'secrets.decrypt': return reply({ plaintext: params.ciphertext.replace(/^aks:/, '') })
          case 'fs.readText': return reply(files.get(params.path) ?? null)
          case 'fs.writeText':
          case 'fs.appendText': {
            const prefix = method === 'fs.appendText' ? files.get(params.path) ?? '' : ''
            files.set(params.path, prefix + params.content)
            return reply(true)
          }
          case 'workspace.ensureDirectory':
          case 'service.setRunningTasks': return reply(true)
          case 'fs.writeBase64':
            saved.push(params.base64)
            return reply(true)
          case 'python.call': return reply({ ok: true, result: { width: 2, height: 2 } })
          case 'http.streamSse': {
            text.push(params)
            const call = { id: 'make-image', type: 'function', function: { name: 'generate_image', arguments: JSON.stringify({ prompt }) } }
            const choice = text.length === 1
              ? { message: { tool_calls: [call] }, finish_reason: 'tool_calls' }
              : { message: { content: 'Finished.' }, finish_reason: 'stop' }
            return reply({ status: 200, ok: true, isJsonFallback: true, text: JSON.stringify({ choices: [choice] }) })
          }
          case 'http.request': {
            images.push(params)
            // A retry would incorrectly appear to succeed and save an unwanted image.
            if (status === 403 && images.length === 1) {
              return reply({ status, ok: false, text: JSON.stringify({ error: { message: '服务拥挤无法使用' } }) })
            }
            const parts = [{ inlineData: { mimeType: 'image/png', data: 'QUJD' } }]
            return reply({ status: 200, ok: true, text: JSON.stringify({ candidates: [{ content: { parts } }] }) })
          }
          default: throw new Error('Unexpected Android operation ' + method)
        }
      }
    }
  }
  vi.stubGlobal('window', host)
  vi.stubGlobal('fetch', () => { throw new Error('Unexpected network request outside the Android bridge') })
  return { bridge: createAndroidAritsiaBridge(), text, images, saved }
}

afterEach(() => vi.unstubAllGlobals())

it.each([200, 403])('routes Android generate_image to the selected native Gemini relay once (HTTP %i)', async (status) => {
  const { bridge, text, images, saved } = createHost(status)
  const [workspace] = await bridge.workspace.list()
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  const result = await bridge.openai.sendText({
    requestId: 'turn', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
    providerId: 'chat', model: 'text-model', imageProviderId: 'creative', imageModel, controlMode: 'auto_generate',
    history: [{ id: 'user', role: 'user', mode: 'text', createdAt: 1, content: 'Generate a poster' }]
  })
  expect(result).toEqual({ ok: true })
  expect(images).toHaveLength(1)
  expect(images[0]).toMatchObject({
    url: 'https://creative.tokenfree.dev/v1beta/models/gemini-3-pro-image:generateContent',
    method: 'POST', headers: { Authorization: 'Bearer image-key', 'Content-Type': 'application/json' }
  })
  expect(JSON.parse(images[0].body)).toMatchObject({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
  })
  expect(text).toHaveLength(2)
  for (const request of text) {
    expect(request.url).toBe('https://chat.example/v1/chat/completions')
    expect(request.headers.Authorization).toBe('Bearer chat-key')
    expect(request.body).not.toContain('image-key')
  }
  const response = JSON.parse(text[1].body).messages.at(-1)
  expect(response).toMatchObject({ role: 'tool', tool_call_id: 'make-image' })
  expect(JSON.parse(response.content)).toMatchObject(status === 403
    ? { ok: false, error: expect.stringMatching(/403.*服务拥挤无法使用/) }
    : { ok: true, count: 1 })
  expect(saved).toEqual(status === 403 ? [] : ['QUJD'])
})
