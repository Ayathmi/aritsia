import { auditBody, auditText, type NetworkEvent, type NetworkRecorder } from '@shared/request-audit'
import type { AppSettings, AttachmentItem } from '@shared/types'

interface Destination {
  kind: NetworkEvent['kind']
  model: string
  providerName: string
  requestId?: string
  attachmentKinds?: string[]
  redactPaths?: boolean
  apiKey?: string
}

interface Outgoing {
  url: string
  method?: string
  body?: unknown
  multipart?: unknown
  attempt?: number
}

export function modelTrace(
  params: { audit?: NetworkRecorder; settings: AppSettings; providerId?: string; requestId?: string },
  kind: 'text' | 'image', model: string, apiKey: string, attachments: AttachmentItem[] = []
) {
  const { settings, providerId, requestId } = params
  const id = providerId || (kind === 'text' ? settings.defaultTextProviderId : settings.defaultImageProviderId)
  const provider = settings.providers.find((p) => id ? p.id === id :
    (kind === 'text' ? p.enableTextModels : p.enableImageModels) !== false)
  return new NetworkTrace(params.audit, {
    kind, model, apiKey, requestId, providerName: provider?.name || 'Default',
    attachmentKinds: [...new Set(attachments.filter((a) => a.kind !== 'office' && a.kind !== 'psd').map((a) => a.kind))],
    redactPaths: settings.redactPathsInLogs
  })
}

/** One trace per invocation, including its own retries. No process-wide request or credential state. */
export class NetworkTrace {
  private current?: { event: NetworkEvent; start: number }
  private attempt = 1

  constructor(private readonly audit: NetworkRecorder | undefined, private readonly destination: Destination) {}

  clean(text: string) {
    const { apiKey, redactPaths } = this.destination
    return auditText(apiKey && apiKey !== 'local' ? text.split(apiKey).join('[REDACTED]') : text, redactPaths)
  }

  async begin(input: Outgoing) {
    if (!this.audit) return
    await this.finish()
    const { requestId, kind, model, providerName, attachmentKinds, redactPaths } = this.destination
    const body = input.multipart ?? input.body
    const requestBody = body == null ? undefined : this.clean(auditBody(body, redactPaths))
    const url = new URL(input.url)
    url.username = url.password = url.hash = ''
    const bytes = typeof body === 'string' ? body : body ? JSON.stringify(body) : ''
    let estimatedBytes = new TextEncoder().encode(bytes).byteLength
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      body.forEach((value) => { estimatedBytes += typeof value === 'string' ? value.length : value.size })
    }
    this.current = {
      start: Date.now(),
      event: {
        requestId, kind, model, providerName, attachmentKinds: attachmentKinds ?? [],
        endpointHost: url.host, url: this.clean(url.href),
        method: input.method ?? 'POST', attempt: input.attempt ?? this.attempt,
        requestBody, estimatedBytes, status: 'ok'
      }
    }
  }

  received(statusCode: number, errorBody?: string) {
    if (!this.current) return
    this.current.event.statusCode = statusCode
    if (errorBody) this.current.event.responseBody = this.clean(auditBody(errorBody)).slice(0, 4096)
  }

  async finish(error?: unknown, summary?: string) {
    if (!this.current || !this.audit) return
    const { start, event } = this.current
    this.current = undefined
    event.durationMs = Date.now() - start
    const status = (error as { status?: number })?.status
    event.statusCode ??= status
    if (error != null) {
      event.status = 'error'
      const cause = error instanceof Error && error.cause instanceof Error ? ' · ' + error.cause.message : ''
      event.error = this.clean((error instanceof Error ? error.message : String(error)) + cause)
    }
    if (summary) event.responseBody = this.clean(summary)
    this.attempt = event.status === 'error' ? (event.attempt ?? 1) + 1 : 1
    // A failure writing the local log must never replay a model request.
    try { await this.audit.recordNetwork(event) } catch { /* storage unavailable */ }
  }

  /** Finish after decoding, so a malformed HTTP 200 response is recorded as a failure. */
  async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      const result = await operation()
      await this.finish()
      return result
    } catch (error) {
      await this.finish(error)
      if (error instanceof Error && !(error instanceof DOMException)) error.message = this.clean(error.message)
      throw error
    }
  }

  async send<T extends { ok: boolean; status: number }>(input: Outgoing, send: () => Promise<T>): Promise<T> {
    if (!this.audit) return send()
    await this.begin(input)
    try {
      const response = await send()
      if (this.current) {
        const { event } = this.current
        event.statusCode = response.status
        if (!response.ok) {
          const native = response as { errorText?: string; text?: unknown; error?: string }
          const message = response instanceof Response
            ? await response.clone().text().catch(() => '')
            : native.errorText || native.error || (typeof native.text === 'string' ? native.text : '')
          this.received(response.status, message)
          let reason = message
          if (message.startsWith('{')) {
            try {
              const json = JSON.parse(message)
              reason = json.error?.message || json.message || message
            } catch { /* plain-text gateway response */ }
          }
          await this.finish(new Error('HTTP ' + response.status + (reason ? ' · ' + String(reason).slice(0, 1000) : '')))
        }
      }
      return response
    } catch (error) {
      await this.finish(error)
      throw error
    }
  }

  async discover<T extends { all: string[] }>(operation: () => Promise<T>) {
    return this.run(async () => {
      const result = await operation()
      const { kind, model } = this.destination
      const missing = kind === 'probe' && model && result.all.length &&
        !result.all.some((item) => item.toLowerCase() === model.toLowerCase())
      await this.finish(missing ? new Error(`Model "${model}" not found`) : undefined,
        JSON.stringify({ modelCount: result.all.length }))
      return result
    })
  }

  fetch(url: string, init: RequestInit) {
    return this.send({ url, method: init.method || 'GET', body: init.body }, () => fetch(url, init))
  }

  async download<T>(url: string, send: () => Promise<T>): Promise<T> {
    const download = new NetworkTrace(this.audit, { ...this.destination, kind: 'download', attachmentKinds: [] })
    await download.begin({ url, method: 'GET' })
    return download.run(send)
  }
}
