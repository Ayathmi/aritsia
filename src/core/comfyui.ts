import type { GeneratedImageItem } from '@shared/types'
import { deliveredFile, localCheckpoints, localDimensions, type LocalImageRequest, type LocalJson } from './local-images'
import { sleepAbortable } from './pure-engine'

const outputNode = '9'
interface Output {
  images?: { filename: string; subfolder?: string; type?: string }[]
}
interface History {
  outputs?: Record<string, Output>
  status?: { status_str: string; completed?: boolean; messages?: [string, { exception_message?: string }][] }
}
interface Update {
  promptId?: string
  output?: Output
  error?: unknown
  history?: boolean
}

function comfyGraph({ params }: LocalImageRequest, checkpoint: string) {
  const seed = typeof params.seed === 'number' && Number.isFinite(params.seed)
    ? Math.max(0, Math.floor(params.seed)) : Math.floor(Math.random() * 2_147_483_647)
  return {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed, steps: 24, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1,
        model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0]
      }
    },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '5': { class_type: 'EmptyLatentImage', inputs: localDimensions(params) },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: params.prompt, clip: ['4', 1] } },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: { text: params.negativePrompt || 'lowres, blurry, watermark, extra fingers, deformed', clip: ['4', 1] }
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    [outputNode]: { class_type: 'SaveImage', inputs: { filename_prefix: 'Aritsia', images: ['8', 0] } }
  }
}

async function watchComfyUi(baseUrl: string, clientId: string, signal: AbortSignal, push: (event: Update) => void) {
  const url = new URL(baseUrl + '/ws')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('clientId', clientId)
  let socket: WebSocket
  try {
    socket = new WebSocket(url.href)
  } catch {
    // Some WebViews prohibit direct WebSocket connections. /history uses native HTTP.
    return
  }
  socket.onmessage = ({ data: raw }) => {
    // Binary latent previews have no reliable prompt identity or final image semantics.
    if (typeof raw !== 'string') return
    let event
    try { event = JSON.parse(raw) } catch { return }
    const data = event?.data
    if (!data?.prompt_id) return
    if (event.type === 'executed' && String(data.node) === outputNode) {
      push({ promptId: data.prompt_id, output: data.output })
    } else if (event.type === 'execution_error' || event.type === 'execution_interrupted') {
      push({ promptId: data.prompt_id, error: new Error(data.exception_message || 'ComfyUI ' + event.type) })
    }
  }
  // A cached workflow may finish before a late WebSocket handshake.
  if (socket.readyState === WebSocket.CONNECTING) {
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        socket.onopen = socket.onerror = null
        resolve()
      }
      const timer = setTimeout(done, 1200)
      socket.onopen = socket.onerror = done
      signal.addEventListener('abort', done, { once: true })
    })
  }
  return socket
}

async function pollHistory(url: string, promptId: string, signal: AbortSignal, json: LocalJson): Promise<Update> {
  for (;;) {
    await sleepAbortable(1200, signal)
    const entry = (await json(url, signal) as Record<string, History>)[promptId]
    if (!entry) continue
    const status = entry.status
    const failed = status?.status_str === 'error'
    if (!failed && (status?.completed === false || !entry.outputs)) continue
    const cause = status?.messages?.find(([type]) => type === 'execution_error')?.[1].exception_message
    return {
      history: true, output: entry.outputs?.[outputNode],
      error: failed ? new Error(cause || 'ComfyUI execution failed') : undefined
    }
  }
}

export async function generateComfyUi(req: LocalImageRequest, baseUrl: string, io: {
  json: LocalJson
  download: (url: string) => Promise<string>
}) {
  const { signal, params } = req
  let checkpoint = params.model
  if (!checkpoint || checkpoint === 'comfyui-default-checkpoint') {
    const info = await io.json(baseUrl + '/object_info/CheckpointLoaderSimple', signal)
    checkpoint = localCheckpoints('comfyui', info)[0]
    if (!checkpoint) throw new Error('ComfyUI returned no checkpoints')
  }
  const graph = comfyGraph(req, checkpoint)
  const count = graph['5'].inputs.batch_size
  const clientId = crypto.randomUUID()
  // Queue events even before /prompt resolves, then match the server's prompt_id.
  const updates: Update[] = []
  let wake: (() => void) | undefined
  const push = (event: Update) => { updates.push(event); wake?.() }
  signal.throwIfAborted()
  const socket = req.mode === 'json' ? undefined : await watchComfyUi(baseUrl, clientId, signal, push)
  const polling = new AbortController()
  const onAbort = () => { polling.abort(); push({ error: signal.reason }) }
  signal.addEventListener('abort', onAbort, { once: true })
  let deadline: ReturnType<typeof setTimeout> | undefined
  let history: Promise<void> | undefined
  try {
    signal.throwIfAborted()
    const queued = await io.json(baseUrl + '/prompt', signal, {
      client_id: clientId, prompt: graph
    }) as { prompt_id?: string }
    const promptId = queued.prompt_id
    if (!promptId) throw new Error('ComfyUI did not return a prompt_id')
    req.delivery.markAccepted()
    const historyUrl = baseUrl + '/history/' + encodeURIComponent(promptId)
    history = pollHistory(historyUrl, promptId, polling.signal, io.json)
      .then(push, error => { if (!polling.signal.aborted) push({ error }) })
    deadline = setTimeout(() => push({ error: new Error('ComfyUI generation timed out') }), 240_000)

    const seen = new Set<string>()
    const saved: GeneratedImageItem[] = []
    for (;;) {
      signal.throwIfAborted()
      if (!updates.length) await new Promise<void>(resolve => { wake = resolve })
      const event = updates.shift()!
      if (event.promptId && event.promptId !== promptId) continue
      let downloadError: unknown
      for (const file of event.output?.images ?? []) {
        if (!file.filename || (file.type && file.type !== 'output')) continue
        const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: 'output' })
        const view = baseUrl + '/view?' + query
        if (seen.has(view)) continue
        seen.add(view)
        signal.throwIfAborted()
        try {
          const path = await io.download(view)
          saved.push(deliveredFile(path, req, event.history ? 'comfyui.history' : 'comfyui.executed'))
        } catch (error) {
          // Another file in the same SaveImage output may still be available.
          signal.throwIfAborted()
          downloadError = error
        }
      }
      if (event.error) throw event.error
      if (downloadError) throw downloadError
      if (saved.length >= count) return saved
      if (event.history) throw new Error(`ComfyUI returned ${saved.length}/${count} images`)
    }
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener('abort', onAbort)
    socket?.close()
    polling.abort()
    await history
  }
}
