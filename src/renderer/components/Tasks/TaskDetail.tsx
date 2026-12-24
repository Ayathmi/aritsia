import {
  ArrowUpRight, ChevronRight, CircleAlert, CircleCheck, CircleHelp, CirclePause, CircleStop,
  Clock3, Cpu, Folder, Image as ImageIcon, LoaderCircle, Pause, Play, ShieldQuestion, Square
} from 'lucide-react'
import type { AgentTask, TaskOperation } from '@shared/agent-task'
import { taskReason } from '@shared/task-reasons'
import { useAppStore } from '../../store/useAppStore'
import { AskQuestionCard } from '../Chat/MessageItem'

const statuses = {
  running: { zh: '执行中', en: 'Running', icon: LoaderCircle, color: 'text-ag-accent' },
  paused: { zh: '已暂停', en: 'Paused', icon: CirclePause, color: 'text-ag-warn' },
  waiting: { zh: '待审批', en: 'Awaiting approval', icon: ShieldQuestion, color: 'text-ag-warn' },
  failed: { zh: '失败', en: 'Failed', icon: CircleAlert, color: 'text-ag-danger' },
  stopped: { zh: '已停止', en: 'Stopped', icon: CircleStop, color: 'text-ag-secondary' },
  completed: { zh: '已完成', en: 'Completed', icon: CircleCheck, color: 'text-ag-success' },
  denied: { zh: '未批准', en: 'Denied', icon: CircleStop, color: 'text-ag-danger' },
  unknown: { zh: '结果待核实', en: 'Unconfirmed', icon: CircleHelp, color: 'text-ag-warn' },
  done: { zh: '完成', en: 'Done', icon: CircleCheck, color: 'text-ag-success' },
  queued: { zh: '排队', en: 'Queued', icon: Clock3, color: 'text-ag-secondary' }
}

export function isHistory(task: AgentTask) {
  return task.status === 'completed' || task.status === 'stopped'
}

export function TaskStatus({ status, zh, selected }: {
  status: AgentTask['status'] | TaskOperation['state']
  zh: boolean
  selected?: boolean
}) {
  const { icon: Icon, color, ...label } = statuses[status]
  return (
    <span className={`inline-flex items-center gap-1.5 font-medium ${selected ? '' : color}`}>
      <Icon size={15} aria-hidden className={status === 'running' ? 'motion-safe:animate-spin' : ''} />
      {zh ? label.zh : label.en}
    </span>
  )
}

function TaskProgress({ task, zh }: { task: AgentTask; zh: boolean }) {
  const target = task.plan?.targetImages
  const cost = task.unpriced && !task.estimatedUSD
    ? zh ? '价格未知' : 'Unpriced'
    : '$' + task.estimatedUSD.toFixed(4) + (task.unpriced ? '+' : '')
  const metrics = [
    [zh ? '图像' : 'Images', target ? `${task.images} / ${target}` : task.images],
    [zh ? '工具调用' : 'Tool calls', task.calls],
    ['Tokens', task.tokens.toLocaleString()],
    [zh ? '估算费用' : 'Estimated cost', cost]
  ]
  return (
    <section className="space-y-4 border-y border-ag-border py-5">
      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-ag-secondary">{label}</dt>
            <dd className="mt-1 text-lg font-medium tabular-nums lg:text-xl">{value}</dd>
          </div>
        ))}
      </dl>
      {target && (
        <progress
          aria-label={zh ? '图像生成进度' : 'Image progress'}
          max={target}
          value={task.images}
          className="block h-1.5 w-full appearance-none overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-ag-hover [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-ag-accent"
        />
      )}
    </section>
  )
}

function TaskActivity({ operations, zh }: { operations: TaskOperation[]; zh: boolean }) {
  if (!operations.length) return null
  return (
    <section>
      <h3 className="mb-2 flex items-baseline gap-2 text-base font-medium">
        {zh ? '执行清单' : 'Activity'}
        <span className="text-sm text-ag-secondary">{operations.length}</span>
      </h3>
      {operations.slice().reverse().map(op => (
        <details key={op.id} className="group border-b border-ag-border last:border-0">
          <summary className="flex cursor-pointer items-center gap-3 py-3">
            <ChevronRight size={16} aria-hidden className="shrink-0 text-ag-secondary group-open:rotate-90" />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ag-secondary">
                <TaskStatus status={op.state} zh={zh} />
                <span>{op.name}</span>
                <time className="ml-auto tabular-nums">{new Date(op.startedAt).toLocaleTimeString()}</time>
              </span>
              <span className="mt-1 block">{op.assetId && <strong>{op.assetId} · </strong>}{op.label}</span>
            </span>
          </summary>
          <div className="select-text space-y-1 pb-4 pl-7 text-xs leading-relaxed text-ag-secondary">
            {op.result && <p className="whitespace-pre-wrap text-ag-text">{op.result}</p>}
            {!!op.inputs?.length && <p>{zh ? '输入' : 'Inputs'} · {op.inputs.join(', ')}</p>}
            {op.requestId && <p>{op.requestId}</p>}
            {op.estimatedUSD != null && <p>≈ ${op.estimatedUSD.toFixed(4)}</p>}
            {op.assets?.map(asset => <p key={asset.id}>{asset.path}</p>)}
          </div>
        </details>
      ))}
    </section>
  )
}

export function TaskDetail({ task, zh, onReview }: { task: AgentTask; zh: boolean; onReview: () => void }) {
  const workspace = useAppStore(s => s.workspaces.find(w => w.id === task.workspaceId))
  const requestId = useAppStore(s => s.activeTextTasks[task.agentId]?.requestId)
  const stopTask = useAppStore(s => s.stopTask)
  const open = () => {
    const st = useAppStore.getState()
    st.selectSession(task.sessionId)
    st.setActiveSubAgent(task.sessionId, task.agentId === task.sessionId ? null : task.agentId)
  }
  const pausing = task.reason === 'manual_pause'
  const locale = zh ? 'zh_CN' : 'en_US'
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-[920px] space-y-6 px-5 pb-8 pt-4 text-sm md:px-8 md:pt-8 lg:px-10">
          <header className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <TaskStatus status={task.status} zh={zh} />
              <time className="ml-auto text-xs text-ag-secondary">
                {new Date(task.updatedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}
              </time>
            </div>
            <h2 className="select-text text-xl font-medium tracking-tight lg:text-2xl">{task.title}</h2>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-ag-secondary [&_svg]:shrink-0">
              {workspace && <span className="flex items-center gap-2"><Folder size={15} aria-hidden />{workspace.name}</span>}
              <span className="flex items-center gap-2"><Cpu size={15} aria-hidden />{task.model}</span>
              {task.imageModel && <span className="flex items-center gap-2"><ImageIcon size={15} aria-hidden />{task.imageModel}</span>}
            </div>
          </header>
          <TaskProgress task={task} zh={zh} />
          {task.reason && <p className="select-text text-ag-secondary">{taskReason(task.reason, zh)}</p>}
          {task.operations.map(op => op.pending && (
            <AskQuestionCard key={op.pending.ask.askId} ask={op.pending.ask} locale={locale} />
          ))}
          <TaskActivity operations={task.operations} zh={zh} />
        </div>
      </div>
      <footer className="shrink-0 border-t border-ag-border">
        <div className="mx-auto flex max-w-[920px] flex-wrap items-center justify-end gap-1 px-3 py-2 md:px-6 md:py-3 lg:px-8">
          <button type="button" className="md-button mr-auto" onClick={open} title={zh ? '打开会话' : 'Open chat'}>
            <ArrowUpRight size={18} aria-hidden />
            <span className={!isHistory(task) ? 'max-[419px]:sr-only' : undefined}>{zh ? '打开会话' : 'Open chat'}</span>
          </button>
          {!isHistory(task) && <>
            {task.status === 'running' && requestId && (
              <button type="button" className="md-button" disabled={pausing}
                onClick={() => void window.aritsia.openai.pauseTask(requestId)}>
                <Pause size={16} aria-hidden />
                {pausing ? zh ? '等待当前步骤结束' : 'Pausing…' : zh ? '暂停' : 'Pause'}
              </button>
            )}
            <button type="button" className="md-button" onClick={() => void stopTask(task.id)}>
              <Square size={15} aria-hidden className="max-[419px]:hidden" />{zh ? '停止' : 'Stop'}
            </button>
            {!requestId && (
              <button type="button" className="md-button md-filled" onClick={onReview}>
                <Play size={16} aria-hidden />{zh ? '调整额度并续作' : 'Review and resume'}
              </button>
            )}
          </>}
        </div>
      </footer>
    </>
  )
}
