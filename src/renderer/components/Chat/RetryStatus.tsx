import { RefreshCw } from 'lucide-react'
import { t } from '@shared/i18n'
import type { Locale, RetryProgress } from '@shared/types'

export function RetryStatus({ locale, retry }: { locale: Locale; retry: RetryProgress }) {
  return (
    <div role="status" className="min-w-0 space-y-1 text-xs [overflow-wrap:anywhere]">
      <div className="flex items-center gap-1.5 text-ag-warn">
        <RefreshCw aria-hidden className="size-3.5 animate-spin shrink-0" />
        {t(locale, 'retryingStatus', { attempt: retry.attempt, limit: retry.limit })}
      </div>
      <div className="whitespace-pre-wrap select-text text-ag-secondary">
        <span className="text-ag-muted">{t(locale, 'retryReason')} · </span>{retry.reason}
      </div>
    </div>
  )
}
