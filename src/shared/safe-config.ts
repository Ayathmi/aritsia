import { validateEndpointBaseUrl } from './security'
import { GATEWAYS, validUsagePath, type UsageMapping } from './provider-check'
import { taskCount } from './task-limits'
import type { AppSettings, ImageApiType, ModelProfile, ProviderConfig, ProviderModelEntry } from './types'

const IMAGE_TYPES = new Set<string>([
  'images', 'responses', 'volcengine', 'bailian', 'scnet', 'gemini', 'comfyui', 'sd_webui'
])

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function profilesFromTemplate(value: unknown): AppSettings['modelProfiles'] {
  const output: AppSettings['modelProfiles'] = {}
  for (const [id, raw] of Object.entries(record(value) || {})) {
    const profile = record(raw)
    const maxOutputTokens = numberValue(profile?.maxOutputTokens)
    if (id === '__proto__' || !profile || profile.modelId !== id || maxOutputTokens === undefined ||
        !Array.isArray(profile.reasoningLevels) || typeof profile.supportsReasoning !== 'boolean') continue
    const capabilities = record(profile.capabilities)
    const pricing = record(profile.pricing)
    const reasoningLevels: ModelProfile['reasoningLevels'] = profile.reasoningLevels.flatMap((value) => {
      const effort = record(value)
      return typeof effort?.id === 'string' && typeof effort.label === 'string' && typeof effort.apiValue === 'string'
        ? [{ id: effort.id, label: effort.label, apiValue: effort.apiValue }]
        : []
    })
    output[id] = {
      modelId: id,
      maxOutputTokens,
      supportsReasoning: profile.supportsReasoning,
      reasoningLevels,
      contextLength: numberValue(profile.contextLength),
      rpmLimit: numberValue(profile.rpmLimit),
      tpmLimit: numberValue(profile.tpmLimit),
      capabilities: capabilities ? {
        ...Object.fromEntries(Object.entries(capabilities).filter(([key, val]) =>
          ['vision', 'imageGen', 'inpainting', 'mask', 'streaming', 'tools', 'reasoning'].includes(key) && typeof val === 'boolean')),
        maxResolution: typeof capabilities.maxResolution === 'string' ? capabilities.maxResolution : undefined
      } : undefined,
      pricing: pricing ? {
        inputPerMillion: numberValue(pricing.inputPerMillion),
        outputPerMillion: numberValue(pricing.outputPerMillion),
        perImage: numberValue(pricing.perImage),
        currency: pricing.currency === 'USD' || pricing.currency === 'CNY' ? pricing.currency : undefined
      } : undefined
    }
  }
  return output
}

function safeUsageMapping(value: unknown, apiKey?: string): UsageMapping | undefined {
  const mapping = record(value)
  if (!mapping || typeof mapping.path !== 'string' || !validUsagePath(mapping.path)) return
  const field = (v: unknown) => typeof v === 'string' && /^[\w.-]*$/.test(v) ? v : ''
  const result = {
    path: mapping.path, remaining: field(mapping.remaining), used: field(mapping.used),
    total: field(mapping.total), unit: field(mapping.unit)
  }
  if (apiKey && Object.values(result).some(v => v.includes(apiKey))) return
  return result
}

export function stripSecretsForExport(settings: AppSettings): Record<string, unknown> {
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    containsSecrets: false,
    locale: settings.locale,
    themeMode: settings.themeMode,
    defaultTextProviderId: settings.defaultTextProviderId,
    defaultImageProviderId: settings.defaultImageProviderId,
    defaultTextModel: settings.defaultTextModel,
    defaultImageModel: settings.defaultImageModel,
    reasoningEffort: settings.reasoningEffort,
    stabilizer: settings.stabilizer,
    applyPsdStylesByDefault: settings.applyPsdStylesByDefault,
    autoMergePsdInAutoMode: settings.autoMergePsdInAutoMode,
    autoCompactionEnabled: settings.autoCompactionEnabled,
    compactionThresholdPercent: settings.compactionThresholdPercent,
    compactionStrategy: settings.compactionStrategy,
    budgetLimitsVersion: 1,
    budgetLimits: {
      maxToolCallsPerTask: taskCount(settings.budgetLimits?.maxToolCallsPerTask),
      maxImagesPerTask: taskCount(settings.budgetLimits?.maxImagesPerTask)
    },
    modelProfiles: profilesFromTemplate(settings.modelProfiles),
    providers: (settings.providers || []).map((provider) => ({
      id: provider.id,
      name: provider.name,
      apiKey: '',
      useCustomBaseUrl: provider.useCustomBaseUrl,
      customBaseUrl: validateEndpointBaseUrl(provider.customBaseUrl).ok ? provider.customBaseUrl : '',
      textApiType: provider.textApiType,
      imageApiType: provider.imageApiType,
      imageDelivery: provider.imageDelivery,
      gateway: provider.gateway,
      usageMapping: provider.gateway === 'custom' ? safeUsageMapping(provider.usageMapping, provider.apiKey) : undefined,
      includeAccountCredits: provider.includeAccountCredits,
      enableTextModels: provider.enableTextModels,
      enableImageModels: provider.enableImageModels,
      models: (provider.models || []).map(({ id, enabled, kind }) => ({ id, enabled, kind }))
    }))
  }
}

/** An imported template may fill an unset ceiling, never remove or raise a local one. */
export function importTaskCounts(config: Record<string, unknown>, existing: AppSettings): Pick<AppSettings, 'budgetLimits'> {
  const raw = record(config.budgetLimits)
  if (config.budgetLimitsVersion !== 1 || !raw) return {}
  const limits = { ...existing.budgetLimits }
  let changed = false
  for (const key of ['maxToolCallsPerTask', 'maxImagesPerTask'] as const) {
    const count = taskCount(raw[key])
    if (count && !taskCount(limits[key])) {
      limits[key] = count
      changed = true
    }
  }
  return changed ? { budgetLimits: limits } : {}
}

function providerFromTemplate(value: unknown): ProviderConfig {
  const template = record(value)
  if (!template || typeof template.id !== 'string' || !template.id.trim() ||
      typeof template.name !== 'string' || !template.name.trim()) {
    throw new Error('Invalid provider template')
  }
  const endpoint = typeof template.customBaseUrl === 'string' ? template.customBaseUrl : ''
  const customBaseUrl = validateEndpointBaseUrl(endpoint)
  if (!customBaseUrl.ok) throw new Error(customBaseUrl.error)
  const imageApiType = String(template.imageApiType ?? 'images')
  if (!IMAGE_TYPES.has(imageApiType)) throw new Error('Unsupported image API type')
  const models: ProviderModelEntry[] = Array.isArray(template.models) ? template.models.flatMap((item) => {
    const model = record(item)
    if (!model || typeof model.id !== 'string' || !model.id.trim()) return []
    const kind = model.kind === 'image' || model.kind === 'both' ? model.kind : 'text'
    return [{ id: model.id, enabled: model.enabled !== false, kind }]
  }) : []
  const gateway = GATEWAYS.find(value => template.gateway === value)
  return {
    id: template.id,
    name: template.name,
    apiKey: '',
    useCustomBaseUrl: template.useCustomBaseUrl === true,
    customBaseUrl: customBaseUrl.normalizedUrl,
    textApiType: template.textApiType === 'chat_completions' || template.textApiType === 'gemini'
      ? template.textApiType : 'responses',
    imageApiType: imageApiType as ImageApiType,
    ...(gateway && { gateway, includeAccountCredits: template.includeAccountCredits === true }),
    ...(gateway === 'custom' && { usageMapping: safeUsageMapping(template.usageMapping) }),
    ...(template.imageDelivery === 'stream' || template.imageDelivery === 'json' ? { imageDelivery: template.imageDelivery } : {}),
    enableTextModels: template.enableTextModels !== false,
    enableImageModels: template.enableImageModels !== false,
    models
  }
}

function sameRoute(a: ProviderConfig, b: ProviderConfig): boolean {
  return (a.gateway || 'auto') === (b.gateway || 'auto') && !!a.includeAccountCredits === !!b.includeAccountCredits &&
    (a.gateway !== 'custom' || a.usageMapping?.path === b.usageMapping?.path) &&
    a.textApiType === b.textApiType && a.imageApiType === b.imageApiType && (a.imageDelivery || 'auto') === (b.imageDelivery || 'auto') &&
    a.useCustomBaseUrl === b.useCustomBaseUrl && (!a.useCustomBaseUrl ||
      validateEndpointBaseUrl(a.customBaseUrl).normalizedUrl === b.customBaseUrl)
}

export function importSafeConfigTemplate(raw: unknown, existing: AppSettings): {
  patch: Pick<AppSettings, 'providers' | 'modelProfiles' | 'budgetLimits'>
  importedProviders: number
} {
  const config = record(raw)
  if (!config || !Array.isArray(config.providers) || (config.schemaVersion !== undefined && config.schemaVersion !== 1)) {
    throw new Error('Invalid config schema: expected an Aritsia configuration with a providers array.')
  }
  const imported = config.providers.map(providerFromTemplate)
  const byId = new Map(existing.providers.map((provider) => [provider.id, provider]))
  for (const provider of imported) {
    const previous = byId.get(provider.id)
    if (previous && !sameRoute(previous, provider)) {
      // An imported route cannot reuse an existing credential for a different destination.
      const base = `${provider.id}_imported`
      let suffix = 1
      let id = base
      while (byId.has(id) && !sameRoute(byId.get(id)!, provider)) id = `${base}_${++suffix}`
      byId.set(id, { ...provider, id, apiKey: byId.get(id)?.apiKey || '' })
    } else {
      byId.set(provider.id, { ...provider, apiKey: previous?.apiKey || '' })
    }
  }
  const modelProfiles = { ...existing.modelProfiles, ...profilesFromTemplate(config.modelProfiles) }
  return { patch: { providers: [...byId.values()], modelProfiles, ...importTaskCounts(config, existing) }, importedProviders: imported.length }
}
