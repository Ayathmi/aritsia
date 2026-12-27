import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronLeft, ChevronRight, Paperclip, Pencil } from 'lucide-react'
import { lastSentMessage, type AnswerChoices } from '@shared/answer-versions'
import { t } from '@shared/i18n'
import type { Locale, Session, SubAgentSession, TimelineItem } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { canChangeAnswer } from '../../store/request-context'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { ChatDialog } from './ChatDialog'

export function AnswerPager({ choices, locale, disabled, onPage }: {
  choices: AnswerChoices
  locale: Locale
  disabled: boolean
  onPage: (page: number) => void
}) {
  const { selected, others } = choices
  const zh = locale === 'zh_CN'
  return (
    <span role="group" aria-label={zh ? '回答版本' : 'Answer versions'}
      className="inline-flex items-center gap-1 text-xs text-ag-secondary">
      <button type="button" className="ag-message-action" aria-label={zh ? '上一个回答' : 'Previous answer'}
        disabled={disabled || selected === 0} onClick={() => onPage(selected - 1)}>
        <ChevronLeft size={16} />
      </button>
      <span aria-live="polite" className="tabular-nums">{selected + 1} / {others.length + 1}</span>
      <button type="button" className="ag-message-action" aria-label={zh ? '下一个回答' : 'Next answer'}
        disabled={disabled || selected === others.length} onClick={() => onPage(selected + 1)}>
        <ChevronRight size={16} />
      </button>
    </span>
  )
}

function AnswerEditor({ item, locale, onCancel, onSend }: {
  item: TimelineItem
  locale: Locale
  onCancel: () => void
  onSend: (prompt: string, negative: string) => void
}) {
  const zh = locale === 'zh_CN'
  const image = item.imageParams
  const [prompt, setPrompt] = useState(image?.prompt ?? item.content)
  const [negative, setNegative] = useState(image?.negativePrompt ?? '')
  const input = useRef<HTMLTextAreaElement>(null)
  const title = image ? zh ? '编辑提示词' : 'Edit prompt' : zh ? '编辑消息' : 'Edit message'
  const attachments = image?.attachments ?? item.attachments
  const canSend = Boolean(prompt.trim() || !image && attachments?.length)
  useAndroidBackHandler(true, onCancel)
  useEffect(() => { input.current?.focus() }, [])
  return (
    <ChatDialog icon={Pencil} title={title} className="max-w-xl" onClose={onCancel} onKeyDown={event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && canSend) {
        event.preventDefault()
        onSend(prompt, negative)
      }
    }}>
      <form className="space-y-3 px-4 pb-4 sm:px-6 sm:pb-6" onSubmit={event => {
        event.preventDefault()
        if (canSend) onSend(prompt, negative)
      }}>
        {!!attachments?.length && (
          <div className="flex flex-wrap gap-2 text-xs text-ag-secondary">
            {attachments.map(att => (
              <span key={att.id} className="inline-flex max-w-full items-center gap-1">
                <Paperclip size={14} className="shrink-0" /><span className="truncate">{att.name}</span>
              </span>
            ))}
          </div>
        )}
        <textarea ref={input} rows={6} className="md-field w-full resize-y" aria-label={title}
          value={prompt} onChange={event => setPrompt(event.target.value)} />
        {image && (
          <label className="block space-y-1 text-xs text-ag-secondary">
            <span>{zh ? '负向提示词' : 'Negative prompt'}</span>
            <textarea rows={2} className="md-field w-full resize-y" value={negative}
              onChange={event => setNegative(event.target.value)} />
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="md-button" onClick={onCancel}>{t(locale, 'cancel')}</button>
          <button type="submit" className="md-button md-filled" disabled={!canSend}>
            <ArrowUp size={16} />{t(locale, 'sendBtn')}
          </button>
        </div>
      </form>
    </ChatDialog>
  )
}

export function useAnswerEditing(session: Session, sub: SubAgentSession | null, locale: Locale, goToEnd: () => void) {
  const owner = sub ?? session
  const enabled = useAppStore(state => canChangeAnswer(state, session)) && sub?.mode !== 'instant'
  const [editingId, setEditingId] = useState<string>()
  const latest = lastSentMessage(owner.items)
  const zh = locale === 'zh_CN'
  const selectAnswer = useAppStore(s => s.selectAnswer)
  const close = () => setEditingId(undefined)
  function pager(item: TimelineItem, dismiss?: () => void) {
    const choices = owner.answerVersions?.[item.id]
    if (!choices) return null
    return <AnswerPager choices={choices} locale={locale} disabled={!enabled} onPage={page => {
      dismiss?.()
      void selectAnswer(session.id, item.id, page)
      goToEnd()
    }} />
  }
  function edit(item: TimelineItem, dismiss?: () => void) {
    const image = item.role === 'image_result'
    const label = image ? zh ? '编辑提示词' : 'Edit prompt' : zh ? '编辑消息' : 'Edit message'
    return <button type="button" aria-label={label} title={label} className={image ? 'ag-toolbar-action' : 'ag-message-action'}
      onClick={() => { dismiss?.(); setEditingId(item.id) }}>
      <Pencil size={14} />{image && label}
    </button>
  }
  return {
    // After a follow-up, keep the earlier switch beside its original prompt.
    actions: (item: TimelineItem, dismiss?: () => void) => item.id === latest?.id
      ? enabled && edit(item, dismiss) : pager(item, dismiss),
    previousPages: (item: TimelineItem) => item.id !== latest?.id && pager(item),
    footer: latest && (owner.answerVersions?.[latest.id] || (enabled && latest.role === 'image_result')) && (
      <div className="flex items-center gap-2">
        {pager(latest)}
        {enabled && latest.role === 'image_result' && edit(latest)}
      </div>
    ),
    editor: enabled && latest && latest.id === editingId && (
      <AnswerEditor key={latest.id} locale={locale} item={latest} onCancel={close}
        onSend={(prompt, negativePrompt) => {
          const state = useAppStore.getState()
          const editItemId = latest.id
          if (latest.role === 'image_result') void state.sendImageGeneration({ editItemId, prompt, negativePrompt })
          else void state.sendTextMessage(prompt, undefined, { editItemId })
          // A missing provider or model leaves the original row intact for correction.
          if (canChangeAnswer(useAppStore.getState(), session)) return
          close()
          goToEnd()
        }} />
    )
  }
}
