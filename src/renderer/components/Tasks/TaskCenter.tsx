import { memo, useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ChevronRight, ClipboardList } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentTask } from '@shared/agent-task'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { TaskDetail, TaskStatus, isHistory } from './TaskDetail'
import { TaskPlanForm } from './TaskPlanForm'

function PageHeader({ title, zh, back }: { title: string; zh: boolean; back: () => void }) {
  return (
    <header className="flex shrink-0 items-center gap-3 px-3 py-2.5">
      <button type="button" className="md-icon-button" onClick={back} aria-label={zh ? '返回' : 'Back'}>
        <ArrowLeft size={22} aria-hidden />
      </button>
      <h1 className="text-xl">{title}</h1>
    </header>
  )
}

interface TaskListProps {
  title: string
  tasks: AgentTask[]
  selected?: string
  zh: boolean
  onSelect: (id: string) => void
}

function TaskList({ title, tasks, selected, zh, onSelect }: TaskListProps) {
  if (!tasks.length) return null
  const updated = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  })
  return (
    <section className="mb-4">
      <h2 className="flex items-center justify-between px-3 py-2 text-xs font-medium text-ag-secondary">
        {title}<span className="tabular-nums">{tasks.length}</span>
      </h2>
      {tasks.map(task => {
        const current = selected === task.id
        return (
          <button
            type="button"
            key={task.id}
            aria-current={current ? 'true' : undefined}
            onClick={() => onSelect(task.id)}
            className={`flex w-full items-center gap-2 rounded-2xl p-3 text-left text-sm transition-colors ${
              current ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]' : 'hover:bg-ag-hover'
            }`}
          >
            <span className="min-w-0 flex-1 space-y-1.5">
              <span className="line-clamp-2 font-medium">{task.title}</span>
              <span className={`flex flex-wrap items-center justify-between gap-1 text-xs ${current ? '' : 'text-ag-secondary'}`}>
                <TaskStatus status={task.status} zh={zh} selected={current} />
                <time className="tabular-nums">{updated.format(task.updatedAt)}</time>
              </span>
            </span>
            {selected === undefined && <ChevronRight size={16} className="shrink-0 text-ag-muted" aria-hidden />}
          </button>
        )
      })}
    </section>
  )
}

export const TaskCenter = memo(function TaskCenter({ compact }: { compact: boolean }) {
  const newPlan = useAppStore(s => s.mainView === 'task_plan')
  const previous = useAppStore(s => s.previousMainView)
  const setMainView = useAppStore(s => s.setMainView)
  const zh = useAppStore(s => s.settings?.locale === 'zh_CN')
  // Streaming chat tokens update sessions much more frequently than their task ledgers.
  const ledgers = useAppStore(useShallow(s => s.sessions.map(session => session.agentTasks)))
  const tasks = ledgers.flatMap(ledger => ledger ?? []).sort((a, b) => b.updatedAt - a.updatedAt)
  const active = tasks.filter(task => !isHistory(task))
  const history = tasks.filter(isHistory)
  const first = active[0] ?? history[0]
  const [selectedId, setSelectedId] = useState(first?.id)
  const [page, setPage] = useState<'list' | 'detail' | 'review'>('list')
  // Live updates reorder tasks and can move the selected task into history.
  const selected = tasks.find(task => task.id === selectedId)
  const current = selected ?? first
  const showDetail = !compact || (page !== 'list' && !!selected)
  const reviewing = page === 'review' && !!selected && !isHistory(selected)

  const back = useCallback(() => {
    if (reviewing) setPage('detail')
    else if (!newPlan && compact && showDetail) setPage('list')
    else setMainView(previous)
  }, [reviewing, newPlan, compact, showDetail, previous, setMainView])
  useAndroidBackHandler(true, back)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented) return
      if (!document.querySelector('dialog[open]')) back()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [back])

  if (newPlan || reviewing) {
    return (
      <main className="ag-workspace flex min-h-0 flex-1 flex-col bg-ag-bg [overflow-wrap:anywhere]">
        <div className="mx-auto w-full max-w-3xl sm:px-4">
          <PageHeader title={zh ? '任务授权' : 'Task authorization'} zh={zh} back={back} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full max-w-3xl px-5 pb-8 pt-3 sm:px-8">
            <TaskPlanForm task={newPlan ? undefined : selected} zh={zh} close={back} />
          </div>
        </div>
      </main>
    )
  }

  const title = zh ? '任务中心' : 'Tasks'
  if (!current) {
    return (
      <main className="ag-workspace flex min-h-0 flex-1 flex-col bg-ag-bg">
        <PageHeader title={title} zh={zh} back={back} />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 pb-12 text-sm text-ag-secondary">
          <ClipboardList size={40} strokeWidth={1.5} aria-hidden />
          {zh ? '暂无任务' : 'No tasks'}
        </div>
      </main>
    )
  }

  const listProps = {
    zh,
    selected: compact ? undefined : current.id,
    onSelect: (id: string) => {
      setSelectedId(id)
      setPage('detail')
    }
  }
  return (
    <main className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-ag-sidebar [overflow-wrap:anywhere]">
      <aside className={`min-h-0 flex-col ${compact
        ? showDetail ? 'hidden' : 'flex w-full bg-ag-bg'
        : 'flex w-[clamp(280px,30vw,380px)] shrink-0'}`}>
        <PageHeader title={title} zh={zh} back={back} />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          <TaskList {...listProps} title={zh ? '当前任务' : 'Active'} tasks={active} />
          <TaskList {...listProps} title={zh ? '历史任务' : 'History'} tasks={history} />
        </div>
      </aside>
      {showDetail && (
        <div className="ag-workspace flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ag-bg">
          {compact && <PageHeader title={zh ? '任务详情' : 'Task details'} zh={zh} back={back} />}
          <TaskDetail
            key={current.id}
            task={current}
            zh={zh}
            onReview={() => {
              setSelectedId(current.id)
              setPage('review')
            }}
          />
        </div>
      )}
    </main>
  )
})
