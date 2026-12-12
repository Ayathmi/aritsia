import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronRight, GitBranch, MessageSquare, Square, X } from 'lucide-react'
import type { Session, SubAgentSession } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { AnchoredPopover } from '../ui/AnchoredPopover'

interface SubAgentTreePopoverProps {
  session: Session
  activeSubAgentId: string | null
}

const statusLabels = {
  idle: ['空闲', 'Idle', 'bg-ag-muted'],
  running: ['运行中', 'Running', 'bg-ag-accent'],
  completed: ['已完成', 'Completed', 'bg-ag-success'],
  stopped: ['已停止', 'Stopped', 'bg-ag-warn'],
  error: ['出错', 'Failed', 'bg-ag-danger']
} as const

function AndroidAgentDialog({ label, onClose, children }: {
  label: string
  onClose: () => void
  children: React.ReactNode
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useAndroidBackHandler(true, onClose)

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    const viewport = window.visualViewport!
    // The keyboard can resize or pan the visual viewport without moving the layout viewport.
    const fitViewport = () => {
      dialog.style.left = `${viewport.offsetLeft}px`
      dialog.style.top = `${viewport.offsetTop}px`
      dialog.style.width = `${viewport.width}px`
      dialog.style.height = `${viewport.height}px`
    }
    fitViewport()
    dialog.showModal()
    viewport.addEventListener('resize', fitViewport)
    viewport.addEventListener('scroll', fitViewport)
    return () => {
      viewport.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('scroll', fitViewport)
      dialog.close()
    }
  }, [])

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-label={label}
      data-no-sidebar-swipe="true"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      className="fixed inset-auto m-0 max-h-none max-w-none items-center justify-center overflow-hidden border-0 bg-transparent text-ag-text open:flex backdrop:bg-black/50"
      style={{
        paddingTop: 'calc(var(--aritsia-inset-top) + 12px)',
        paddingRight: 'calc(var(--aritsia-inset-right) + 12px)',
        paddingBottom: 'calc(var(--aritsia-inset-bottom) + 12px)',
        paddingLeft: 'calc(var(--aritsia-inset-left) + 12px)'
      }}
    >
      <div className="ag-popover ag-menu-frame max-h-[min(100%,32rem)] w-full max-w-[356px] overflow-hidden">
        {children}
      </div>
    </dialog>,
    document.body
  )
}

export const SubAgentTreePopover: React.FC<SubAgentTreePopoverProps> = ({
  session,
  activeSubAgentId
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const setActiveSubAgent = useAppStore((s) => s.setActiveSubAgent)
  const stopSubAgent = useAppStore((s) => s.stopSubAgent)
  const isAndroid = window.aritsia.platform === 'android'
  const [open, setOpen] = useState(false)
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({})
  const triggerRef = useRef<HTMLButtonElement>(null)
  const subAgents = session.subAgents ?? []
  const title = t(locale, 'subAgentsTreeTitle')

  const childrenMap = useMemo(() => {
    const map = new Map<string, SubAgentSession[]>()
    for (const sub of subAgents) {
      const parentKey = sub.parentId || session.id
      const arr = map.get(parentKey) || []
      arr.push(sub)
      map.set(parentKey, arr)
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.createdAt - b.createdAt)
    }
    return map
  }, [subAgents, session.id])

  const close = () => setOpen(false)
  const select = (id: string | null) => {
    setActiveSubAgent(session.id, id)
    close()
  }

  const renderSubTree = (parentId: string, depth: number): React.ReactNode =>
    childrenMap.get(parentId)?.map((sub) => {
      const isExpanded = Boolean(expandedNodes[sub.id])
      const selected = activeSubAgentId === sub.id
      const [zhStatus, enStatus, dot] = statusLabels[sub.status]
      const status = locale === 'zh_CN' ? zhStatus : enStatus
      const mode = t(locale, sub.mode === 'continuable' ? 'subAgentModeContinuable' : 'subAgentModeInstant')
      return (
        <React.Fragment key={sub.id}>
          <div
            style={{ paddingInlineStart: `min(${depth * 14 + 4}px, 20%)` }}
            className={`flex items-center rounded-lg ${selected ? 'bg-ag-active' : 'hover:bg-ag-hover'}`}
          >
            {childrenMap.has(sub.id) ? (
              <button
                type="button"
                aria-expanded={isExpanded}
                aria-label={sub.title}
                onClick={() => setExpandedNodes((prev) => ({ ...prev, [sub.id]: !prev[sub.id] }))}
                className="ag-menu-tool size-7 shrink-0 [@media(pointer:coarse)]:size-11"
              >
                {isExpanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
              </button>
            ) : (
              <span className="flex w-7 shrink-0 justify-center [@media(pointer:coarse)]:w-11">
                <span className="h-px w-2 bg-ag-borderStrong" />
              </span>
            )}
            <button
              type="button"
              aria-current={selected}
              onClick={() => select(sub.id)}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pe-2 text-start [overflow-wrap:anywhere] focus-visible:outline-ag-accent focus-visible:-outline-offset-2"
            >
              <span className={`size-2 shrink-0 rounded-full ${dot}`} />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 font-medium text-ag-text [@media(pointer:coarse)]:text-sm">{sub.title}</span>
                <span className="block text-xs leading-snug text-ag-secondary">{mode} · {status}</span>
                {sub.role && <span className="block truncate text-xs text-ag-muted" title={sub.role}>{sub.role}</span>}
              </span>
              {selected && <Check className="size-4 shrink-0 text-ag-accent" />}
            </button>
            {sub.status !== 'stopped' && (
              <button
                type="button"
                onClick={() => void stopSubAgent(session.id, sub.id)}
                title={t(locale, 'subAgentStopBtn')}
                aria-label={`${t(locale, 'subAgentStopBtn')} ${sub.title}`}
                className="ag-menu-tool size-8 shrink-0 [@media(pointer:coarse)]:size-11"
              >
                <Square className="size-3 fill-current text-ag-danger" />
              </button>
            )}
          </div>
          {isExpanded && renderSubTree(sub.id, depth + 1)}
        </React.Fragment>
      )
    })

  const content = open && (
    <>
      <div className="ag-menu-heading shrink-0">
        <span>{title} <span className="ms-1 tabular-nums">{subAgents.length}</span></span>
        {isAndroid && (
          <button type="button" className="ag-menu-tool size-11" aria-label={t(locale, 'close')} onClick={close}>
            <X className="size-4" />
          </button>
        )}
      </div>
      <div className="ag-menu-list space-y-0.5">
        <button
          type="button"
          aria-current={!activeSubAgentId}
          onClick={() => select(null)}
          data-selected={!activeSubAgentId || undefined}
          className="ag-menu-item"
        >
          <MessageSquare className="size-4 shrink-0 text-ag-secondary" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-ag-text">{t(locale, 'subAgentRootLabel')}</span>
            <span className="block truncate text-xs text-ag-secondary">{session.title}</span>
          </span>
          {!activeSubAgentId && <Check className="size-4 shrink-0 text-ag-accent" />}
        </button>
        {subAgents.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-ag-muted">{t(locale, 'subAgentNoChildren')}</div>
        ) : renderSubTree(session.id, 0)}
      </div>
    </>
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="ag-toolbar-action shrink-0"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed={Boolean(activeSubAgentId)}
        title={t(locale, 'subAgentsBtn')}
      >
        <GitBranch className="size-4" />
        <span className="sr-only sm:not-sr-only">{t(locale, 'subAgentsBtn')}</span>
        {subAgents.length > 0 && <span className="text-xs tabular-nums">{subAgents.length}</span>}
        {subAgents.some((sub) => sub.status === 'running') && (
          <span className="size-1.5 animate-pulse rounded-full bg-ag-accent" />
        )}
        <ChevronDown className="hidden size-3 opacity-70 sm:block" />
      </button>
      {open && (isAndroid ? (
        <AndroidAgentDialog label={title} onClose={close}>{content}</AndroidAgentDialog>
      ) : (
        <AnchoredPopover
          anchorRef={triggerRef}
          onClose={close}
          label={title}
          width={356}
          maxHeight={420}
          side="bottom"
          className="ag-menu-frame overflow-hidden"
        >
          {content}
        </AnchoredPopover>
      ))}
    </>
  )
}
