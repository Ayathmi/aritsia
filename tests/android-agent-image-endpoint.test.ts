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
function createHost(status: number, spawnChild: false | 'instant' | 'continuable' = false, layer_mode?: 'svg' | 'raster', timeout = false) {
  const text: NativeHttpRequest[] = []
  const images: NativeHttpRequest[] = []
  const saved: string[] = []
  const taskCounts: number[] = []
  const files = new Map([['/app/config.json', JSON.stringify(config)]])
  if (timeout) files.set('/app/config.json', JSON.stringify({
    ...config, providers: [config.providers[0], { ...config.providers[1], imageApiType: 'images' }]
  }))
  const host: Pick<Window, 'AritsiaNative' | '__aritsiaNativeResolve' | '__aritsiaNativeEvent'> = {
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
          case 'workspace.ensureDirectory': return reply(true)
          case 'service.setRunningTasks':
            taskCounts.push(params.count)
            return reply(true)
          case 'fs.writeBase64':
            saved.push(params.base64)
            return reply(true)
          case 'python.call': return reply({ ok: true, result: { width: 2, height: 2 } })
          case 'http.streamSse': {
            if (timeout && params.imageProtocol === 'images') {
              images.push(params)
              host.__aritsiaNativeEvent!('http:sse', JSON.stringify({
                requestId: params.requestId, data: JSON.stringify({ type: 'image_generation.completed', b64_json: 'QUJD' })
              }))
              return reply({ status: 0, ok: false, errorText: 'socket timed out' })
            }
            text.push(params)
            const call = spawnChild && text.length === 1
              ? { id: 'spawn', type: 'function', function: { name: 'spawn_subagent', arguments: JSON.stringify({ task: prompt, mode: spawnChild }) } }
              : { id: 'make-image', type: 'function', function: { name: 'generate_image', arguments: JSON.stringify({ prompt, layer_mode }) } }
            const choice = text.length <= (spawnChild ? 2 : 1)
              ? { message: { tool_calls: [call] }, finish_reason: 'tool_calls' }
              : { message: { content: 'Finished.' }, finish_reason: 'stop' }
            return reply({ status: 200, ok: true, isJsonFallback: true, text: JSON.stringify({ choices: [choice] }) })
          }
          case 'http.request': {
            images.push(params)
            // The second request should happen only for transient errors.
            if (status !== 200 && images.length === 1) {
              const message = status === 503 ? '服务拥挤无法使用 image-key' : '服务拥挤无法使用'
              return reply({ status, ok: false, text: JSON.stringify({ error: { message } }) })
            }
            const parts = [{ inlineData: { mimeType: 'image/png', data: 'QUJD' } }]
            if (layer_mode === 'svg') parts.unshift({ inlineData: { mimeType: 'image/svg+xml', data: 'PHN2Zy8+' } })
            return reply({ status: 200, ok: true, text: JSON.stringify({ candidates: [{ content: { parts } }] }) })
          }
          default: throw new Error('Unexpected Android operation ' + method)
        }
      }
    }
  }
  vi.stubGlobal('window', host)
  vi.stubGlobal('fetch', () => { throw new Error('Unexpected network request outside the Android bridge') })
  return { bridge: createAndroidAritsiaBridge(), text, images, saved, files, taskCounts }
}

afterEach(() => vi.unstubAllGlobals())

it('forwards an Android Agent SVG request and returns one preview ID for both files', async () => {
  const { bridge, text, images, saved } = createHost(200, false, 'svg')
  const [workspace] = await bridge.workspace.list()
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  const result = await bridge.openai.sendText({
    requestId: 'svg', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
    providerId: 'chat', model: 'text-model', imageProviderId: 'creative', imageModel: 'gemini-nano-banana-3',
    imageDefaults: { size: 'auto', quality: 'auto', background: 'auto', n: 1, geminiLayerMode: 'raster' },
    controlMode: 'auto_generate',
    history: [{ id: 'user', role: 'user', mode: 'text', createdAt: 1, content: 'Generate an editable poster' }]
  })
  expect(result).toEqual({ ok: true })
  expect(images).toHaveLength(1)
  expect(JSON.parse(images[0].body).generationConfig.imageConfig.task).toBe('SVG_LAYERING')
  expect(saved.sort()).toEqual(['PHN2Zy8+', 'QUJD'])
  const response = JSON.parse(text[1].body).messages.at(-1)
  expect(JSON.parse(response.content)).toMatchObject({ ok: true, count: 1, images: [{ layered_svg: true }] })
  expect(response.content).not.toContain('/app/')
})

it.each([200, 403, 503])('routes Android generate_image to the selected native Gemini relay (HTTP %i)', async (status) => {
  const { bridge, text, images, saved } = createHost(status)
  const [workspace] = await bridge.workspace.list()
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  const retry = vi.fn()
  const detach = bridge.openai.onTextEvent((event) => {
    if (event.type === 'retry') retry(event)
  })
  const result = await bridge.openai.sendText({
    requestId: 'turn', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
    providerId: 'chat', model: 'text-model', imageProviderId: 'creative', imageModel, controlMode: 'auto_generate',
    history: [{ id: 'user', role: 'user', mode: 'text', createdAt: 1, content: 'Generate a poster' }]
  })
  detach()
  expect(result).toEqual({ ok: true })
  expect(images).toHaveLength(status === 503 ? 2 : 1)
  const audit = await bridge.security.listNetworkAudit()
  const calls = audit.filter((row) => row.kind === 'image').reverse()
  expect(calls).toHaveLength(images.length)
  expect(calls[0]).toMatchObject({
    method: 'POST', statusCode: status, attempt: 1, requestBody: expect.stringContaining(prompt),
    status: status === 200 ? 'ok' : 'error'
  })
  if (status !== 200) expect(calls[0].error).toContain('服务拥挤无法使用')
  if (status === 503) expect(calls[1]).toMatchObject({ status: 'ok', attempt: 2 })
  expect(audit.filter((row) => row.kind === 'text')).toHaveLength(2)
  expect(JSON.stringify(audit)).not.toContain('image-key')
  expect(retry).toHaveBeenCalledTimes(status === 503 ? 1 : 0)
  if (status === 503) expect(retry).toHaveBeenCalledWith(expect.objectContaining({
    itemId: 'reply', requestId: 'turn', retryAttempt: 1, retryLimit: 5, error: '503: 服务拥挤无法使用 [REDACTED]'
  }))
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

it('blocks an instant Android child attempting to spend the parent image budget', async () => {
  const { bridge, text, images } = createHost(200, 'instant')
  const [workspace] = await bridge.workspace.list()
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  const result = await bridge.openai.sendText({
    requestId: 'parent', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
    providerId: 'chat', model: 'text-model', imageProviderId: 'creative', imageModel, controlMode: 'assisted_review',
    history: [{ id: 'user', role: 'user', mode: 'text', createdAt: 1, content: 'Inspect the poster brief' }]
  })
  expect(result).toEqual({ ok: true })
  expect(images).toHaveLength(0)
  expect(JSON.parse(text[1].body).tools).not.toContainEqual(expect.objectContaining({
    function: expect.objectContaining({ name: 'generate_image' })
  }))
  expect(JSON.parse(JSON.parse(text[2].body).messages.at(-1).content)).toMatchObject({ ok: false })
})

it('shares the selected image provider with a child but keeps child tools and images on the child timeline', async () => {
  const { bridge, text, images, taskCounts } = createHost(200, 'continuable')
  const [workspace] = await bridge.workspace.list()
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  const generatedBy: (string | undefined)[] = []
  const detach = bridge.openai.onTextEvent((ev) => {
    if (ev.type === 'agent_image_generated') generatedBy.push(ev.agentId)
  })
  const result = await bridge.openai.sendText({
    requestId: 'parent', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
    providerId: 'chat', model: 'text-model', imageProviderId: 'creative', imageModel, controlMode: 'auto_generate',
    history: [{ id: 'user', role: 'user', mode: 'text', createdAt: 1, content: 'Delegate a poster' }]
  })
  detach()
  expect(result).toEqual({ ok: true })
  expect(images).toHaveLength(1)
  expect(images[0].headers.Authorization).toBe('Bearer image-key')
  expect(text).toHaveLength(4)
  const [updated] = await bridge.session.list()
  const child = updated.subAgents![0]
  expect(child.status).toBe('completed')
  expect(child.items.at(-1)?.images).toHaveLength(1)
  expect(generatedBy).toEqual([child.id])
  const reply = JSON.parse(text[3].body).messages.at(-1)
  expect(reply.tool_call_id).toBe('spawn')
  expect(JSON.parse(reply.content)).toMatchObject({ ok: true, subagent_id: child.id, reply: 'Finished.' })
  expect(taskCounts).toEqual([1, 0])
})

it('commits queued settings patches in order and reopens the session with the saved defaults', async () => {
  const { bridge, files } = createHost(200)
  const [workspace] = await bridge.workspace.list()
  await Promise.all([
    bridge.settings.update({ defaultImageProviderId: 'creative', defaultImageModel: imageModel }),
    bridge.settings.update({ defaultTextModel: 'my-chat-model' })
  ])
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  expect(JSON.parse(files.get('/app/config.json')!).providers[1].apiKey).toBe(config.providers[1].apiKey)
  const reopened = createAndroidAritsiaBridge()
  expect((await reopened.settings.get()).providers[1].apiKey).toBe('image-key')
  expect(await reopened.session.list()).toMatchObject([{
    id: session.id, selectedTextModel: 'my-chat-model', selectedImageProviderId: 'creative',
    selectedImageModel: imageModel
  }])
})

it.each([200, 403])('closes the foreground task and records a network audit for direct image requests (HTTP %i)', async (status) => {
  const { bridge, taskCounts } = createHost(status)
  const [workspace] = await bridge.workspace.list()
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  const events: string[] = []
  const detach = bridge.openai.onImageEvent((event) => events.push(event.type))
  const result = await bridge.openai.generateImage({
    requestId: 'direct', sessionId: session.id, workspaceId: workspace.id, itemId: 'img',
    providerId: 'creative',
    params: { model: imageModel, prompt, size: 'auto', quality: 'auto', background: 'auto', n: 1, attachments: [] }
  })
  detach()
  expect(result.ok).toBe(status === 200)
  expect(events.at(-1)).toBe(status === 200 ? 'done' : 'error')
  expect(taskCounts).toEqual([1, 0])
  expect(await bridge.security.listNetworkAudit()).toMatchObject([{
    kind: 'image', providerName: 'Creative', endpointHost: 'creative.tokenfree.dev', status: status === 200 ? 'ok' : 'error'
  }])
})

it('passes a saved image ID and its delivery event to the next Agent request after a timeout', async () => {
  const { bridge, text, images, saved } = createHost(200, false, undefined, true)
  const [workspace] = await bridge.workspace.list()
  const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
  const received = vi.fn()
  const detach = bridge.openai.onTextEvent((event) => {
    if (event.type === 'agent_image_generated') received(event.generatedResult)
  })
  const result = await bridge.openai.sendText({
    requestId: 'img-timeout', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
    providerId: 'chat', model: 'text-model', imageProviderId: 'creative', imageModel: 'gpt-image-1',
    imageDefaults: { size: 'auto', quality: 'auto', background: 'auto', n: 2 },
    controlMode: 'auto_generate',
    history: [{ id: 'user', role: 'user', mode: 'text', createdAt: 1, content: 'Generate two posters' }]
  })
  detach()
  expect(result).toEqual({ ok: true })
  expect(images).toHaveLength(1)
  expect(saved).toEqual(['QUJD'])
  expect(received).toHaveBeenCalledTimes(1)
  const payload = JSON.parse(JSON.parse(text[1].body).messages.at(-1).content)
  expect(payload).toMatchObject({
    ok: false, partial: true, images: [{ image_id: received.mock.calls[0][0].images[0].id,
      received: { stage: 'final', event: 'image_generation.completed', outcome: 'failed' } }]
  })
  expect(JSON.stringify(payload)).not.toContain('/app/')
})
