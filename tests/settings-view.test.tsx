import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsView } from '../src/renderer/components/Settings/SettingsView'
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
  vi.unstubAllGlobals()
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
