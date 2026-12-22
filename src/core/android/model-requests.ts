import type { AritsiaBridge } from '@shared/bridge-types'
import type { AttachmentItem, NetworkAuditEntry } from '@shared/types'
import { redactSensitiveText, validateEndpointBaseUrl } from '@shared/security'
import type { AndroidAuditStore } from '../android-audit'
import { generateChatTitle } from '../chat-title'
import { invokeNative, type NativeHttpResponse } from '../native-protocol'
import { isLocalOnlyAttachment, resolveEffectiveImageConfig, resolveEffectiveTextConfig } from '../pure-engine'
import {
  fetchModelsNative,
  runImageGenerationNativeWithRetry as runNativeImageRequest,
  runTextStreamNativeWithRetry as runNativeTextRequest
} from '../android-openai'

type Providers = Pick<AritsiaBridge['openai'], 'generateTitle' | 'fetchModels' | 'checkProviderHealth'>

export function createModelRequests(audit: AndroidAuditStore, loadSettings: AritsiaBridge['settings']['get']) {
  const auditRequest = async <T>(
    request: () => Promise<T>,
    endpoint: string,
    entry: Omit<NetworkAuditEntry, 'id' | 'timestamp' | 'originalPsdUploaded' | 'endpointHost' | 'status'>
  ): Promise<T> => {
    let endpointHost = ''
    let status: NetworkAuditEntry['status'] = 'error'
    try { endpointHost = new URL(endpoint).host } catch { /* skip invalid destinations */ }
    try {
      const result = await request()
      status = 'ok'
      return result
    } finally {
      if (endpointHost) await audit.recordNetwork({ ...entry, endpointHost, status }).catch(() => {})
    }
  }

  const estimateTextBytes = (value: string) => new TextEncoder().encode(value).byteLength

  const estimateAttachmentBytes = async (attachments: AttachmentItem[]): Promise<number> => {
    const sizes = await Promise.all(attachments.map(async (attachment) => {
      const path = attachment.selection?.submissionMode === 'inpaint_mask'
        ? attachment.path
        : attachment.selection?.extractedPath || attachment.path
      if (!path) return 0
      return invokeNative<number>('fs.fileSize', { path }).catch(() => 0)
    }))
    return sizes.reduce((sum, size) => sum + size, 0)
  }

  const requestText: typeof runNativeTextRequest = async (request) => {
    const config = resolveEffectiveTextConfig(request.settings, request.providerId)
    const provider = request.settings.providers.find((item) =>
      item.id === (request.providerId || request.settings.defaultTextProviderId))
    const attachments = request.history.flatMap((item) => item.attachments || [])
    const images = attachments.filter((attachment) => !isLocalOnlyAttachment(attachment))
    return auditRequest(() => runNativeTextRequest(request), config.apiKey ? config.baseUrl : '', {
      kind: 'text',
      providerName: provider?.name || 'Default',
      model: request.model,
      attachmentKinds: [...new Set(images.map((attachment) => attachment.kind))],
      estimatedBytes: request.history.reduce((bytes, item) => bytes + estimateTextBytes(item.content || ''), 0) +
        await estimateAttachmentBytes(images)
    })
  }

  const requestImage: typeof runNativeImageRequest = async (request) => {
    const config = resolveEffectiveImageConfig(request.settings, request.providerId)
    const provider = request.settings.providers.find((item) =>
      item.id === (request.providerId || request.settings.defaultImageProviderId))
    const attachments = (request.params.attachments || []).filter((attachment) => !isLocalOnlyAttachment(attachment))
    return auditRequest(() => runNativeImageRequest(request), config.apiKey ? config.baseUrl : '', {
      kind: 'image',
      providerName: provider?.name || 'Default',
      model: request.params.model,
      attachmentKinds: attachments.map((attachment) => attachment.kind),
      estimatedBytes: estimateTextBytes(request.params.prompt) + await estimateAttachmentBytes(attachments)
    })
  }

  const providers: Providers = {
    generateTitle: async (input) => {
      const settings = await loadSettings()
      const endpoint = resolveEffectiveTextConfig(settings, input.providerId)
      const provider = settings.providers.find((p) => p.id === (input.providerId || settings.defaultTextProviderId))
      return auditRequest(() => generateChatTitle(endpoint, input, async ({ url, headers, body }) => {
        const response = await invokeNative<NativeHttpResponse>('http.request', {
          requestId: crypto.randomUUID(), method: 'POST', url, headers, body, timeoutMs: 30000
        })
        if (!response.ok) throw new Error(`Title request failed (HTTP ${response.status})`)
        return JSON.parse(response.text)
      }), endpoint.baseUrl, {
        kind: 'text', providerName: provider?.name || 'Default', model: input.model,
        attachmentKinds: [], estimatedBytes: estimateTextBytes(input.prompt.slice(0, 2400))
      })
    },
    fetchModels: (config, fallback) => {
      const endpoint = config.useCustomBaseUrl ? config.customBaseUrl : fallback || 'https://api.openai.com'
      return auditRequest(() => fetchModelsNative(config, fallback), endpoint, {
        kind: 'models', providerName: '', model: '', attachmentKinds: [], estimatedBytes: 0
      })
    },

    checkProviderHealth: async (config, fallbackBaseUrl, expectedModel) => {
      const started = Date.now()
      const targetUrl =
        config.useCustomBaseUrl && config.customBaseUrl.trim()
          ? config.customBaseUrl.trim()
          : fallbackBaseUrl || 'https://api.openai.com/v1'
      const urlCheck = validateEndpointBaseUrl(targetUrl)
      if (!urlCheck.ok) {
        return {
          ok: false,
          httpStatus: 0,
          status: 'invalid_format' as const,
          latencyMs: Date.now() - started,
          modelCount: 0,
          isLocalLoopback: false,
          message: urlCheck.error || 'Invalid Base URL'
        }
      }
      if (!config.apiKey.trim() && !urlCheck.isLocalLoopback) {
        return {
          ok: false,
          httpStatus: 400,
          status: 'invalid_format' as const,
          latencyMs: Date.now() - started,
          modelCount: 0,
          isLocalLoopback: false,
          message: 'API Key is empty'
        }
      }
      try {
        const fetched = await auditRequest(() => fetchModelsNative(config, fallbackBaseUrl), targetUrl, {
          kind: 'probe', providerName: '', model: expectedModel || '', attachmentKinds: [], estimatedBytes: 0
        })
        const latencyMs = Date.now() - started
        if (
          expectedModel &&
          fetched.all.length > 0 &&
          !fetched.all.some((m) => m.toLowerCase() === expectedModel.toLowerCase())
        ) {
          return {
            ok: false,
            httpStatus: 404,
            status: 'model_mismatch' as const,
            latencyMs,
            modelCount: fetched.all.length,
            isLocalLoopback: urlCheck.isLocalLoopback,
            message: `Model "${expectedModel}" not found`
          }
        }
        return {
          ok: true,
          httpStatus: 200,
          status: 'ok' as const,
          latencyMs,
          modelCount: fetched.all.length,
          isLocalLoopback: urlCheck.isLocalLoopback,
          message: 'OK'
        }
      } catch (err) {
        const msg = redactSensitiveText(err instanceof Error ? err.message : String(err))
        const codeMatch = /\bHTTP\s*(\d{3})\b|\b(400|401|402|403|404|422|429|500|502|503|504)\b/i.exec(msg)
        const parsedCode = codeMatch ? Number(codeMatch[1] || codeMatch[2]) : 0
        const status = /\b401\b|\b403\b|unauthoriz|invalid.*key/i.test(msg)
          ? ('invalid_key' as const)
          : /\b402\b|\b429\b|quota|balance|insufficient/i.test(msg)
            ? ('insufficient_quota' as const)
            : ('network_error' as const)
        return {
          ok: false,
          httpStatus: parsedCode || (status === 'invalid_key' ? 401 : status === 'insufficient_quota' ? 429 : 0),
          status,
          latencyMs: Date.now() - started,
          modelCount: 0,
          isLocalLoopback: urlCheck.isLocalLoopback,
          message: msg
        }
      }
    }
  }

  return { requestText, requestImage, providers }
}

export type ModelRequests = ReturnType<typeof createModelRequests>
