import React, { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Brain,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  Layers,
  Gauge,
  Wrench,
  CheckCircle2,
  Loader2,
  Terminal,
  Image as ImageIcon,
  MessageCircleQuestion,
  Send,
  SkipForward,
  Archive,
  Info,
  FileText,
  FileSpreadsheet,
  Presentation,
  Pin,
  Copy,
  Check,
  GitFork
} from 'lucide-react'
import type {
  AskQuestionState,
  AssistantContentBlock,
  AttachmentItem,
  Locale,
  TimelineItem,
  ToolCallRecord
} from '@shared/types'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { VendorIcon } from '../ui/VendorIcon'
import { MarkdownRenderer } from './MarkdownRenderer'

interface MessageItemProps {
  item: TimelineItem
  onContextMenuText: (e: React.MouseEvent, selectedText: string) => void
  onOpenImageLightbox: (path: string) => void
  onOpenOfficeDoc?: (attachment: AttachmentItem) => void
  onTogglePin?: (itemId: string) => void
  onForkMessage?: (itemId: string) => void
}

/** Item #2: Flat expandable reasoning block directly on the canvas (NO rounded rectangle wrapper) */
const FlatReasoningBlock: React.FC<{
  text: string
  active?: boolean
  locale: Locale
  onContextMenu: (e: React.MouseEvent) => void
}> = ({ text, active, locale, onContextMenu }) => {
  const [expanded, setExpanded] = useState(Boolean(active))

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1.5 text-[12px] text-ag-muted hover:text-ag-text transition py-0.5 select-none"
      >
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        )}
        <Brain className="w-3.5 h-3.5 shrink-0" />
        <span>{active ? t(locale, 'reasoningActive') : t(locale, 'reasoningTitle')}</span>
        {active && <span className="w-1.5 h-1.5 rounded-full bg-white/80 animate-ag-pulse ml-0.5" />}
      </button>

      {expanded && text && (
        <div className="mt-1 ml-1.5 pl-3.5 border-l border-white/[0.1]">
          <MarkdownRenderer
            text={text}
            streaming={Boolean(active)}
            variant="reasoning"
            locale={locale}
            onContextMenu={onContextMenu}
          />
        </div>
      )}
    </div>
  )
}

/** Item #3: Expandable tool call inspector with raw command, output log, exit code, final result & images */
const ToolCallInspectorRow: React.FC<{
  tc: ToolCallRecord
  locale: Locale
  onOpenImageLightbox: (path: string) => void
}> = ({ tc, locale, onOpenImageLightbox }) => {
  const hasImages = Boolean(tc.previewImages && tc.previewImages.length > 0)
  const [expanded, setExpanded] = useState(hasImages)

  const isExternalMcp = tc.name.startsWith('mcp__')
  const toolLabel = isExternalMcp
    ? `MCP · ${tc.name.split('__').slice(2).join('__') || tc.name}`
    : t(locale, `tool_${tc.name}` as TranslationKey)

  const statusText =
    tc.status === 'running'
      ? locale === 'zh_CN'
        ? '运行中...'
        : 'Running...'
      : tc.interrupted
        ? locale === 'zh_CN'
          ? '已中断'
          : 'Interrupted'
        : tc.status === 'completed'
          ? t(locale, 'toolSucceeded')
          : t(locale, 'toolFailed')

  const exitBadge =
    tc.exitCode !== undefined ? t(locale, 'toolExitCode', { code: tc.exitCode }) : null

  return (
    <div className="rounded-xl bg-[#111216] border border-white/[0.08] overflow-hidden text-[12px]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-ag-muted shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-ag-muted shrink-0" />
          )}
          {tc.status === 'running' ? (
            <Loader2 className="w-3.5 h-3.5 text-ag-accent animate-spin shrink-0" />
          ) : tc.interrupted ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
          ) : tc.status === 'completed' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
          )}
          <Wrench className="w-3 h-3 text-ag-muted shrink-0" />
          <span className="text-white font-medium shrink-0">{toolLabel}</span>
          {tc.argsSummary && <span className="text-ag-muted truncate">{tc.argsSummary}</span>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hasImages && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.06] text-[10.5px] text-ag-secondary">
              <ImageIcon className="w-3 h-3" />
              <span>{tc.previewImages!.length}</span>
            </span>
          )}
          {tc.status !== 'running' && (
            <span
              className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
                tc.interrupted
                  ? 'bg-amber-500/15 text-amber-300'
                  : tc.status === 'error'
                    ? 'bg-red-500/15 text-red-300'
                    : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {statusText}
              {exitBadge ? ` (${exitBadge})` : ''}
            </span>
          )}
        </div>
      </button>

      {expanded && (
        <div className="px-3.5 pb-3 pt-2.5 border-t border-white/[0.06] space-y-2.5 bg-[#0c0d11]/80">
          {/* Raw Invocation Command / Arguments */}
          {(tc.rawCommand || tc.argsSummary) && (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-ag-muted">
                <Terminal className="w-3 h-3" />
                <span>{t(locale, 'toolRawCommand')}</span>
              </div>
              <pre className="p-2.5 rounded-lg bg-[#09090d] border border-white/[0.06] text-[11.5px] text-ag-text font-mono whitespace-pre-wrap break-all max-h-[180px] overflow-auto select-text">
                {tc.rawCommand || tc.argsSummary}
              </pre>
            </div>
          )}

          {/* Output Log */}
          {(tc.outputLog || tc.resultSummary || tc.error) && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ag-muted">
                {t(locale, 'toolOutputLog')}
              </div>
              <pre
                className={`p-2.5 rounded-lg bg-[#09090d] border border-white/[0.06] text-[11.5px] font-mono whitespace-pre-wrap break-all max-h-[240px] overflow-auto select-text ${
                  tc.status === 'error' ? 'text-red-300/90' : 'text-ag-secondary'
                }`}
              >
                {tc.outputLog || tc.error || tc.resultSummary}
              </pre>
            </div>
          )}

          {/* Final Result Summary */}
          <div className="flex items-center justify-between gap-2 text-[11.5px] pt-0.5">
            <span className="text-ag-muted">{t(locale, 'toolFinalResult')}</span>
            <span
              className={`font-medium ${
                tc.status === 'error'
                  ? 'text-red-300'
                  : tc.status === 'completed'
                    ? 'text-emerald-300'
                    : 'text-ag-accent'
              }`}
            >
              {tc.finalResult ||
                `${statusText}${exitBadge ? ` · ${exitBadge}` : ''}`}
            </span>
          </div>

          {/* Inline Image Previews (e.g., Illustrator/Photoshop canvas screenshots, generated art) */}
          {tc.previewImages && tc.previewImages.length > 0 && (
            <div className="pt-1 grid grid-cols-2 sm:grid-cols-3 gap-2">
              {tc.previewImages.map((imgPath, idx) => (
                <button
                  key={`${tc.id}_img_${idx}`}
                  type="button"
                  onClick={() => onOpenImageLightbox(imgPath)}
                  className="group relative rounded-lg overflow-hidden bg-checkerboard border border-white/[0.1] hover:border-white/30 transition"
                >
                  <img
                    src={window.aritsia.toFileUrl(imgPath)}
                    alt={`Tool preview ${idx + 1}`}
                    className="w-full max-h-[200px] object-contain"
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** Item #17: Interactive Ask tool card with N model options + 1 custom user input + Submit & Skip + Unread Dot */
const AskQuestionCard: React.FC<{
  ask: AskQuestionState
  locale: Locale
}> = ({ ask, locale }) => {
  const answerAskQuestion = useAppStore((s) => s.answerAskQuestion)
  const [selectedIdx, setSelectedIdx] = useState<number | 'custom'>(
    ask.options.length > 0 ? 0 : 'custom'
  )
  const [customText, setCustomText] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const isPending = ask.status === 'pending'

  const effectiveAnswer =
    selectedIdx === 'custom'
      ? customText.trim()
      : (ask.options[selectedIdx] ?? '').trim()

  const handleSubmit = async () => {
    if (!isPending || !effectiveAnswer || submitting) return
    setSubmitting(true)
    try {
      await answerAskQuestion(ask.askId, effectiveAnswer, false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSkip = async () => {
    if (!isPending || submitting) return
    setSubmitting(true)
    try {
      await answerAskQuestion(ask.askId, '', true)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className={`rounded-2xl border p-4 space-y-3 transition ${
        isPending
          ? 'bg-[#14151c] border-amber-400/35 shadow-[0_0_24px_rgba(251,191,36,0.06)]'
          : 'bg-[#111216] border-white/[0.08]'
      }`}
    >
      {/* Header with Unread Status Dot while pending */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] font-medium">
          {isPending ? (
            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse shadow-[0_0_8px_rgba(251,191,36,0.7)] shrink-0" />
          ) : ask.status === 'answered' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <SkipForward className="w-3.5 h-3.5 text-ag-muted shrink-0" />
          )}
          <MessageCircleQuestion className="w-3.5 h-3.5 text-amber-300 shrink-0" />
          <span className={isPending ? 'text-amber-200' : 'text-ag-secondary'}>
            {isPending
              ? t(locale, 'askCardTitle')
              : ask.status === 'answered'
                ? t(locale, 'askCardAnswered')
                : t(locale, 'askCardSkipped')}
          </span>
        </div>
      </div>

      {/* Question text */}
      <div className="text-[13.5px] leading-relaxed text-white font-medium whitespace-pre-wrap">
        {ask.question}
      </div>

      {isPending ? (
        <>
          {/* N model-defined choices + 1 custom free-text choice */}
          <div className="space-y-1.5">
            {ask.options.map((opt, idx) => {
              const active = selectedIdx === idx
              return (
                <button
                  key={`${ask.askId}_opt_${idx}`}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className={`w-full px-3 py-2 rounded-xl border text-left text-[12.5px] flex items-center gap-2.5 transition ${
                    active
                      ? 'bg-white/[0.1] border-amber-300/50 text-white'
                      : 'bg-white/[0.025] border-white/[0.07] text-ag-secondary hover:bg-white/[0.05] hover:text-white'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      active ? 'border-amber-300 bg-amber-300/20' : 'border-white/25'
                    }`}
                  >
                    {active && <span className="w-2 h-2 rounded-full bg-amber-300" />}
                  </span>
                  <span className="flex-1">{opt}</span>
                </button>
              )
            })}

            {/* The +1 Custom User Input Option */}
            <div
              onClick={() => setSelectedIdx('custom')}
              className={`px-3 py-2 rounded-xl border flex items-start gap-2.5 transition cursor-text ${
                selectedIdx === 'custom'
                  ? 'bg-white/[0.08] border-amber-300/50'
                  : 'bg-white/[0.02] border-white/[0.07] hover:border-white/[0.14]'
              }`}
            >
              <span
                className={`mt-1 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                  selectedIdx === 'custom' ? 'border-amber-300 bg-amber-300/20' : 'border-white/25'
                }`}
              >
                {selectedIdx === 'custom' && <span className="w-2 h-2 rounded-full bg-amber-300" />}
              </span>
              <input
                type="text"
                value={customText}
                onFocus={() => setSelectedIdx('custom')}
                onChange={(e) => {
                  setSelectedIdx('custom')
                  setCustomText(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void handleSubmit()
                  }
                }}
                placeholder={t(locale, 'askCustomPlaceholder')}
                className="flex-1 bg-transparent text-[12.5px] text-white placeholder:text-ag-muted focus:outline-none"
              />
            </div>
          </div>

          {/* Manual Submit & Manual Skip buttons */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSkip()}
              className="px-3 py-1.5 rounded-full bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.09] text-[12px] text-ag-secondary hover:text-white flex items-center gap-1.5 transition disabled:opacity-40"
            >
              <SkipForward className="w-3.5 h-3.5" />
              <span>{t(locale, 'askSkipBtn')}</span>
            </button>

            <button
              type="button"
              disabled={!effectiveAnswer || submitting}
              onClick={() => void handleSubmit()}
              className="px-4 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1.5 transition disabled:opacity-35"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{t(locale, 'askSubmitBtn')}</span>
            </button>
          </div>
        </>
      ) : (
        <div className="text-[12.5px] text-ag-secondary bg-white/[0.03] border border-white/[0.06] rounded-xl px-3 py-2">
          {ask.status === 'answered' ? ask.answer : t(locale, 'askCardSkipped')}
        </div>
      )}
    </div>
  )
}

/** Markdown text block renderer (GFM, tables, syntax highlighting, KaTeX math) */
const MarkdownBlock: React.FC<{
  text: string
  streaming?: boolean
  locale: Locale
  onContextMenu: (e: React.MouseEvent) => void
}> = ({ text, streaming, locale, onContextMenu }) => {
  if (!text) return null
  return (
    <div className="py-0.5">
      <MarkdownRenderer
        text={text}
        streaming={streaming}
        variant="reply"
        locale={locale}
        onContextMenu={onContextMenu}
      />
    </div>
  )
}

/** Item #19: Collapsible Context Compaction Checkpoint Card */
const CompactionCheckpointCard: React.FC<{
  item: TimelineItem
  locale: Locale
}> = ({ item, locale }) => {
  const [expanded, setExpanded] = useState(false)
  const meta = item.compactionSummary!
  return (
    <div className="rounded-xl bg-[#111318] border border-emerald-500/20 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3.5 py-2 flex items-center justify-between gap-3 text-[12px] text-emerald-200/90 hover:bg-white/[0.025] transition"
      >
        <div className="flex items-center gap-2 min-w-0">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-emerald-300/70 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-emerald-300/70 shrink-0" />
          )}
          <Archive className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="font-medium truncate">{t(locale, 'compactionCardTitle')}</span>
        </div>
        <span className="text-[11px] text-ag-muted shrink-0">
          {locale === 'zh_CN'
            ? `已精简 ${meta.compactedCount} 条 · 节省约 ${meta.estimatedSavedTokens.toLocaleString()} tok`
            : `${meta.compactedCount} compacted · ~${meta.estimatedSavedTokens.toLocaleString()} tok saved`}
        </span>
      </button>

      {expanded && (
        <div className="px-4 py-3 border-t border-white/[0.06] text-[12px] leading-relaxed text-ag-secondary whitespace-pre-wrap select-text">
          {meta.summary}
        </div>
      )}
    </div>
  )
}

export const MessageItem: React.FC<MessageItemProps> = ({
  item,
  onContextMenuText,
  onOpenImageLightbox,
  onOpenOfficeDoc,
  onTogglePin,
  onForkMessage
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const showToast = useAppStore((s) => s.showToast)
  const [copied, setCopied] = useState(false)

  const handleQuickCopy = async () => {
    const blocksText =
      item.blocks
        ?.filter((b): b is Extract<AssistantContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .filter(Boolean)
        .join('\n\n') || ''
    const payload = (item.content || blocksText || '').trim()
    if (!payload) return
    try {
      await navigator.clipboard.writeText(payload)
      setCopied(true)
      showToast(locale === 'zh_CN' ? '已复制消息内容' : 'Message copied')
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  // Synthesize chronological blocks (uses item.blocks when present; falls back gracefully for legacy saved chats)
  const renderBlocks: AssistantContentBlock[] = useMemo(() => {
    if (item.role !== 'assistant') return []
    if (item.blocks && item.blocks.length > 0) {
      return item.blocks
    }
    const fallback: AssistantContentBlock[] = []
    if (item.reasoning || item.isReasoningActive) {
      fallback.push({
        id: `${item.id}_legacy_r`,
        type: 'reasoning',
        text: item.reasoning || '',
        active: item.isReasoningActive
      })
    }
    if (item.toolCalls && item.toolCalls.length > 0) {
      for (const tc of item.toolCalls) {
        fallback.push({
          id: `${item.id}_legacy_tc_${tc.id}`,
          type: 'tool',
          toolCall: tc
        })
      }
    }
    if (item.content) {
      fallback.push({
        id: `${item.id}_legacy_t`,
        type: 'text',
        text: item.content
      })
    }
    return fallback
  }, [item.role, item.blocks, item.id, item.reasoning, item.isReasoningActive, item.toolCalls, item.content])

  const handleContextMenu = (e: React.MouseEvent) => {
    const sel = window.getSelection()?.toString() || ''
    if (sel.trim().length > 0) {
      e.preventDefault()
      onContextMenuText(e, sel)
    }
  }

  // System items (Compaction checkpoints & SubAgent notifications)
  if (item.role === 'system') {
    if (item.compactionSummary) {
      return (
        <div className="animate-ag-fade-up">
          <CompactionCheckpointCard item={item} locale={locale} />
        </div>
      )
    }
    return (
      <div className="flex justify-center animate-ag-fade-up">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-[12px] text-ag-secondary max-w-[85%]">
          <Info className="w-3.5 h-3.5 text-ag-muted shrink-0" />
          <span className="whitespace-pre-wrap">{item.content}</span>
        </div>
      </div>
    )
  }

  // User message bubble
  if (item.role === 'user') {
    return (
      <div className="flex justify-end animate-ag-fade-up">
        <div className="max-w-[90%] sm:max-w-[78%] rounded-2xl bg-[#18181f] border border-white/[0.08] px-3.5 sm:px-4 py-2.5 space-y-2.5">
          {item.attachments && item.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {item.attachments.map((att) => {
                const isOffice = att.kind === 'office'
                const imgSrc = isOffice
                  ? att.officeInfo?.previewPath
                    ? window.aritsia.toFileUrl(att.officeInfo.previewPath)
                    : ''
                  : window.aritsia.toFileUrl(att.selection?.extractedPath || att.path)
                const OfficeIcon =
                  att.officeInfo?.category === 'excel'
                    ? FileSpreadsheet
                    : att.officeInfo?.category === 'powerpoint'
                      ? Presentation
                      : FileText
                return (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => {
                      if (isOffice && onOpenOfficeDoc) {
                        onOpenOfficeDoc(att)
                      } else {
                        onOpenImageLightbox(att.selection?.extractedPath || att.path)
                      }
                    }}
                    className="group flex items-center gap-2 p-1.5 pr-2.5 rounded-lg bg-[#111115] border border-white/[0.07] hover:border-white/[0.15] transition text-left"
                  >
                    <div className="w-9 h-9 rounded-md bg-checkerboard overflow-hidden flex items-center justify-center shrink-0">
                      {imgSrc ? (
                        <img
                          src={imgSrc}
                          alt={att.name}
                          className="w-full h-full object-contain"
                        />
                      ) : isOffice ? (
                        <OfficeIcon className="w-4 h-4 text-sky-400" />
                      ) : (
                        <Layers className="w-4 h-4 text-ag-secondary" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11.5px] text-white truncate max-w-[160px]">
                        {att.name}
                      </div>
                      <div className="text-[10px] text-ag-muted">
                        {isOffice && att.officeInfo
                          ? `${att.officeInfo.format.toUpperCase()} · ${t(locale, 'officePreviewEditBtn')}`
                          : att.width && att.height
                            ? `${att.width}×${att.height}`
                            : att.kind}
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

          <div className="flex items-center justify-end gap-1 pt-0.5">
            {item.content && (
              <button
                type="button"
                onClick={() => void handleQuickCopy()}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-ag-muted hover:text-white opacity-60 hover:opacity-100 transition"
                title={locale === 'zh_CN' ? '快速复制消息' : 'Copy message'}
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>
            )}
            {onForkMessage && (
              <button
                type="button"
                onClick={() => onForkMessage(item.id)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-ag-muted hover:text-white opacity-60 hover:opacity-100 transition"
                title={locale === 'zh_CN' ? '从此处 Fork 新对话' : 'Fork conversation from here'}
              >
                <GitFork className="w-3 h-3" />
              </button>
            )}
            {onTogglePin && (
              <button
                type="button"
                onClick={() => onTogglePin(item.id)}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] transition ${
                  item.pinned
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-ag-muted hover:text-white opacity-60 hover:opacity-100'
                }`}
                title={
                  locale === 'zh_CN'
                    ? '置顶消息将在上下文压缩时始终保留'
                    : 'Pinned messages are preserved verbatim during compaction'
                }
              >
                <Pin className="w-3 h-3" />
                {item.pinned && <span>{locale === 'zh_CN' ? '已置顶' : 'Pinned'}</span>}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const delayLabel =
    item.retryDelayMs === 0
      ? t(locale, 'retryImmediate')
      : t(locale, 'retrySeconds', { sec: Math.round((item.retryDelayMs || 0) / 1000) })

  const hasVisibleOutput = renderBlocks.length > 0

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

          <div className="ml-auto flex items-center gap-1">
            {!item.isStreaming && (
              <button
                type="button"
                onClick={() => void handleQuickCopy()}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-ag-muted hover:text-white opacity-55 hover:opacity-100 transition"
                title={locale === 'zh_CN' ? '快速复制消息' : 'Copy message'}
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>
            )}
            {onForkMessage && !item.isStreaming && (
              <button
                type="button"
                onClick={() => onForkMessage(item.id)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-ag-muted hover:text-white opacity-55 hover:opacity-100 transition"
                title={locale === 'zh_CN' ? '从此处 Fork 新对话' : 'Fork conversation from here'}
              >
                <GitFork className="w-3 h-3" />
              </button>
            )}
            {onTogglePin && (
              <button
                type="button"
                onClick={() => onTogglePin(item.id)}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] transition ${
                  item.pinned
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-ag-muted hover:text-white opacity-55 hover:opacity-100'
                }`}
                title={
                  locale === 'zh_CN'
                    ? '置顶此条回复（上下文压缩时始终保留）'
                    : 'Pin message to preserve during compaction'
                }
              >
                <Pin className="w-3 h-3" />
                {item.pinned && <span>{locale === 'zh_CN' ? '已置顶' : 'Pinned'}</span>}
              </button>
            )}
          </div>
        </div>

        {/* Chronologically Interleaved Blocks: Multiple Flat Reasoning Sections, Tools, Ask Prompts, & Output */}
        {renderBlocks.map((block) => {
          if (block.type === 'reasoning') {
            return (
              <FlatReasoningBlock
                key={block.id}
                text={block.text}
                active={block.active}
                locale={locale}
                onContextMenu={handleContextMenu}
              />
            )
          }
          if (block.type === 'tool') {
            return (
              <ToolCallInspectorRow
                key={block.id}
                tc={block.toolCall}
                locale={locale}
                onOpenImageLightbox={onOpenImageLightbox}
              />
            )
          }
          if (block.type === 'ask') {
            return <AskQuestionCard key={block.id} ask={block.ask} locale={locale} />
          }
          return (
            <MarkdownBlock
              key={block.id}
              text={block.text}
              streaming={Boolean(item.isStreaming)}
              locale={locale}
              onContextMenu={handleContextMenu}
            />
          )
        })}

        {/* Streaming waiting dots when no block has arrived yet */}
        {item.isStreaming && !hasVisibleOutput && (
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

        {/* Live intermediate partial image preview during Agent / Responses GPT-Image streaming */}
        {item.partialImagePath && (
          <div className="relative rounded-xl overflow-hidden bg-checkerboard border border-ag-accent/30 inline-flex max-w-full">
            <img
              src={window.aritsia.toFileUrl(item.partialImagePath)}
              alt="Partial streaming preview"
              className="max-h-[300px] object-contain"
            />
            <span className="absolute bottom-2 right-2 px-2.5 py-0.5 rounded-full bg-black/60 text-white text-[11px] backdrop-blur-sm">
              {locale === 'zh_CN'
                ? `中间预览 #${item.partialImageIndex || 1}`
                : `Partial #${item.partialImageIndex || 1}`}
            </span>
          </div>
        )}

        {/* Inline images */}
        {item.images && item.images.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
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

        {/* Application Interruption Warning (cross-platform: shown right where thinking/output/tool was interrupted) */}
        {item.interrupted && !item.isStreaming && (
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-amber-500/12 border border-amber-400/35 text-[12.5px] text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
            <span>{t(locale, 'modelInterruptedWarn')}</span>
          </div>
        )}
      </div>
    </div>
  )
}
