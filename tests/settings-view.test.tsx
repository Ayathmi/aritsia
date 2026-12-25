import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsView } from '../src/renderer/components/Settings/SettingsView'
import { GeneralAgentSettings } from '../src/renderer/components/Settings/GeneralAgentSettings'
import { ConnectionResult } from '../src/renderer/components/Settings/ProviderChecks'
import { GatewaySettings } from '../src/renderer/components/Settings/ProviderUsage'
import { detectedProfileEdits, eligibleProviders, mergeProviderEdits, providerSettings } from '../src/renderer/components/Settings/provider-data'
import type { ProviderConfig } from '../src/shared/types'

const text: ProviderConfig = {
  id: 'text', name: 'Text vendor', useCustomBaseUrl: false, customBaseUrl: '', apiKey: '',
  textApiType: 'responses', imageApiType: 'images', enableImageModels: false,
  models: [{ id: 'chat', enabled: true, kind: 'both' }, { id: 'disabled', enabled: false, kind: 'text' }]
}
const image: ProviderConfig = {
  ...text, id: 'image', name: 'Image vendor', enableImageModels: true, enableTextModels: false,
  models: [{ id: 'art', enabled: true, kind: 'both' }]
}
const state = {
  settings: {
    locale: 'en_US', providers: [text, image], defaultTextProviderId: text.id, defaultImageProviderId: image.id,
    defaultTextModel: 'chat', defaultImageModel: 'art', stabilizer: { enabled: false, strength: 50 },
    mcpServers: [], modelProfiles: {}, enableOfficeTools: true
  },
  workflowReturnPending: false
}

vi.mock('../src/renderer/store/useAppStore', () => ({
  useAppStore: (selector: (data: typeof state) => unknown) => selector(state)
}))

afterEach(() => {
  state.workflowReturnPending = false
  state.settings.locale = 'en_US'
  vi.unstubAllGlobals()
})

it.each(['zh_CN', 'en_US'] as const)('uses compact steppers with two optional task ceilings and keeps the review controls in %s', locale => {
  vi.stubGlobal('window', { aritsia: { platform: 'android' } })
  state.settings.locale = locale
  const html = renderToStaticMarkup(<GeneralAgentSettings locale={locale} enableOfficeTools />)
  const tasks = html.split('</section>')[0]
  expect(tasks.match(/ag-number md-compact/g)).toHaveLength(5)
  expect(tasks.match(/type="number"/g)).toHaveLength(5)
  expect(tasks.match(/placeholder="(不限|No limit)"/g)).toHaveLength(2)
  expect(tasks).not.toMatch(/审批超时后保留待办|Unanswered approvals stay pending/)
  expect(html).toContain(locale === 'zh_CN' ? '独立模型审批' : 'Independent model review')
  expect(html).toContain(locale === 'zh_CN' ? '跟随当前文本模型' : 'Use current text model')
  expect(html).not.toMatch(/将任务目标、参数和脚本单独发送|send the task goal, arguments and scripts/)
})

it('applies only edited providers to a fresh settings snapshot and rebuilds per-kind caches', () => {
  const fresh = { ...text, apiKey: 'new-value' }
  const removed = { ...text, id: 'old' }
  const edits = new Map<string, ProviderConfig | null>([
    [removed.id, null],
    [image.id, { ...image, name: '  Local Art ' }]
  ])
  const providers = mergeProviderEdits([fresh, removed, image], edits)
  const patch = providerSettings(eligibleProviders(providers, removed.id, text.id), ' chat ', 'art')
  expect(patch.providers).toEqual([fresh, { ...image, name: 'Local Art' }])
  expect(patch).toMatchObject({
    defaultTextProviderId: text.id, defaultImageProviderId: image.id,
    cachedTextModels: ['chat'], cachedImageModels: ['art'], defaultTextModel: 'chat'
  })
})

it('renders default model choices and resumes at the workflow panel with platform-appropriate controls', () => {
  vi.stubGlobal('window', { aritsia: { platform: 'win32' }, innerWidth: 1200 })
  const general = renderToStaticMarkup(<SettingsView />)
  expect(general).toContain('Text vendor')
  expect(general).toContain('Image vendor')
  expect(general).toContain('Workspace Write Mode')
  expect(general).toContain('aria-checked="false" aria-label="Expand reasoning, tool calls and other details by default"')

  state.workflowReturnPending = true
  const desktop = renderToStaticMarkup(<SettingsView />)
  expect(desktop).toContain('Office automation')
  expect(desktop).toContain('Adobe Creative Cloud automation')
  expect(desktop).toContain('Manage MCP servers')
  expect(desktop).toContain('New Workflow')

  vi.stubGlobal('window', {
    aritsia: { platform: 'android' }, innerWidth: 720, screen: { width: 720, height: 1024 }
  })
  const tablet = renderToStaticMarkup(<SettingsView />)
  expect(tablet).toContain('Office automation')
  expect(tablet).toContain('New Workflow')
  expect(tablet).not.toContain('Adobe Creative Cloud automation')
  expect(tablet).not.toContain('Manage MCP servers')
})

it('respects newly saved and still-edited profiles when model discovery completes', () => {
  const saved = {
    'gpt-4o': { modelId: 'gpt-4o', contextLength: 8192, maxOutputTokens: 512, supportsReasoning: false, reasoningLevels: [] }
  }
  const edits = { 'gpt-4.1': { ...saved['gpt-4o'], modelId: 'gpt-4.1', contextLength: 16384 } }
  const patch = detectedProfileEdits(['gpt-4o', 'gpt-4.1', 'gpt-5'], saved, edits)
  expect(patch).not.toHaveProperty('gpt-4o')
  expect(patch['gpt-4.1']).toBe(edits['gpt-4.1'])
  expect(patch['gpt-5'].contextLength).toBeGreaterThan(0)
  expect(detectedProfileEdits(['gpt-4o'], saved, edits)).toBe(edits)
})

const active = { kind: 'text', model: 'chat' } as const
const health = { status: 'ok', ok: true, httpStatus: 200, latencyMs: 1083, modelCount: 5,
  isLocalLoopback: false, message: 'OK' } as const
const usage = { gateway: 'sub2api' as const, status: 'ok' as const, metrics: [], checkedAt: 0 }

it.each([true, false])('keeps the usage label and connection summary concise (zh=%s)', zh => {
  const selector = renderToStaticMarkup(
    <GatewaySettings provider={{ ...text, gateway: 'sub2api' }} updateProvider={vi.fn()} zh={zh} />
  )
  const label = zh ? '用量查询' : 'Usage check'
  expect(selector).toContain('>' + label + '</span>')
  expect(selector).toContain('aria-label="' + label + ' · Sub2API"')
  const html = renderToStaticMarkup(<ConnectionResult health={health} active={active} usage={usage} zh={zh} />)
  expect(html).toContain(zh ? '查询成功' : 'Query succeeded')
  expect(html).toContain(zh ? '访问模型列表请求成功(HTTP 200)，延迟为 1083 ms，模型数量 5'
    : 'Model list request succeeded (HTTP 200), latency 1083 ms, model count 5')
  expect(html).toContain('<div>chat</div>')
  expect(html).toContain(zh ? '供应商类型：Sub2API' : 'Provider type: Sub2API')
  expect(html).not.toMatch(/服务有响应|已列出|尚未试用|Reachable|not tested/)
})

it('reports a failed model request even when usage was available', () => {
  const rejected = { ...health, ok: false, status: 'forbidden' as const, httpStatus: 403, modelCount: 0, message: 'Busy' }
  const html = renderToStaticMarkup(<ConnectionResult health={rejected} usage={usage} active={active} zh />)
  expect(html).toContain('查询失败')
  expect(html).toContain('访问模型列表请求失败(HTTP 403)，延迟为 1083 ms，模型数量 —')
  expect(html).toContain('服务拒绝访问 · Busy')
  expect(html).not.toContain('查询成功')
  const offline = renderToStaticMarkup(<ConnectionResult health={{ ...rejected, status: 'network_error', httpStatus: 0 }} zh />)
  expect(offline).toContain('无 HTTP 响应')
  expect(offline).not.toContain('HTTP 0')
})

it('distinguishes a successful empty list from a missing model and retains the optional probe result', () => {
  const missing = { ...health, ok: false, status: 'model_mismatch' as const, modelCount: 0 }
  const html = renderToStaticMarkup(<ConnectionResult health={missing} active={active} zh />)
  expect(html).toContain('访问模型列表请求成功(HTTP 200)，延迟为 1083 ms，模型数量 0')
  expect(html).toContain('chat · 未列出此模型')
  const tested = renderToStaticMarkup(<ConnectionResult health={health} active={active} probe={health} zh />)
  expect(tested).toContain('chat · 成功 · 1083 ms')
  expect(tested).not.toContain('<div>chat</div>')
})
