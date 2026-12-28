import type { ComposerSlice, GetAppState, SetAppState } from './app-state'
import { t } from '@shared/i18n'
import { emptyComposer } from './composer-drafts'
import { captureOriginalSourceAttachments, isImageReference } from './request-context'

export function createComposerSlice(set: SetAppState, get: GetAppState): ComposerSlice {
  return {
    ...emptyComposer(),

    setAdvancedImageOptions: (open) => set({ advancedImageOptions: open }),

    setComposerMode: (mode) => set({ composerMode: mode }),

    setControlMode: async (mode) => {
      const st = get()
      const activeSess = st.sessions.find((s) => s.id === st.activeSessionId)
      if (activeSess) {
        const updated = { ...activeSess, controlMode: mode }
        set({ sessions: st.sessions.map((s) => s.id === updated.id ? updated : s) })
        await window.aritsia.session.save(updated)
      } else {
        set({ draftControlMode: mode })
      }
    },

    referenceOriginalImages: (sessionId) => {
      const st = get()
      const sess = st.sessions.find((s) => s.id === sessionId)
      if (!sess) return
      let originals = sess.originalSourceAttachments?.filter(isImageReference) ?? []
      if (originals.length === 0) {
        for (const it of sess.items) {
          if (it.role === 'user' && it.attachments && it.attachments.length > 0) {
            originals = captureOriginalSourceAttachments(undefined, it.attachments) ?? []
            if (originals.length) break
          }
        }
      }
      const locale = st.settings?.locale ?? 'zh_CN'
      if (originals.length === 0) {
        st.showToast(t(locale, 'noOriginalImageToast'))
        return
      }
      const existingPaths = new Set(st.composerAttachments.map((a) => a.path))
      const toAdd = originals
        .filter((a) => !existingPaths.has(a.path))
        .map((a) => ({ ...a, id: `att_orig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` }))
      if (toAdd.length > 0) {
        set((prev) => ({
          composerAttachments: [...prev.composerAttachments, ...toAdd]
        }))
      }
      st.showToast(t(locale, 'originalImageAttachedToast'))
    },

    setComposerPrompt: (text) => set({ composerPrompt: text }),

    extractPromptToComposer: (selectedText) => {
      const cleaned = selectedText.trim()
      if (!cleaned) return
      // Per spec: extracts selected text into composer input (image prompt mode), does NOT send!
      set({
        composerMode: 'image',
        composerPrompt: cleaned
      })
    },

    addAttachments: (items) =>
      set((st) => ({
        composerAttachments: [...st.composerAttachments, ...items]
      })),

    updateAttachment: (id, patch) =>
      set((st) => ({
        composerAttachments: st.composerAttachments.map((a) =>
          a.id === id ? { ...a, ...patch } : a
        )
      })),

    removeAttachment: (id) =>
      set((st) => ({
        composerAttachments: st.composerAttachments.filter((a) => a.id !== id)
      })),

    clearAttachments: () => set({ composerAttachments: [] }),

    setImageOptions: (patch) =>
      set((st) => ({
        imageSize: patch.size ?? st.imageSize,
        imageQuality: patch.quality ?? st.imageQuality,
        imageBackground: patch.background ?? st.imageBackground,
        geminiLayerMode: 'geminiLayerMode' in patch ? patch.geminiLayerMode : st.geminiLayerMode,
        imageCount: patch.n ?? st.imageCount,
        imageNegativePrompt:
          patch.negativePrompt !== undefined ? patch.negativePrompt : st.imageNegativePrompt,
        imageSeed: 'seed' in patch ? patch.seed : st.imageSeed
      }))
  }
}
