import type { NetworkTrace } from './network-trace'
import { HttpRequestError } from './pure-engine'
import type { TextApiType } from '@shared/types'
import { validateEndpointBaseUrl } from '@shared/security'
import { geminiEndpoint, geminiHeaders, geminiTextBody, readGeminiText } from './gemini'

export type SendShortTextRequest = (request: {
  url: string
  headers: Record<string, string>
  body: string
  signal?: AbortSignal
}) => Promise<Record<string, unknown>>

async function sendWithFetch({ url, ...init }: Parameters<SendShortTextRequest>[0], trace?: NetworkTrace) {
  const response = await fetch(url, { ...init, method: 'POST' })
  if (!response.ok) {
    const message = await response.text()
    trace?.received(response.status, message)
    throw new HttpRequestError(response.status, `HTTP ${response.status} · ${message.slice(0, 500)}`)
  }
  trace?.received(response.status)
  return response.json() as Promise<Record<string, unknown>>
}

export async function requestShortText({
  endpoint: { apiKey, baseUrl, apiType }, model, system, prompt, maxTokens, signal, trace
}: {
  endpoint: { apiKey: string; apiType: TextApiType; baseUrl: string }
  model: string
  trace?: NetworkTrace
  system: string
  prompt: string
  maxTokens: number
  signal?: AbortSignal
}, send?: SendShortTextRequest): Promise<string> {
  const endpoint = validateEndpointBaseUrl(baseUrl)
  if (!endpoint.ok) throw new Error(endpoint.error || 'Invalid Text API Base URL')
  if (!apiKey && !endpoint.isLocalLoopback) throw new Error('Text API key is not configured')
  const submit: SendShortTextRequest = async (req) => {
    await trace?.begin({ url: req.url, body: req.body })
    return send ? send(req) : sendWithFetch(req, trace)
  }
  const read = async () => {
    if (apiType === 'gemini') {
      const data = await submit({
        url: geminiEndpoint(baseUrl, model),
        headers: geminiHeaders(baseUrl, apiKey),
        body: JSON.stringify(geminiTextBody(model, prompt, system, maxTokens)),
        signal
      })
      return readGeminiText(data).trim()
    }

    const responses = apiType === 'responses'
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    const data = await submit({
      url: `${baseUrl}/${responses ? 'responses' : 'chat/completions'}`,
      headers,
      body: JSON.stringify(responses ? {
        model,
        input: [
          { role: 'developer', content: [{ type: 'input_text', text: system }] },
          { role: 'user', content: [{ type: 'input_text', text: prompt }] }
        ],
        max_output_tokens: maxTokens
      } : {
        model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        max_completion_tokens: maxTokens
      }),
      signal
    }) as {
      output_text?: string
      output?: { content?: { text?: string }[] }[]
      choices?: { message?: { content?: string } }[]
    }
    const content = responses
      ? data.output_text ?? data.output?.flatMap((item) => item.content?.map((part) => part.text)).filter(Boolean).join('\n')
      : data.choices?.[0]?.message?.content
    return content?.trim() ?? ''
  }
  if (!trace) return read()
  return trace.run(async () => {
    const result = await read()
    if (!result) throw new Error('The model returned an empty response.')
    return result
  })
}
