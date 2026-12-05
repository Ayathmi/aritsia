import React, { useMemo, useState } from 'react'
import { marked } from 'marked'
import {
  ChevronDown,
  ChevronRight,
  Brain,
  AlertCircle,
  RefreshCw,
  Layers,
  Gauge,
  Wrench,
  CheckCircle2,
  Loader2
} from 'lucide-react'
import type { TimelineItem } from '@shared/types'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { VendorIcon } from '../ui/VendorIcon'

marked.setOptions({ breaks: true, gfm: true })

interface MessageItemProps {
  item: TimelineItem
  onContextMenuText: (e: React.MouseEvent, selectedText: string) => void
  onOpenImageLightbox: (path: string) => void
}

export const MessageItem: React.FC<MessageItemProps> = ({
  item,
  onContextMenuText,
  onOpenImageLightbox
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const [reasoningOpen, setReasoningOpen] = useState(Boolean(item.isReasoningActive))

  const htmlContent = useMemo(() => {
    if (!item.content) return ''
    try {
      return marked.parse(item.content) as string
    } catch {
      return item.content
    }
  }, [item.content])

  const handleContextMenu = (e: React.MouseEvent) => {
    const sel = window.getSelection()?.toString() || ''
    if (sel.trim().length > 0) {
      e.preventDefault()
      onContextMenuText(e, sel)
    }
  }

  if (item.role === 'user') {
    return (
      <div className="flex justify-end animate-ag-fade-up">
        <div className="max-w-[78%] rounded-[20px] p-1.5 bg-[#15151a] border border-white/[0.08]">
          <div className="rounded-[14px] bg-[#1b1b21] border border-white/[0.05] px-4 py-2.5 space-y-2.5">
            {item.attachments && item.attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {item.attachments.map((att) => {
                  const imgSrc = window.aritsia.toFileUrl(att.selection?.extractedPath || att.path)
                  return (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() =>
                        onOpenImageLightbox(att.selection?.extractedPath || att.path)
                      }
                      className="group flex items-center gap-2 p-1.5 pr-2.5 rounded-[11px] bg-[#111115] border border-white/[0.07] hover:border-white/[0.15] transition text-left"
                    >
                      <div className="w-9 h-9 rounded-[7px] bg-checkerboard overflow-hidden flex items-center justify-center shrink-0">
                        {imgSrc ? (
                          <img
                            src={imgSrc}
                            alt={att.name}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Layers className="w-4 h-4 text-ag-secondary" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11.5px] text-white truncate max-w-[160px]">
                          {att.name}
                        </div>
                        <div className="text-[10px] text-ag-muted">
                          {att.width && att.height ? `${att.width}×${att.height}` : att.kind}
                          {att.is8BitPng ? ' · 8-bit' : ''}
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {item.content && (
              <div
                onContextMenu={handleContextMenu}
                className="text-[13.5px] leading-relaxed text-white whitespace-pre-wrap select-text"
              >
                {item.content}
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Antigravity screenshot aesthetic: Assistant prose flows cleanly directly on the pitch-black canvas!
  const delayLabel =
    item.retryDelayMs === 0
      ? t(locale, 'retryImmediate')
      : t(locale, 'retrySeconds', { sec: Math.round((item.retryDelayMs || 0) / 1000) })

  return (
    <div className="flex justify-start animate-ag-fade-up">
      <div className="w-full space-y-2.5">
        {/* Subtle model + metrics header */}
        <div className="flex items-center gap-2 text-[11.5px] text-ag-muted">
          <VendorIcon modelId={item.model || ''} className="w-3.5 h-3.5" />
          <span className="text-ag-secondary font-medium">{item.model || 'Aritsia'}</span>

          {item.usage?.tokensPerSecond ? (
            <span className="flex items-center gap-1 text-[11px] text-ag-muted">
              <Gauge className="w-3 h-3" />
              {item.usage.tokensPerSecond} {t(locale, 'tokensPerSec')}
            </span>
          ) : null}

          {item.usage?.totalTokens ? (
            <span className="text-[11px] text-ag-muted">
              · {item.usage.totalTokens.toLocaleString()} tok
            </span>
          ) : null}
        </div>

        {/* Reasoning Accordion — Concentric nested rounded box */}
        {(item.reasoning || item.isReasoningActive) && (
          <div className="rounded-[16px] p-1 bg-[#141418] border border-white/[0.08]">
            <div className="rounded-[12px] bg-[#0e0e12] border border-white/[0.05] overflow-hidden">
              <button
                type="button"
                onClick={() => setReasoningOpen((v) => !v)}
                className="w-full px-3.5 py-2 flex items-center gap-2 text-[12px] text-ag-secondary hover:text-white transition"
              >
                {reasoningOpen ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                <Brain className="w-3.5 h-3.5 text-ag-secondary" />
                <span>
                  {item.isReasoningActive
                    ? t(locale, 'reasoningActive')
                    : t(locale, 'reasoningTitle')}
                </span>
                {item.isReasoningActive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-ag-pulse ml-1" />
                )}
              </button>
              {reasoningOpen && item.reasoning && (
                <div
                  onContextMenu={handleContextMenu}
                  className="px-4 pb-3 pt-1 text-[12.5px] leading-relaxed text-ag-secondary whitespace-pre-wrap border-t border-white/[0.06] select-text"
                >
                  {item.reasoning}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Safe Agent Tool Activity Cards */}
        {item.toolCalls && item.toolCalls.length > 0 && (
          <div className="space-y-1.5">
            {item.toolCalls.map((tc) => {
              const labelKey = `tool_${tc.name}` as TranslationKey
              const toolLabel = t(locale, labelKey)
              return (
                <div
                  key={tc.id}
                  className="p-1 rounded-[14px] bg-[#141418] border border-white/[0.08]"
                >
                  <div className="px-3 py-2 rounded-[10px] bg-[#0e0e12] border border-white/[0.05] flex items-center justify-between gap-3 text-[12px]">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      {tc.status === 'running' ? (
                        <Loader2 className="w-3.5 h-3.5 text-ag-accent animate-spin shrink-0" />
                      ) : tc.status === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      )}
                      <Wrench className="w-3 h-3 text-ag-muted shrink-0" />
                      <span className="text-white font-medium shrink-0">{toolLabel}</span>
                      {tc.argsSummary && (
                        <span className="text-ag-muted truncate">{tc.argsSummary}</span>
                      )}
                    </div>
                    {(tc.resultSummary || tc.error) && (
                      <span
                        className={`text-[11px] shrink-0 max-w-[220px] truncate ${
                          tc.status === 'error' ? 'text-red-300' : 'text-ag-secondary'
                        }`}
                      >
                        {tc.error || tc.resultSummary}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Retry Status Banner */}
        {item.retryAttempt && (
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[12px] text-amber-200">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>
              {t(locale, 'retryingStatus', {
                attempt: item.retryAttempt,
                delay: delayLabel
              })}
            </span>
          </div>
        )}

        {/* Assistant Markdown Content directly on pure dark Antigravity canvas */}
        {(item.content || item.isStreaming) && (
          <div onContextMenu={handleContextMenu} className="py-0.5 select-text">
            {item.content ? (
              <div className="ag-markdown" dangerouslySetInnerHTML={{ __html: htmlContent }} />
            ) : (
              <div className="flex items-center gap-1.5 py-2 text-ag-muted text-[12.5px]">
                <span className="w-1.5 h-1.5 rounded-full bg-white/75 animate-bounce" />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-white/75 animate-bounce"
                  style={{ animationDelay: '120ms' }}
                />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-white/75 animate-bounce"
                  style={{ animationDelay: '240ms' }}
                />
              </div>
            )}
          </div>
        )}

        {/* Inline images */}
        {item.images && item.images.length > 0 && (
          <div className="grid grid-cols-2 gap-3 pt-1">
            {item.images.map((img) => (
              <button
                key={img.id}
                type="button"
                onClick={() => onOpenImageLightbox(img.path)}
                className="rounded-xl overflow-hidden bg-checkerboard border border-ag-border hover:border-white/25 transition"
              >
                <img
                  src={window.aritsia.toFileUrl(img.path)}
                  alt="Inline generated"
                  className="w-full max-h-[300px] object-contain"
                />
              </button>
            ))}
          </div>
        )}

        {/* Error Display */}
        {item.error && !item.retryAttempt && (
          <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-[12.5px] text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-all">{item.error}</span>
          </div>
        )}
      </div>
    </div>
  )
}
