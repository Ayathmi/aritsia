import React, { useId, useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Brain,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  Layers,
  Gauge,
  CheckCircle2,
  Loader2,
  Image as ImageIcon,
  MessageCircleQuestion,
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
  GeneratedImageItem,
  Locale,
  TimelineItem,
  ToolCallRecord
} from '@shared/types'
import { t, type TranslationKey } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { VendorIcon } from '../ui/VendorIcon'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ChatImageActions } from './ChatImageActions'

interface MessageItemProps {
  item: TimelineItem
  compactFooter: boolean
  onContextMenuText: (e: React.MouseEvent, selectedText: string) => void
  onOpenImageLightbox: (path: string) => void
  onOpenOfficeDoc?: (attachment: AttachmentItem) => void
  onTogglePin?: (itemId: string) => void
  onForkMessage?: (itemId: string) => void
}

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
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="app-no-drag inline-flex min-h-9 items-center gap-1.5 text-xs text-ag-secondary hover:text-ag-text select-none"
      >
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        )}
        <Brain className="w-3.5 h-3.5 shrink-0" />
        <span>{active ? t(locale, 'reasoningActive') : t(locale, 'reasoningTitle')}</span>
        {active && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      </button>

      {expanded && text && (
        <div className="mt-1 ml-1.5 pl-3.5 border-l border-ag-borderStrong">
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

const ToolCallInspectorRow: React.FC<{
  tc: ToolCallRecord
  locale: Locale
  onOpenImageLightbox: (path: string) => void
}> = ({ tc, locale, onOpenImageLightbox }) => {
  const previews = tc.previewImages || []
  const [expanded, setExpanded] = useState(previews.length > 0)
  const toolLabel = tc.name.startsWith('mcp__')
    ? `MCP · ${tc.name.split('__').slice(2).join('__') || tc.name}`
    : t(locale, `tool_${tc.name}` as TranslationKey)
  const zh = locale === 'zh_CN'
  const command = tc.rawCommand || tc.argsSummary
  const output = tc.outputLog || tc.error || tc.resultSummary
  const exitCode = tc.exitCode !== undefined ? t(locale, 'toolExitCode', { code: tc.exitCode }) : ''
  const status = tc.interrupted
    ? { icon: AlertTriangle, label: zh ? '已中断' : 'Interrupted', style: 'text-ag-warn' }
    : tc.status === 'running'
      ? { icon: Loader2, label: zh ? '运行中' : 'Running', style: 'text-ag-accent animate-spin' }
      : tc.status === 'completed'
        ? { icon: CheckCircle2, label: t(locale, 'toolSucceeded'), style: 'text-ag-success' }
        : { icon: AlertCircle, label: t(locale, 'toolFailed'), style: 'text-ag-danger' }
  const Chevron = expanded ? ChevronDown : ChevronRight

  return (
    <div className="min-w-0 text-xs [overflow-wrap:anywhere]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="app-no-drag flex min-h-9 w-full items-center gap-2 text-left text-ag-secondary hover:text-ag-text"
      >
        <Chevron className="size-3.5 shrink-0" aria-hidden />
        <status.icon className={`size-3.5 shrink-0 ${status.style}`} aria-hidden />
        <span className="min-w-0 font-medium text-ag-text">{toolLabel}</span>
        {tc.argsSummary && !expanded && (
          <span className="hidden min-w-0 flex-1 truncate text-ag-muted sm:block">{tc.argsSummary}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {previews.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <ImageIcon className="size-3.5" aria-hidden />
              {previews.length}
            </span>
          )}
          <span>{status.label}</span>
        </span>
      </button>

      {expanded && (
        <div className="ml-1.5 space-y-3 border-l border-ag-borderStrong pl-3.5 py-1 text-ag-secondary">
          {command && (
            <div>
              <div className="mb-1 font-medium">{t(locale, 'toolRawCommand')}</div>
              <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap font-mono leading-relaxed text-ag-text select-text">
                {command}
              </pre>
            </div>
          )}
          {output && (
            <div>
              <div className="mb-1 font-medium">{t(locale, 'toolOutputLog')}</div>
              <pre className={`max-h-60 overflow-y-auto whitespace-pre-wrap font-mono leading-relaxed select-text ${tc.status === 'error' ? 'text-ag-danger' : 'text-ag-text'}`}>
                {output}
              </pre>
            </div>
          )}
          {(exitCode || (tc.finalResult && tc.finalResult !== output)) && (
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 select-text">
              {tc.finalResult && tc.finalResult !== output && (
                <span>{t(locale, 'toolFinalResult')} · {tc.finalResult}</span>
              )}
              {exitCode && <span className="tabular-nums">{exitCode}</span>}
            </div>
          )}
          {previews.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {previews.map((imgPath, idx) => (
                <button
                  key={imgPath}
                  type="button"
                  onClick={() => onOpenImageLightbox(imgPath)}
                  className="app-no-drag overflow-hidden rounded-md bg-checkerboard"
                >
                  <img
                    src={window.aritsia.toFileUrl(imgPath)}
                    alt={zh ? `工具预览 ${idx + 1}` : `Tool preview ${idx + 1}`}
                    className="max-h-[200px] w-full object-contain"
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

const AskQuestionCard: React.FC<{
  ask: AskQuestionState
  locale: Locale
}> = ({ ask, locale }) => {
  const answerAskQuestion = useAppStore((s) => s.answerAskQuestion)
  const [selected, setSelected] = useState<number | 'custom'>(ask.options.length ? 0 : 'custom')
  const [customText, setCustomText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const groupId = useId()

  const submit = async (answer: string, skipped = false) => {
    setSubmitting(true)
    try {
      await answerAskQuestion(ask.askId, answer, skipped)
    } finally {
      setSubmitting(false)
    }
  }

  const question = (
    <div className="max-h-[40dvh] min-w-0 select-text overflow-y-auto whitespace-pre-wrap pr-1 leading-relaxed [overflow-wrap:anywhere]">
      {ask.question}
    </div>
  )
  if (ask.status !== 'pending') {
    return (
      <details className="min-w-0 text-[13px] text-ag-secondary [overflow-wrap:anywhere]">
        <summary className="cursor-pointer py-2">
          {ask.status === 'skipped' ? t(locale, 'askCardSkipped') : (
            <>
              {t(locale, 'askCardAnswered')} · <span className="whitespace-pre-wrap text-ag-text">{ask.answer}</span>
            </>
          )}
        </summary>
        {question}
      </details>
    )
  }

  const custom = selected === 'custom'
  const answer = (custom ? customText : ask.options[selected]).trim()
  const secondaryAction = 'app-no-drag min-h-10 px-3 py-1.5 text-ag-secondary hover:text-ag-text disabled:opacity-50'
  const primaryAction = 'ag-primary-button min-h-10 rounded-lg px-4 py-1.5 font-medium disabled:opacity-50'

  return (
    <section className="min-w-0 space-y-2 border-l-2 border-ag-accent pl-3 text-[13px] text-ag-text [overflow-wrap:anywhere] sm:pl-4">
      {ask.kind === 'confirmation' ? (
        <>
          {question}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" disabled={submitting} className={secondaryAction} onClick={() => void submit(ask.options[1])}>
              {ask.options[1]}
            </button>
            <button type="button" disabled={submitting} className={primaryAction} onClick={() => void submit(ask.options[0])}>
              {ask.options[0]}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2 font-medium text-ag-secondary">
            <MessageCircleQuestion className="size-4 shrink-0" aria-hidden />
            {t(locale, 'askCardTitle')}
          </div>
          <div id={groupId}>{question}</div>
          <fieldset className="min-w-0" aria-labelledby={groupId} disabled={submitting}>
            {ask.options.map((option, index) => (
              <label key={index} className="flex min-h-10 cursor-pointer items-center gap-2.5 py-1.5">
                <input
                  type="radio"
                  name={groupId}
                  checked={selected === index}
                  onChange={() => setSelected(index)}
                  className="size-4 shrink-0 accent-ag-accent"
                />
                <span className={`min-w-0 whitespace-pre-wrap ${selected === index ? 'font-medium' : 'text-ag-secondary'}`}>{option}</span>
              </label>
            ))}
            <div className="flex items-start gap-2.5">
              {ask.options.length > 0 && (
                <input
                  type="radio"
                  aria-label={t(locale, 'askCustomPlaceholder')}
                  name={groupId}
                  checked={custom}
                  onChange={() => setSelected('custom')}
                  className="mt-3 size-4 shrink-0 accent-ag-accent"
                />
              )}
              <textarea
                rows={2}
                value={customText}
                onFocus={() => setSelected('custom')}
                onChange={(event) => setCustomText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    if (answer) void submit(answer)
                  }
                }}
                aria-label={t(locale, 'askCustomPlaceholder')}
                placeholder={t(locale, 'askCustomPlaceholder')}
                className="min-w-0 flex-1 resize-y rounded-md bg-ag-surface px-3 py-2 leading-relaxed placeholder:text-ag-muted focus:outline-ag-accent"
              />
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" disabled={submitting} onClick={() => void submit('', true)} className={secondaryAction}>
              {t(locale, 'askSkipBtn')}
            </button>
            <button type="button" disabled={!answer || submitting} onClick={() => void submit(answer)} className={primaryAction}>
              {t(locale, 'askSubmitBtn')}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

const CompactionCheckpointCard: React.FC<{
  item: TimelineItem
  locale: Locale
}> = ({ item, locale }) => {
  const [expanded, setExpanded] = useState(false)
  const meta = item.compactionSummary!
  return (
    <div className="min-w-0 border-y border-ag-border [overflow-wrap:anywhere]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="app-no-drag flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 text-left text-xs text-ag-secondary hover:text-ag-text"
      >
        <span className="flex items-center gap-2 min-w-0">
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" />
          )}
          <Archive className="size-3.5 shrink-0" />
          <span className="font-medium">{t(locale, 'compactionCardTitle')}</span>
        </span>
        <span className="text-ag-muted">
          {locale === 'zh_CN'
            ? `已精简 ${meta.compactedCount} 条 · 节省约 ${meta.estimatedSavedTokens.toLocaleString()} tok`
            : `${meta.compactedCount} compacted · ~${meta.estimatedSavedTokens.toLocaleString()} tok saved`}
        </span>
      </button>

      {expanded && (
        <div className="pb-3 text-xs leading-relaxed text-ag-secondary whitespace-pre-wrap select-text">
          {meta.summary}
        </div>
      )}
    </div>
  )
}

const InlineGeneratedImages: React.FC<{
  images: GeneratedImageItem[]
  locale: Locale
  onOpenImageLightbox: (path: string) => void
}> = ({ images, locale, onOpenImageLightbox }) => {
  const [expanded, setExpanded] = useState(true)
  const contentId = useId()
  const zh = locale === 'zh_CN'
  const collapseLabel = zh ? '折叠生成结果' : 'Collapse image results'
  const expandLabel = zh ? '展开生成结果' : 'Expand image results'
  const toggleLabel = expanded ? collapseLabel : expandLabel

  return (
    <section className="w-full">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={() => setExpanded((value) => !value)}
        className="app-no-drag flex min-h-10 w-full items-center gap-2 text-left text-xs text-ag-secondary hover:text-ag-text"
      >
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
        )}
        <ImageIcon className="size-3.5 shrink-0" aria-hidden />
        <span>{zh ? '生成结果' : 'Image results'}</span>
        <span className="text-ag-muted">
          {zh ? `${images.length} 张` : `${images.length} ${images.length === 1 ? 'image' : 'images'}`}
        </span>
      </button>
      <div id={contentId} hidden={!expanded}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          {images.map((img) => {
            const source = window.aritsia.toFileUrl(img.path)
            return (
              <div key={img.id} className="flex flex-col">
                <button
                  type="button"
                  onClick={() => onOpenImageLightbox(img.path)}
                  className="app-no-drag overflow-hidden rounded-lg bg-checkerboard"
                >
                  <img
                    src={source}
                    alt={zh ? '生成的图片' : 'Generated image'}
                    className="w-full max-h-[300px] object-contain"
                  />
                </button>
                <ChatImageActions source={source} locale={locale} />
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}

export const MessageItem: React.FC<MessageItemProps> = ({
  item,
  compactFooter,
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
      showToast(locale === 'zh_CN' ? '无法复制消息' : 'Could not copy the message')
    }
  }

  // Older sessions store reasoning, calls and text as separate fields.
  const renderBlocks: AssistantContentBlock[] = useMemo(() => {
    if (item.role !== 'assistant') return []
    if (item.blocks && item.blocks.length > 0) {
      return item.blocks
    }
    const legacyBlocks: AssistantContentBlock[] = []
    if (item.reasoning || item.isReasoningActive) {
      legacyBlocks.push({
        id: `${item.id}_legacy_r`,
        type: 'reasoning',
        text: item.reasoning || '',
        active: item.isReasoningActive
      })
    }
    if (item.toolCalls && item.toolCalls.length > 0) {
      for (const tc of item.toolCalls) {
        legacyBlocks.push({
          id: `${item.id}_legacy_tc_${tc.id}`,
          type: 'tool',
          toolCall: tc
        })
      }
    }
    if (item.content) {
      legacyBlocks.push({
        id: `${item.id}_legacy_t`,
        type: 'text',
        text: item.content
      })
    }
    return legacyBlocks
  }, [item.role, item.blocks, item.id, item.reasoning, item.isReasoningActive, item.toolCalls, item.content])

  const renderFooter = () => {
    const timestamp = new Date(item.createdAt)
    const validTime = Number.isFinite(timestamp.getTime())
    const language = locale === 'zh_CN' ? 'zh-CN' : 'en-US'
    const zh = locale === 'zh_CN'
    const canCopy = Boolean(item.content?.trim() || renderBlocks.some((block) => block.type === 'text' && block.text.trim()))
    const forkLabel = zh ? '从此处创建分支对话' : 'Fork conversation from here'
    const copyLabel = zh ? '复制消息' : 'Copy message'
    const pinLabel = zh ? '置顶消息（上下文压缩时保留）' : 'Pin message to preserve during compaction'
    return (
      <footer
        className={`flex flex-wrap items-center text-[11px] text-ag-muted ${
          compactFooter ? 'ag-message-footer--compact gap-0.5' : 'gap-1.5'
        } ${item.role === 'user' ? 'justify-end' : ''}`}
      >
        {validTime && (
          <time dateTime={timestamp.toISOString()} title={timestamp.toLocaleString(language)} className="tabular-nums">
            {timestamp.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}
          </time>
        )}
        {onForkMessage && !item.isStreaming && (
          <button type="button" aria-label={forkLabel} title={forkLabel} className="ag-message-action"
            onClick={() => onForkMessage(item.id)}>
            <GitFork className="size-3.5" />
          </button>
        )}
        {canCopy && (
          <button type="button" aria-label={copyLabel} title={copyLabel} className="ag-message-action"
            onClick={() => void handleQuickCopy()}>
            {copied ? <Check className="size-3.5 text-ag-success" /> : <Copy className="size-3.5" />}
          </button>
        )}
        {onTogglePin && (
          <button type="button" aria-label={pinLabel} aria-pressed={Boolean(item.pinned)} title={pinLabel}
            className="ag-message-action" onClick={() => onTogglePin(item.id)}>
            <Pin className="size-3.5" />
          </button>
        )}
      </footer>
    )
  }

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
      <div className="flex justify-center">
        <div className="inline-flex max-w-[90%] items-center gap-2 py-1.5 text-xs text-ag-secondary [overflow-wrap:anywhere]">
          <Info className="w-3.5 h-3.5 text-ag-muted shrink-0" />
          <span className="whitespace-pre-wrap">{item.content}</span>
        </div>
      </div>
    )
  }

  // User message bubble
  if (item.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="ag-request min-w-0 max-w-[90%] space-y-1.5 px-3.5 py-2.5 [overflow-wrap:anywhere] sm:max-w-[78%] sm:px-4">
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
                  <div key={att.id} className="flex min-w-0 flex-col">
                    <button
                      type="button"
                      onClick={() => {
                        if (isOffice && onOpenOfficeDoc) {
                          onOpenOfficeDoc(att)
                        } else {
                          onOpenImageLightbox(att.selection?.extractedPath || att.path)
                        }
                      }}
                      className="app-no-drag flex min-w-0 items-center gap-2 py-1 text-left hover:text-ag-accent"
                    >
                      <div className="w-9 h-9 rounded-md bg-checkerboard overflow-hidden flex items-center justify-center shrink-0">
                        {imgSrc ? (
                          <img
                            src={imgSrc}
                            alt={att.name}
                            className="w-full h-full object-contain"
                          />
                        ) : isOffice ? (
                          <OfficeIcon className="size-4 text-ag-accent" />
                        ) : (
                          <Layers className="w-4 h-4 text-ag-secondary" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="max-w-[200px] text-xs font-medium">
                          {att.name}
                        </div>
                        <div className="text-[11px] text-ag-muted">
                          {isOffice && att.officeInfo
                            ? `${att.officeInfo.format.toUpperCase()} · ${t(locale, 'officePreviewEditBtn')}`
                            : att.width && att.height
                              ? `${att.width}×${att.height}`
                              : att.kind}
                          {att.is8BitPng ? ' · 8-bit' : ''}
                        </div>
                      </div>
                    </button>
                    {imgSrc && !isOffice && <ChatImageActions source={imgSrc} locale={locale} />}
                  </div>
                )
              })}
            </div>
          )}

          {item.content && (
            <div
              onContextMenu={handleContextMenu}
              className="text-[15px] leading-relaxed text-ag-text whitespace-pre-wrap select-text"
            >
              {item.content}
            </div>
          )}

          {renderFooter()}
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
    <div className="ag-reply w-full min-w-0 space-y-2 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ag-muted">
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
          <MarkdownRenderer
            key={block.id}
            text={block.text}
            streaming={Boolean(item.isStreaming)}
            locale={locale}
            onContextMenu={handleContextMenu}
          />
        )
      })}

      {item.isStreaming && !hasVisibleOutput && (
        <div className="flex items-center gap-1.5 py-2 text-ag-muted text-[12.5px]">
          <Loader2 className="size-4 animate-spin" aria-label={locale === 'zh_CN' ? '正在生成回复' : 'Generating response'} />
        </div>
      )}

      {item.retryAttempt && (
        <div className="flex items-center gap-2 py-2 text-xs text-ag-warn">
          <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>
            {t(locale, 'retryingStatus', {
              attempt: item.retryAttempt,
              delay: delayLabel
            })}
          </span>
        </div>
      )}

      {item.partialImagePath && (
        <div className="relative inline-flex max-w-full overflow-hidden rounded-lg bg-checkerboard">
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

      {item.images && item.images.length > 0 && (
        <InlineGeneratedImages
          images={item.images}
          locale={locale}
          onOpenImageLightbox={onOpenImageLightbox}
        />
      )}

      {item.error && !item.retryAttempt && (
        <div role="alert" className="flex items-start gap-2 py-2 text-[13px] text-ag-danger">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="min-w-0 whitespace-pre-wrap select-text">{item.error}</span>
        </div>
      )}

      {item.interrupted && !item.isStreaming && (
        <div className="flex items-center gap-2 py-2 text-[13px] text-ag-warn">
          <AlertTriangle className="size-4 shrink-0" />
          <span>{t(locale, 'modelInterruptedWarn')}</span>
        </div>
      )}

      {renderFooter()}
    </div>
  )
}
