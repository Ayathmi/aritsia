import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuditLogManager } from '../src/main/audit-log'
import { AndroidAuditStore } from '../src/core/android-audit'
import { NetworkTrace } from '../src/core/network-trace'
import { auditBody, type NetworkEvent } from '../src/shared/request-audit'
import { checkProviderHealth, fetchOpenAIModels } from '../src/main/openai-service'

afterEach(() => vi.unstubAllGlobals())

it('redacts secrets in tool arguments, credentials in URLs, binary media and form files', () => {
  const form = new FormData()
  form.append('prompt', 'Draw a landscape')
  form.append('image', new Blob(['private bytes'], { type: 'image/png' }), 'private.png')
  const redacted = auditBody({
    messages: [{ tool_calls: [{ function: { arguments: '{"password":"do not log","accessToken":"short","other":"ok"}' } }] }],
    url: 'https://name:pass@cdn.example/file.png?signature=secret-value&download=private-id',
    inlineData: { mimeType: 'image/jpeg', data: 'bXktcGljdHVyZQ==' },
    path: 'C:\\Users\\ExamplePerson\\a.txt',
    headers: { 'X-Goog-Api-Key': '123', Authorization: 'Bearer abc', 'Set-Cookie': 'session=special' },
    image: 'data:image/png;base64,YWJj',
    form
  })
  expect(redacted).toContain('Draw a landscape')
  expect(redacted).toContain('image/png')
  expect(redacted).toContain('other')
  for (const token of ['do not log', 'short', 'name:pass', 'secret-value', 'private-id', 'ExamplePerson',
    'bXktcGljdHVyZQ==', '123', 'abc', 'session=special', 'YWJj', 'private bytes', 'private.png']) {
    expect(redacted).not.toContain(token)
  }
  expect(auditBody({ input: Array.from({ length: 500 }, (_, i) => ({ role: 'user', content: 'prompt ' + i })) }))
    .toContain('prompt 499')
})

it.each(['android', 'desktop'])('shows local request previews but never writes them to files or exports on %s', async (platform) => {
  const folder = mkdtempSync(join(tmpdir(), 'aritsia-requests-'))
  const files = new Map<string, string>()
  const native = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    const path = String(params.path)
    if (method === 'fs.readText') return files.get(path) as T
    files.set(path, String(params.content))
    return true as T
  }
  try {
    const audit = platform === 'desktop'
      ? new AuditLogManager(() => join(folder, 'audit.jsonl'))
      : new AndroidAuditStore(async () => folder, native)
    const destination = { kind: 'image' as const, providerName: 'Relay', model: 'draw', apiKey: 'demo-secret' }
    const failed = new NetworkTrace(audit, { ...destination, requestId: 'failed' })
    const success = new NetworkTrace(audit, { ...destination, requestId: 'success' })
    const url = 'https://host.invalid/v1/generate?key=demo-secret&signature=private-link'
    const payload = JSON.stringify({ model: 'draw', prompt: 'local draft', token: 'secret-token' })
    await Promise.all([failed.begin({ url, body: payload }), success.begin({ url, body: '{"prompt":"public draft"}' })])
    success.received(200)
    await success.finish(undefined, '{"result":"local preview"}')
    failed.received(403, '{"error":"demo-secret refused"}')
    await failed.finish(new Error('HTTP 403 · rejected demo-secret'))
    const rows = await audit.listNetwork()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ requestId: 'failed', statusCode: 403, status: 'error' })
    expect(rows[0].requestBody).toContain('local draft')
    expect(rows[0].responseBody).toContain('refused')
    expect(rows[1]).toMatchObject({ requestId: 'success', statusCode: 200, status: 'ok' })
    expect(rows[1].requestBody).toContain('public draft')
    expect(JSON.stringify(rows)).not.toMatch(/demo-secret|secret-token|private-link/)
    const report = audit instanceof AuditLogManager ? audit.exportRedactedText() : await audit.exportReport()
    expect(JSON.parse(report.content).networkRequests[0].error).toContain('rejected')
    expect(report.content + [...files.values()].join('')).not.toMatch(/requestBody|responseBody|local draft|public draft|local preview|demo-secret/)
    await audit.clearNetwork()
    expect(await audit.listNetwork()).toEqual([])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('logs discovery and rejected probes separately without recording authentication headers', async () => {
  const config = { apiKey: 'fixture-credential', apiType: 'chat_completions' as const, useCustomBaseUrl: true, customBaseUrl: 'https://model.example/v1' }
  const events: NetworkEvent[] = []
  const audit = { recordNetwork: (row: NetworkEvent) => { events.push(row) } }
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'fixture-model' }] }))
    .mockResolvedValueOnce(Response.json({ error: { message: 'invalid fixture-credential' } }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'other-model' }] })))
  expect((await fetchOpenAIModels(config, undefined, audit)).all).toEqual(['fixture-model'])
  expect((await checkProviderHealth(config, undefined, 'fixture-model', audit)).ok).toBe(false)
  expect((await checkProviderHealth(config, undefined, 'fixture-model', audit)).status).toBe('model_mismatch')
  expect(events).toMatchObject([
    { kind: 'models', method: 'GET', statusCode: 200, url: 'https://model.example/v1/models' },
    { kind: 'probe', method: 'GET', statusCode: 403, status: 'error', error: expect.stringContaining('invalid') },
    { kind: 'probe', method: 'GET', statusCode: 200, status: 'error', error: expect.stringContaining('not found') }
  ])
  expect(JSON.stringify(events)).not.toContain('fixture-credential')
})

it('records a decode failure after a successful HTTP response without replaying it', async () => {
  const recordNetwork = vi.fn()
  const trace = new NetworkTrace({ recordNetwork }, { kind: 'image', model: 'gemini', providerName: 'fixture' })
  const operation = vi.fn(async () => {
    await trace.send({ url: 'https://fixture.invalid/', body: '{"prompt":"test"}' }, async () => ({ ok: true, status: 200 }))
    throw new Error('Missing image data')
  })
  await expect(trace.run(operation)).rejects.toThrow('Missing image data')
  expect(operation).toHaveBeenCalledTimes(1)
  expect(recordNetwork).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: 'error', error: 'Missing image data', statusCode: 200
  }))
})
