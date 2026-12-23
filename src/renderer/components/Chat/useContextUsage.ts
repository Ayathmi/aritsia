import { useEffect, useState } from 'react'
import type { Session, SubAgentSession, TimelineItem, Workspace } from '@shared/types'
import { estimateNextContext } from '../../../core/context-tokens'
import { useAppStore } from '../../store/useAppStore'

/** Show the latest provider count. While drafting, estimate the actual next prompt instead. */
export function useContextUsage(
  workspace: Workspace, session: Session, subAgent: SubAgentSession | null, model: string, running: boolean
) {
  const settings = useAppStore((s) => s.settings)!
  const prompt = useAppStore((s) => s.composerMode === 'text' ? s.composerPrompt : '')
  const attachments = useAppStore((s) => s.composerMode === 'text' ? s.composerAttachments : undefined)
  const owner = subAgent ?? session
  const items = owner.items
  const last = items.at(-1)
  const providerUsage = !last?.model || last.model === model ? last?.usage : undefined
  const draft = Boolean(prompt.trim() || attachments?.length)
  const needsEstimate = !running && (draft || (!providerUsage?.contextTokens && items.length > 0))
  const [preview, setPreview] = useState<{ id: string; model: string; tokens: number }>()
  const mode = session.controlMode
  const activeGoal = session.iterationGoal
  useEffect(() => {
    if (!needsEstimate) {
      setPreview(undefined)
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      const user: TimelineItem = {
        role: 'user', mode: 'text', id: 'draft', createdAt: 0, content: prompt, attachments
      }
      const platform = window.aritsia.platform
      const tokens = await estimateNextContext(draft ? [...items, user] : items, model, settings, {
        workspace, controlMode: mode, activeGoal, enableAdobeTools: platform === 'win32' || platform === 'darwin'
      })
      if (!cancelled) setPreview({ id: owner.id, model, tokens })
    }, 220)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [activeGoal, attachments, draft, items, mode, model, needsEstimate, owner.id, prompt, settings, workspace])
  if (needsEstimate && preview?.id === owner.id && preview.model === model) {
    return { tokens: preview.tokens, estimated: true }
  }
  return {
    tokens: providerUsage?.contextTokens ?? owner.contextUsedTokens ?? 0,
    estimated: providerUsage?.contextEstimated ?? Boolean(owner.contextUsedTokens)
  }
}
