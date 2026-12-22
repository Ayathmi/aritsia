import { useState } from 'react'
import { useAppStore } from '../../store/useAppStore'
import { useGeneralDraft } from './useGeneralDraft'
import { useProviderDraft, type SaveSettings } from './useProviderDraft'
import { useBuiltInTools } from './BuiltInToolSettings'
import { useMcpSettings } from './useMcpSettings'

// Drafts stay mounted while the selected tab changes, including on mobile detail return.
export function useSettingsDraft() {
  const settings = useAppStore((s) => s.settings)!
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const [saving, setSaving] = useState(false)
  const general = useGeneralDraft(settings)
  const providers = useProviderDraft(settings, general.locale)
  const tools = useBuiltInTools(settings)
  const mcp = useMcpSettings(settings, general.locale)

  const saveDraft: SaveSettings = async (profiles) => {
    if (saving) return false
    setSaving(true)
    try {
      await updateSettings({
        ...general.patch(),
        ...providers.patch(profiles),
        ...tools.values,
        mcpServers: mcp.mcpServers
      }, { verifySecrets: providers.verifySecrets() })
      providers.saved()
      return true
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  return { general, providers, tools, mcp, saving, saveDraft }
}
