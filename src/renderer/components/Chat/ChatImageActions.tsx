import { useState } from 'react'
import { Copy, Download } from 'lucide-react'
import type { Locale } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { captureChatImagePng, copyChatImage } from '../../utils/chat-content-image'

export function ChatImageActions({
  source, locale, canExport = true
}: { source: string; locale: Locale; canExport?: boolean }) {
  const workspaceId = useAppStore((s) => s.activeWorkspaceId)
  const showToast = useAppStore((s) => s.showToast)
  const [busy, setBusy] = useState(false)
  const zh = locale === 'zh_CN'
  const copyLabel = zh ? '复制图片' : 'Copy image'
  const exportLabel = zh ? '导出 PNG' : 'Export PNG'

  const run = async (action: 'copy' | 'export') => {
    setBusy(true)
    try {
      const dataUrl = await captureChatImagePng(source)
      if (action === 'copy') {
        await copyChatImage(dataUrl)
        showToast(zh ? '图片已复制' : 'Image copied')
        return
      }
      const result = await window.aritsia.art.exportDataUrlPng({
        workspaceId: workspaceId || '',
        dataUrl,
        suggestedName: 'chat-image.png'
      })
      if (!result.canceled) showToast(zh ? '图片已保存' : 'Image saved')
    } catch {
      showToast(zh ? '操作失败，无法读取或保存该图片' : 'Could not read or save this image')
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="inline-flex items-center gap-1 self-end">
      <button type="button" aria-label={copyLabel} title={copyLabel} disabled={busy}
        onClick={() => void run('copy')} className="ag-message-action">
        <Copy className="size-3.5" />
      </button>
      {canExport && (
        <button type="button" aria-label={exportLabel} title={exportLabel} disabled={busy}
          onClick={() => void run('export')} className="ag-message-action">
          <Download className="size-3.5" />
        </button>
      )}
    </span>
  )
}
