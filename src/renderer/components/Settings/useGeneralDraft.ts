import { useState } from 'react'
import type { AppSettings, Locale, TaskRoutingConfig } from '@shared/types'

function normalizeRouting(taskRouting: TaskRoutingConfig): TaskRoutingConfig {
  const text = (taskRouting.failoverTextList || []).filter((x) => (x.model || '').trim())
  const image = (taskRouting.failoverImageList || []).filter((x) => (x.model || '').trim())
  return {
    ...taskRouting,
    failoverTextList: text,
    failoverImageList: image,
    failoverText: text[0],
    failoverImage: image[0]
  }
}

export function useGeneralDraft(settings: AppSettings) {
  const [localeDraft, setLocaleDraft] = useState<Locale>()
  const locale = localeDraft ?? settings.locale
  const [taskRouting, setTaskRouting] = useState<TaskRoutingConfig>(() => {
    const routing = settings.taskRouting || {}
    return {
      ...routing,
      failoverTextList: routing.failoverTextList ?? (routing.failoverText?.model ? [routing.failoverText] : []),
      failoverImageList: routing.failoverImageList ?? (routing.failoverImage?.model ? [routing.failoverImage] : [])
    }
  })
  const [fields, setFields] = useState({
    stabEnabled: settings.stabilizer.enabled,
    stabStrength: settings.stabilizer.strength,
    applyStylesDefault: settings.applyPsdStylesByDefault,
    minimizeToTray: settings.minimizeToTray ?? true,
    enableSystemNotifications: settings.enableSystemNotifications ?? true,
    expandMessageDetails: settings.expandMessageDetails ?? false,
    autoMergePsdInAutoMode: settings.autoMergePsdInAutoMode ?? true,
    autoCompactionEnabled: settings.autoCompactionEnabled ?? true,
    compactionThresholdPercent: settings.compactionThresholdPercent ?? 90
  })
  function edit(patch: Partial<typeof fields>) {
    setFields((prev) => ({ ...prev, ...patch }))
  }
  function patch() {
    const { stabEnabled, stabStrength, applyStylesDefault, compactionThresholdPercent, ...behavior } = fields
    return {
      locale,
      ...behavior,
      stabilizer: { enabled: stabEnabled, strength: stabStrength },
      applyPsdStylesByDefault: applyStylesDefault,
      compactionThresholdPercent: Math.max(30, Math.min(99, compactionThresholdPercent || 90)),
      taskRouting: normalizeRouting(taskRouting)
    }
  }

  return { locale, setLocaleDraft, fields, edit, routing: { taskRouting, setTaskRouting }, patch }
}

export type GeneralDraft = ReturnType<typeof useGeneralDraft>
