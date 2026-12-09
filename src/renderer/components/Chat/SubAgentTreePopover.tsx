import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  GitBranch,
  ChevronDown,
  ChevronRight,
  Square,
  MessageSquare,
  Check
} from 'lucide-react'
import type { Session, SubAgentSession } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface SubAgentTreePopoverProps {
  session: Session
  activeSubAgentId: string | null
}

function statusDotClass(status: SubAgentSession['status']): string {
  switch (status) {
    case 'running':
      return 'bg-sky-400 animate-pulse shadow-[0_0_6px_rgba(56,189,248,0.8)]'
    case 'completed':
      return 'bg-emerald-400'
    case 'stopped':
      return 'bg-amber-400'
    case 'error':
      return 'bg-red-400'
    default:
      return 'bg-white/35'
  }
}

export const SubAgentTreePopover: React.FC<SubAgentTreePopoverProps> = ({
  session,
  activeSubAgentId
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const setActiveSubAgent = useAppStore((s) => s.setActiveSubAgent)
  const stopSubAgent = useAppStore((s) => s.stopSubAgent)

  const [open, setOpen] = useState(false)
  // Level 1 is automatically expanded (Root -> direct children). Deeper nodes expand on click.
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({})
  const containerRef = useRef<HTMLDivElement | null>(null)

  const subAgents = session.subAgents || []
  const runningCount = subAgents.filter((s) => s.status === 'running').length

  useEffect(() => {
    if (!open) return
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onOutside)
    return () => window.removeEventListener('mousedown', onOutside)
  }, [open])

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

  const toggleExpand = (id: string) => {
    setExpandedNodes((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const renderSubTree = (parentId: string, depth: number): React.ReactNode => {
    const list = childrenMap.get(parentId) || []
    if (list.length === 0) return null

    return list.map((sub) => {
      const grandChildren = childrenMap.get(sub.id) || []
      const hasChildren = grandChildren.length > 0
      const isExpanded = Boolean(expandedNodes[sub.id])
      const isSelected = activeSubAgentId === sub.id
      const canStop = sub.status !== 'stopped'

      return (
        <div key={sub.id}>
          <div
            style={{ paddingLeft: `${depth * 14 + 6}px` }}
            className={`group flex items-center gap-1.5 pr-2 py-1.5 rounded-lg transition ${
              isSelected
                ? 'bg-white/[0.11] text-white'
                : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  toggleExpand(sub.id)
                }}
                className="w-4 h-4 rounded hover:bg-white/10 flex items-center justify-center text-ag-muted shrink-0"
              >
                {isExpanded ? (
                  <ChevronDown className="w-3 h-3" />
                ) : (
                  <ChevronRight className="w-3 h-3" />
                )}
              </button>
            ) : (
              <span className="w-4 h-4 flex items-center justify-center shrink-0">
                <span className="w-1.5 h-px bg-white/15" />
              </span>
            )}

            <button
              type="button"
              onClick={() => {
                setActiveSubAgent(session.id, sub.id)
                setOpen(false)
              }}
              className="flex-1 min-w-0 flex items-center gap-2 text-left"
            >
              <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass(sub.status)}`} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[12px] font-medium truncate">{sub.title}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded text-[9.5px] shrink-0 ${
                      sub.mode === 'continuable'
                        ? 'bg-sky-500/15 text-sky-300 border border-sky-400/20'
                        : 'bg-purple-500/15 text-purple-300 border border-purple-400/20'
                    }`}
                  >
                    {sub.mode === 'continuable'
                      ? t(locale, 'subAgentModeContinuable')
                      : t(locale, 'subAgentModeInstant')}
                  </span>
                </div>
                {sub.role && (
                  <div className="text-[10.5px] text-ag-muted truncate">{sub.role}</div>
                )}
              </div>
            </button>

            <div className="flex items-center gap-1 shrink-0">
              {isSelected && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
              {canStop && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    void stopSubAgent(session.id, sub.id)
                  }}
                  title={t(locale, 'subAgentStopBtn')}
                  className="px-1.5 py-0.5 rounded-md bg-red-500/15 hover:bg-red-500/30 border border-red-400/25 text-red-200 text-[10.5px] flex items-center gap-1 transition"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>{t(locale, 'subAgentStopBtn')}</span>
                </button>
              )}
            </div>
          </div>

          {hasChildren && isExpanded && (
            <div className="border-l border-white/[0.07] ml-4">
              {renderSubTree(sub.id, depth + 1)}
            </div>
          )}
        </div>
      )
    })
  }

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`h-7 px-2.5 rounded-lg border text-[11.5px] flex items-center gap-1.5 transition ${
          activeSubAgentId
            ? 'bg-sky-500/15 border-sky-400/30 text-sky-200'
            : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-ag-secondary hover:text-white'
        }`}
      >
        <GitBranch className="w-3.5 h-3.5" />
        <span>{t(locale, 'subAgentsBtn')}</span>
        {subAgents.length > 0 && (
          <span className="px-1.5 py-0.2 rounded-full bg-white/[0.1] text-[10.5px] tabular-nums">
            {subAgents.length}
          </span>
        )}
        {runningCount > 0 && (
          <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse" />
        )}
        <ChevronDown className="w-3 h-3 opacity-70" />
      </button>

      {open && (
        <>
          {/* Mobile dimmed backdrop so SubAgent panel sits cleanly centered inside phone viewport */}
          <div
            className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[1px] sm:hidden"
            onClick={() => setOpen(false)}
          />
          <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[min(360px,calc(100vw-24px))] max-h-[75vh] sm:absolute sm:inset-auto sm:top-full sm:left-0 sm:translate-x-0 sm:translate-y-0 sm:mt-1.5 sm:w-[356px] sm:max-h-[420px] overflow-y-auto bg-[#16161b] border border-white/[0.11] rounded-xl shadow-panel p-1.5 z-50 animate-ag-fade-up space-y-1">
          <div className="px-2.5 pt-1 pb-1.5 flex items-center justify-between border-b border-white/[0.06]">
            <span className="text-[11px] font-medium text-ag-muted">
              {t(locale, 'subAgentsTreeTitle')}
            </span>
            <span className="text-[10.5px] text-ag-muted tabular-nums">
              {subAgents.length}
            </span>
          </div>

          {/* Root Session Node */}
          <button
            type="button"
            onClick={() => {
              setActiveSubAgent(session.id, null)
              setOpen(false)
            }}
            className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition ${
              !activeSubAgentId
                ? 'bg-white/[0.11] text-white'
                : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <MessageSquare className="w-3.5 h-3.5 text-white/80 shrink-0" />
              <div className="min-w-0">
                <div className="text-[12px] font-medium truncate">
                  {t(locale, 'subAgentRootLabel')}
                </div>
                <div className="text-[10.5px] text-ag-muted truncate">{session.title}</div>
              </div>
            </div>
            {!activeSubAgentId && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
          </button>

          {/* Level 1 Direct Children expanded automatically */}
          {subAgents.length === 0 ? (
            <div className="px-3 py-4 text-center text-[11.5px] text-ag-muted">
              {t(locale, 'subAgentNoChildren')}
            </div>
          ) : (
            <div className="border-l border-white/[0.08] ml-3.5 pl-1 space-y-0.5">
              {renderSubTree(session.id, 0)}
            </div>
          )}
          </div>
        </>
      )}
    </div>
  )
}
