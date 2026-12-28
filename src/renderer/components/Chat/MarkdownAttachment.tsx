import { FileText, X } from 'lucide-react'
import { useState } from 'react'
import { t } from '@shared/i18n'
import type { AttachmentItem, Locale } from '@shared/types'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { ChatDialog } from './ChatDialog'
import { MarkdownRenderer } from './MarkdownRenderer'

interface MarkdownAttachmentProps {
  attachment: AttachmentItem
  locale: Locale
  onRemove?: () => void
}

export function MarkdownAttachment({ attachment, locale, onRemove }: MarkdownAttachmentProps) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  useAndroidBackHandler(open, close)
  const label = t(locale, 'markdownPreview')
  return (
    <div className="flex min-w-0 max-w-[min(300px,100%)] items-center rounded-xl bg-ag-elevated">
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
        className="app-no-drag ag-menu-item min-w-0 flex-1 text-left" title={attachment.name}>
        <FileText className="size-5 shrink-0 text-ag-accent" aria-hidden />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium text-ag-text">{attachment.name}</span>
          <span className="block text-xs text-ag-secondary">{label}</span>
        </span>
      </button>
      {onRemove && (
        <button type="button" onClick={onRemove} className="md-icon-button md-compact shrink-0"
          aria-label={(locale === 'zh_CN' ? '移除附件 ' : 'Remove attachment ') + attachment.name}>
          <X size={14} />
        </button>
      )}
      {open && (
        <ChatDialog icon={FileText} title={attachment.name} className="max-w-3xl" onClose={close}>
          <div className="min-h-0 overflow-auto overscroll-contain px-4 pb-4 sm:px-6 sm:pb-6">
            <MarkdownRenderer variant="attachment" locale={locale} text={attachment.markdownText!} />
          </div>
        </ChatDialog>
      )}
    </div>
  )
}
