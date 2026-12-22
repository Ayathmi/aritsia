import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AppSettings, Locale, ModelProfile, ProviderConfig, ProviderModelEntry } from '@shared/types'
import {
  getDefaultImageBaseUrl,
  isImageModelId,
  OFFICIAL_GEMINI_BASE_URL,
  resolveModelProfile
} from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { PROVIDER_PRESETS, detectedProfileEdits, eligibleProviders, mergeProviderEdits, providerSettings } from './provider-data'

function useModelDefaults(settings: AppSettings, providers: ProviderConfig[]) {
  const [defaultTextProviderId, setDefaultTextProviderId] = useState(settings.defaultTextProviderId)
  const [defaultTextModel, setDefaultTextModel] = useState(settings.defaultTextModel)
  const [defaultImageProviderId, setDefaultImageProviderId] = useState(settings.defaultImageProviderId)
  const [defaultImageModel, setDefaultImageModel] = useState(settings.defaultImageModel)
  const choices = eligibleProviders(providers, defaultTextProviderId, defaultImageProviderId)
  function addProvider(id: string) {
    if (!defaultTextProviderId) setDefaultTextProviderId(id)
    if (!defaultImageProviderId) setDefaultImageProviderId(id)
  }
  return {
    addProvider,
    options: {
      ...choices, defaultTextModel, defaultImageModel, setDefaultTextProviderId,
      setDefaultImageProviderId, setDefaultTextModel, setDefaultImageModel
    },
    patch: () => providerSettings(choices, defaultTextModel, defaultImageModel)
  }
}

export function useProviderDraft(settings: AppSettings, locale: Locale) {
  // Only local edits overlay saved providers. Other settings writes return a fresh snapshot.
  const [providerEdits, setProviderEdits] = useState(new Map<string, ProviderConfig | null>())
  const providers = useMemo(() => mergeProviderEdits(settings.providers, providerEdits), [providerEdits, settings.providers])
  const defaults = useModelDefaults(settings, providers)
  const [chosenProviderId, setSelectedProviderId] = useState('')
  const selectedProvider = providers.find((p) => p.id === chosenProviderId) ?? providers[0]
  const selectedProviderId = selectedProvider?.id ?? ''
  const [providerNameMenuOpen, setProviderNameMenuOpen] = useState(false)
  const credentialsEdited = useRef(new Set<string>())
  const [newModelId, setNewModelId] = useState<string>('')
  const [newModelKind, setNewModelKind] = useState<ProviderModelEntry['kind']>('text')
  const [profileEdits, setProfileEdits] = useState<Record<string, ModelProfile>>({})
  const modelProfiles = useMemo(() => ({ ...settings.modelProfiles, ...profileEdits }), [settings.modelProfiles, profileEdits])
  const [expandedModelId, setExpandedModelId] = useState<string>('')
  const [fetching, setFetching] = useState(false)
  const [fetchInfo, setFetchInfo] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [checkingHealth, setCheckingHealth] = useState(false)

  // A new connection invalidates outstanding health and discovery responses.
  const connectionVersion = useRef(0)
  useLayoutEffect(() => {
    connectionVersion.current++
    setFetching(false)
    setCheckingHealth(false)
    setFetchInfo(null)
  }, [selectedProviderId, selectedProvider?.apiKey, selectedProvider?.useCustomBaseUrl,
    selectedProvider?.customBaseUrl, selectedProvider?.textApiType, selectedProvider?.imageApiType])

  const updateSelectedProvider = (updater: (p: ProviderConfig) => ProviderConfig) => {
    // A model list can arrive after a save cleared the draft. Merge into the new saved entry.
    const saved = useAppStore.getState().settings?.providers.find((p) => p.id === selectedProviderId)
    setProviderEdits((prev) => {
      const current = prev.has(selectedProviderId) ? prev.get(selectedProviderId) : saved
      if (!current) return prev
      return new Map(prev).set(selectedProviderId, updater(current))
    })
  }

  const handleAddProvider = () => {
    const id = `prov_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
    const next: ProviderConfig = {
      id,
      name: '',
      apiKey: '',
      useCustomBaseUrl: false,
      customBaseUrl: '',
      textApiType: 'responses',
      imageApiType: 'images',
      enableTextModels: true,
      enableImageModels: true,
      models: []
    }
    setProviderEdits((prev) => new Map(prev).set(id, next))
    setSelectedProviderId(id)
    setExpandedModelId('')
    setFetchInfo(null)
    setProviderNameMenuOpen(true)
    defaults.addProvider(id)
  }

  const handleApplyProviderPreset = (name: string) => {
    const preset = PROVIDER_PRESETS.find((p) => p.name === name)!
    updateSelectedProvider((cur) => ({
      ...cur,
      name: preset.name,
      apiKey: preset.isLocal ? cur.apiKey || 'local' : cur.apiKey,
      useCustomBaseUrl: preset.useCustomBaseUrl,
      customBaseUrl: preset.customBaseUrl,
      textApiType: preset.textApiType,
      imageApiType: preset.imageApiType,
      enableTextModels: preset.imageApiType !== 'comfyui' && preset.imageApiType !== 'sd_webui',
      enableImageModels: preset.name !== 'Ollama',
      models:
        cur.models.length === 0 && preset.defaultModels
          ? structuredClone(preset.defaultModels)
          : cur.models
    }))
    setProviderNameMenuOpen(false)
  }

  const handleDeleteProvider = (id: string) => {
    setProviderEdits((prev) => new Map(prev).set(id, null))
    credentialsEdited.current.delete(id)
    setSelectedProviderId('')
    setFetchInfo(null)
    setExpandedModelId('')
  }

  function includeDetectedProfiles(ids: string[]) {
    // A profile may have been saved while discovery was in flight.
    const saved = useAppStore.getState().settings!.modelProfiles
    setProfileEdits((edits) => detectedProfileEdits(ids, saved, edits))
  }

  const providerBaseUrl = (prov: ProviderConfig) =>
    prov.textApiType === 'gemini' ? OFFICIAL_GEMINI_BASE_URL : getDefaultImageBaseUrl(prov.imageApiType)

  const handleFetchProviderModels = async (prov: ProviderConfig) => {
    const version = connectionVersion.current
    setFetching(true)
    setFetchInfo(null)
    try {
      const res = await window.aritsia.openai.fetchModels(
        {
          apiKey: prov.apiKey.trim(),
          useCustomBaseUrl: prov.useCustomBaseUrl,
          customBaseUrl: prov.customBaseUrl.trim(),
          imageApiType: prov.imageApiType
        },
        providerBaseUrl(prov)
      )
      if (version !== connectionVersion.current) return
      const allIds = Array.from(new Set(res.all)).sort((a, b) => a.localeCompare(b))
      updateSelectedProvider((cur) => {
        const existingMap = new Map(cur.models.map((m) => [m.id, m]))
        for (const mid of allIds) {
          if (!existingMap.has(mid)) {
            existingMap.set(mid, {
              id: mid,
              enabled: true,
              kind: isImageModelId(mid) ? 'image' : 'text'
            })
          }
        }
        return { ...cur, models: Array.from(existingMap.values()) }
      })
      // Best-effort auto-fill 2024+ known text model context lengths (leaves unknown models blank)
      includeDetectedProfiles(allIds)
      const imgCount = allIds.filter((id) => isImageModelId(id)).length
      setFetchInfo({
        kind: 'ok',
        text: t(locale, 'fetchModelsSuccess', {
          text: allIds.length - imgCount,
          image: imgCount
        })
      })
    } catch (err) {
      if (version !== connectionVersion.current) return
      setFetchInfo({
        kind: 'err',
        text: t(locale, 'fetchModelsError', {
          error: err instanceof Error ? err.message : String(err)
        })
      })
    } finally {
      if (version === connectionVersion.current) setFetching(false)
    }
  }

  const handleManualAddModel = () => {
    const id = newModelId.trim()
    if (!id || !selectedProvider) return
    updateSelectedProvider((cur) => {
      if (cur.models.some((m) => m.id === id)) return cur
      return {
        ...cur,
        models: [{ id, enabled: true, kind: newModelKind }, ...cur.models]
      }
    })
    if (newModelKind !== 'image') {
      includeDetectedProfiles([id])
    }
    setNewModelId('')
  }

  const updateModelProfileById = (
    modelId: string,
    updater: (prev: ModelProfile) => ModelProfile
  ) => {
    setProfileEdits((prev) => ({
      ...prev,
      [modelId]: updater(resolveModelProfile(modelId, { ...settings.modelProfiles, ...prev }))
    }))
  }

  const handleCheckProviderHealth = async (prov: ProviderConfig) => {
    if (!window.aritsia.openai.checkProviderHealth) return
    const version = connectionVersion.current
    setCheckingHealth(true)
    setFetchInfo(null)
    try {
      const res = await window.aritsia.openai.checkProviderHealth(
        {
          apiKey: prov.apiKey.trim(),
          useCustomBaseUrl: prov.useCustomBaseUrl,
          customBaseUrl: prov.customBaseUrl.trim(),
          imageApiType: prov.imageApiType
        },
        providerBaseUrl(prov)
      )
      if (version !== connectionVersion.current) return

      const statusCode = res.httpStatus ?? (res.ok ? 200 : 0)
      const latency = res.latencyMs ?? 0
      const infoText = res.ok ? 'OK' : res.message || res.status || 'ERROR'
      const formatted =
        locale === 'zh_CN'
          ? `测试${res.ok ? '成功' : '失败'}！返回码为${statusCode}，延迟为${latency} ms：${infoText}`
          : `Test ${res.ok ? 'succeeded' : 'failed'}! Return code ${statusCode}, latency ${latency} ms: ${infoText}`
      setFetchInfo({
        kind: res.ok ? 'ok' : 'err',
        text: formatted
      })
    } catch (err) {
      if (version !== connectionVersion.current) return
      const errMsg = err instanceof Error ? err.message : String(err)
      setFetchInfo({
        kind: 'err',
        text:
          locale === 'zh_CN'
            ? `测试失败！返回码为0，延迟为0 ms：${errMsg}`
            : `Test failed! Return code 0, latency 0 ms: ${errMsg}`
      })
    } finally {
      if (version === connectionVersion.current) setCheckingHealth(false)
    }
  }

  function selectProvider(id: string) {
    setSelectedProviderId(id)
    setExpandedModelId('')
    setFetchInfo(null)
    setProviderNameMenuOpen(false)
  }

  function setApiKey(apiKey: string) {
    credentialsEdited.current.add(selectedProviderId)
    updateSelectedProvider((p) => ({ ...p, apiKey }))
  }

  function saved() {
    setProviderEdits((current) => current === providerEdits ? new Map() : current)
    setProfileEdits((current) => current === profileEdits ? {} : current)
    credentialsEdited.current.clear()
  }

  return {
    dirty: providerEdits.size > 0 || Object.keys(profileEdits).length > 0,
    saved,
    patch: (profiles = modelProfiles) => ({ ...defaults.patch(), modelProfiles: profiles }),
    verifySecrets: () => providers.some((p) => credentialsEdited.current.has(p.id) && p.apiKey.trim().length > 0),
    defaults: defaults.options,
    editor: {
      providers, selectedProvider, selectedProviderId, selectProvider, handleAddProvider, handleDeleteProvider,
      providerNameMenuOpen, setProviderNameMenuOpen, handleApplyProviderPreset, setApiKey, updateSelectedProvider,
      models: {
        newModelId, setNewModelId, newModelKind, setNewModelKind, expandedModelId, setExpandedModelId,
        checkingHealth, fetching, fetchInfo, handleCheckProviderHealth, handleFetchProviderModels,
        handleManualAddModel, modelProfiles, updateModelProfileById
      }
    }
  }
}

export type ProviderDraft = ReturnType<typeof useProviderDraft>
export type SaveSettings = (profiles?: Record<string, ModelProfile>) => Promise<boolean>
