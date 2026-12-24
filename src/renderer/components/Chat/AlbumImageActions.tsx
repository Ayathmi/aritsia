import { useState } from 'react'
import { Copy, Download, Layers, Loader2, Paperclip, Share2, TextQuote } from 'lucide-react'
import { t } from '@shared/i18n'
import type { Locale } from '@shared/types'
import { basename } from '../../../core/path-utils'
import { useAppStore } from '../../store/useAppStore'
import { captureChatImagePng, copyChatImage } from '../../utils/chat-content-image'
import { imageAttachment, type AlbumEntry } from './image-album'

interface Props {
  entry: AlbumEntry
  workspaceId: string
  locale: Locale
  dismissMenu?: () => void
  onAttached?: () => void
  attachToMain?: () => void
}

export function AlbumImageActions({ entry, workspaceId, locale, dismissMenu, onAttached, attachToMain }: Props) {
  const { item, image, prompt } = entry
  const zh = locale === 'zh_CN'
  const showToast = useAppStore(s => s.showToast)
  const addAttachments = useAppStore(s => s.addAttachments)
  const [busy, setBusy] = useState<string>()
  const art = window.aritsia.art
  const share = window.aritsia.platform === 'android' && art.shareImage
  const originalPrompt = prompt || image.revisedPrompt

  const save = async (svg?: string) => {
    const suggestedName = basename(svg ?? image.path)
    const result = svg
      ? await art.exportLayeredSvg({ workspaceId, svgPath: svg })
      : await art.exportPng({
          workspaceId, imagePath: image.path, suggestedName,
          model: image.receipt?.model || item.model, prompt: originalPrompt
        })
    if (!result.canceled) showToast(t(locale, 'imageSavedToast', { path: result.outputPath || suggestedName }))
  }
  const actions = [
    { label: zh ? '另存为' : 'Save as', Icon: Download, run: () => save() },
    ...(image.layeredSvgPath ? [
      { label: t(locale, 'saveLayeredSvgBtn'), Icon: Layers, run: () => save(image.layeredSvgPath) }
    ] : []),
    { label: zh ? '复制图片' : 'Copy image', Icon: Copy, run: async () => {
      await copyChatImage(await captureChatImagePng(window.aritsia.toFileUrl(image.path)))
      showToast(zh ? '图片已复制' : 'Image copied')
    } },
    { label: attachToMain ? (zh ? '附加到主会话' : 'Attach to main chat') : (zh ? '附加到对话框' : 'Attach to chat'),
      Icon: Paperclip, run: () => {
      attachToMain?.()
      addAttachments([imageAttachment(image)])
      onAttached?.()
    } },
    ...(originalPrompt ? [
      { label: zh ? '复制提示词' : 'Copy prompt', Icon: TextQuote, run: async () => {
        await navigator.clipboard.writeText(originalPrompt)
        showToast(zh ? '提示词已复制' : 'Prompt copied')
      } }
    ] : []),
    ...(share ? [
      { label: zh ? '分享图像' : 'Share image', Icon: Share2, run: () => share({ path: image.path }) }
    ] : [])
  ]

  return <>{actions.map(({ label, Icon, run }) => (
    <button
      key={label}
      type="button"
      role={dismissMenu ? 'menuitem' : undefined}
      data-menu-row={dismissMenu ? '' : undefined}
      className={dismissMenu ? 'ag-menu-item' : 'ag-toolbar-action'}
      disabled={!!busy}
      onClick={async () => {
        dismissMenu?.()
        setBusy(label)
        try { await run() }
        catch (error) { showToast(error instanceof Error ? error.message : String(error)) }
        finally { setBusy(undefined) }
      }}
    >
      {busy === label ? <Loader2 size={16} className="animate-spin" /> : <Icon size={16} aria-hidden />}
      {label}
    </button>
  ))}</>
}
