import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AuditLogEntry, NetworkAuditEntry } from '../src/shared/types'
import { AuditDetails, AuditRequests, filterAuditRows } from '../src/renderer/components/Settings/AuditRequests'

const request: NetworkAuditEntry = {
  id: 'model', requestId: 'session-B', timestamp: 12, kind: 'image', providerName: 'Relay',
  model: 'gemini-nano-banana-3', endpointHost: 'relay.example', attachmentKinds: ['image'],
  estimatedBytes: 4096, originalPsdUploaded: false, status: 'error', statusCode: 403, error: 'Access denied',
  method: 'POST', url: 'https://relay.example/generate', attempt: 2, durationMs: 147,
  requestBody: '{"prompt":"<script>untrusted()</script>"}', responseBody: '403 Permission denied'
}
const tool: AuditLogEntry = {
  id: 'tool', requestId: 'session-B', timestamp: 13, category: 'tool_call',
  action: 'generate_image', outcome: 'error', summary: 'Tool failed', error: 'HTTP 403'
}
const entries: Array<AuditLogEntry | NetworkAuditEntry> = [
  tool, request,
  { ...request, id: 'download', requestId: 'session-A', timestamp: 10, kind: 'download', model: '', statusCode: 200, status: 'ok', error: undefined },
  { ...tool, id: 'prompt', category: 'approval_request', outcome: 'blocked', timestamp: 11, summary: 'User denied', error: undefined },
  { id: 'old', category: 'secret_access', outcome: 'allowed', timestamp: 9, action: 'save_config', summary: 'Saved settings' }
]

describe('unified request log', () => {
  it('shows model, network, tool, approval and security records newest first without exposing bodies in the list', () => {
    const html = renderToStaticMarkup(<AuditRequests locale="zh_CN" entries={entries} />)
    expect(html.match(/<table /g)).toHaveLength(1)
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(5)
    expect(html).toMatch(/工具调用.*模型通信.*提权请求.*网络请求.*安全事件/s)
    expect(html).toContain('403 失败')
    expect(html).toContain('Access denied')
    expect(html).not.toContain('untrusted')
  })

  it('combines type, status and case-insensitive request search including blocked approvals', () => {
    const ids = (category: string, query: string) => filterAuditRows(entries, 'en_US', category, true, query).map(({ entry }) => entry.id)
    expect(ids('all', 'SESSION-b')).toEqual(['tool', 'model', 'prompt'])
    expect(ids('approval', 'denied')).toEqual(['prompt'])
    expect(ids('model', '403')).toEqual(['model'])
    expect(ids('all', 'Access denied')).toEqual(['model'])
    expect(ids('network', '')).toEqual([])
    expect(entries[0].id).toBe('tool')
  })

  it('shows the failed attempt and payloads as escaped text in the details', () => {
    const html = renderToStaticMarkup(<AuditDetails locale="en_US" entry={request} />)
    for (const text of ['POST https://relay.example/generate', '147 ms', '403 Failed', 'Access denied', '403 Permission denied', 'session-B', '4.0 KiB']) {
      expect(html).toContain(text)
    }
    expect(html).toContain('Attempt</dt><dd>2</dd>')
    expect(html).toContain('&lt;script&gt;untrusted()&lt;/script&gt;')
    expect(html).not.toContain('<script>')
  })

  it('preserves risk details and accounts for older events without a request body', () => {
    const blocked: AuditLogEntry = {
      ...tool, category: 'out_of_workspace_blocked', outcome: 'blocked', error: undefined,
      target: 'example.xlsx', summary: 'Access blocked', detail: 'mode=read_only', hash: 'abc123'
    }
    expect(filterAuditRows([blocked], 'zh_CN', 'tool', true, '')).toHaveLength(1)
    const html = renderToStaticMarkup(<AuditDetails locale="zh_CN" entry={blocked} />)
    for (const text of ['失败原因', 'Access blocked', 'example.xlsx', 'mode=read_only', 'abc123', '此记录不含请求体。']) {
      expect(html).toContain(text)
    }
  })
})
