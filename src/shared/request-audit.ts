import { redactSensitiveText } from './security'
import type { NetworkAuditEntry, RequestDetails } from './types'

export type NetworkEvent = Omit<NetworkAuditEntry, 'id' | 'timestamp' | 'originalPsdUploaded'>
export interface NetworkRecorder {
  recordNetwork: (event: NetworkEvent) => NetworkAuditEntry | void | Promise<void>
}

const sensitive = /^(?:authorization|proxyauthorization|cookie|setcookie|password|passwd|secret|clientsecret|apikey|xapikey|xgoogapikey|key|token|accesstoken|idtoken|refreshtoken|authtoken|credential|credentials|signature|privatekey|thoughtsignature)$/i
const cut = (text: string, limit: number) => text.length > limit ? text.slice(0, limit) + '… [truncated]' : text

export function auditText(input: string, redactPaths = true): string {
  const text = input.replace(/<untrusted_external_data source="markdown_document"[^>]*>[\s\S]*?(?:<\/untrusted_external_data>|$)/g, '[Markdown attachment omitted]')
  return redactSensitiveText(text, { redactPaths })
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@')
    .replace(/([?&][\w.-]+=)[^&\s"']+/g, '$1[REDACTED]')
    .replace(/(\b(?:bearer|basic)\s+)[^\s,"']+/gi, '$1[REDACTED]')
    .replace(/(\b(?:api[_-]?key|password|token|access_token|secret|authorization|cookie)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[REDACTED]')
    .replace(/data:[^\s;,]+;base64,[a-z0-9+/=_-]+/gi, '[binary omitted]')
}

// Keep the latest conversation turns visible when a body contains a very long history.
export function auditBody(input: unknown, redactPaths = true): string {
  let budget = 16_384
  function visit(value: unknown, depth: number, key = ''): unknown {
    if (sensitive.test(key.replace(/[-_]/g, ''))) return '[REDACTED]'
    if (depth > 12 || budget <= 0) return '[truncated]'
    if (typeof value === 'string') {
      if (/^(?:data|base64|imageBytes|image_base64|b64_json|maskPngBase64|bytesBase64Encoded|inline_data)$/i.test(key) ||
          /^data:[^,]{0,100};base64,/i.test(value) || /^[\w+/=-]{256}/.test(value)) return '[binary omitted]'
      if (/^\s*[\[{]/.test(value)) {
        try { return visit(JSON.parse(value), depth + 1) } catch { /* ordinary text */ }
      }
      const text = cut(auditText(value.slice(0, 16_385), redactPaths), Math.min(budget, depth ? 4096 : 16_384))
      budget -= text.length
      return text
    }
    if (!value || typeof value !== 'object') return value
    if (typeof Blob !== 'undefined' && value instanceof Blob) return { type: value.type, bytes: value.size }
    if (typeof FormData !== 'undefined' && value instanceof FormData) {
      const fields: unknown[] = []
      value.forEach((v, k) => fields.push({ field: k, value: visit(v, depth + 1, k) }))
      return fields
    }
    if (Array.isArray(value)) {
      const recent = /^(messages|contents|input)$/i.test(key)
      const subset = recent ? value.slice(-32).reverse() : value.slice(0, 32)
      const mapped = subset.map((child) => visit(child, depth + 1))
      if (value.length > subset.length) mapped.push('[truncated]')
      return recent ? mapped.reverse() : mapped
    }
    const object = Object.create(null) as Record<string, unknown>
    const fields = Object.entries(value)
    // Request settings and messages take priority over large tool schemas.
    fields.sort(([a], [b]) => Number(a === 'tools') - Number(b === 'tools'))
    for (const [k, v] of fields.slice(0, 100)) {
      if ((budget -= k.length + 4) <= 0) { object['…'] = '[truncated]'; break }
      object[cut(auditText(k, redactPaths), 200)] = visit(v, depth + 1, k)
    }
    return object
  }
  const value = visit(input, 0)
  return cut(typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '', 24_576)
}

// Body previews must not enter the persistent hash chain, Android files or exported reports.
export class AuditPreviews {
  private readonly entries = new Map<string, Pick<RequestDetails, 'requestBody' | 'responseBody'>>()

  capture(id: string, detail: RequestDetails, redactPaths = true): RequestDetails {
    const { requestId, method, url, statusCode, durationMs, attempt, error, requestBody, responseBody } = detail
    if (requestBody || responseBody) {
      this.entries.set(id, {
        requestBody: requestBody ? auditBody(requestBody, redactPaths) : undefined,
        responseBody: responseBody ? cut(auditBody(responseBody, redactPaths), 4096) : undefined
      })
      if (this.entries.size > 200) this.entries.delete(this.entries.keys().next().value!)
    }
    return {
      requestId: requestId && cut(auditText(requestId, redactPaths), 220),
      method, url: url && cut(auditText(url, redactPaths), 1024), statusCode, durationMs, attempt,
      error: error && cut(auditText(error, redactPaths), 1600)
    }
  }

  include<T extends { id: string }>(entry: T): T {
    return { ...entry, ...this.entries.get(entry.id) }
  }

  clear() { this.entries.clear() }
}

export function networkMetadata(input: NetworkEvent, id: string, previews: AuditPreviews): NetworkAuditEntry {
  return {
    id, timestamp: Date.now(), originalPsdUploaded: false, kind: input.kind, status: input.status,
    endpointHost: auditText(input.endpointHost), providerName: auditText(input.providerName),
    model: auditText(input.model), attachmentKinds: input.attachmentKinds, estimatedBytes: input.estimatedBytes,
    ...previews.capture(id, input)
  }
}

export function excludeAuditBodies(key: string, value: unknown): unknown {
  return key === 'requestBody' || key === 'responseBody' ? undefined : value
}
