import React, { useEffect, useRef, useState } from 'react'
import { ClipboardList, X, ChevronRight } from 'lucide-react'
import { outputFolder, type TaskGroup } from '@shared/agent-task'
import type { AgentTask, TaskPlan } from '@shared/agent-task'
import { taskReason } from '@shared/task-reasons'
import type { ProviderUsage } from '@shared/provider-check'
import { resolveModelProfile } from '@shared/models'
import { useAppStore } from '../../store/useAppStore'
import { selectedImageConfig } from '../../store/request-context'
import { AskQuestionCard } from '../Chat/MessageItem'
import { registerBackHandler } from '../../utils/back-navigation'

const labels = {
  running: ['执行中', 'Running'], paused: ['已暂停', 'Paused'], waiting: ['待审批', 'Awaiting approval'],
  failed: ['失败', 'Failed'], stopped: ['已停止', 'Stopped'], completed: ['已完成', 'Completed'],
  denied: ['未批准', 'Denied'], unknown: ['结果待核实', 'Unconfirmed'], done: ['完成', 'Done'], queued: ['排队', 'Queued']
}

function Plan({ task, zh, close }: { task?: AgentTask; zh: boolean; close: () => void }) {
  const st = useAppStore()
  const settings = st.settings!
  const session = st.sessions.find(s => s.id === (task?.sessionId ?? st.activeSessionId))
  const ws = st.workspaces.find(w => w.id === (session?.workspaceId ?? st.activeWorkspaceId))
  const limits = ws?.budgetLimits || settings.budgetLimits
  const sub = session?.subAgents?.find(s => s.id === (task?.agentId ?? st.activeAgentBySession[session!.id]))
  const selected = selectedImageConfig(settings, session || st.draftModels, sub)
  const model = task?.imageModel || selected.imageModel
  const provider = settings.providers.find(p => p.id === (task?.imageProviderId || selected.imageProviderId))
  const pricing = resolveModelProfile(model, settings.modelProfiles).pricing
  const original = task?.plan
  const groups: [TaskGroup, string][] = [['image', zh ? '图像生成与复制' : 'Generate and copy images']]
  if (settings.enableOfficeTools) groups.push(['office', 'Office'])
  if (window.aritsia.platform !== 'android') {
    if (settings.enableAdobeTools) groups.push(['adobe', 'Adobe'])
    groups.push(['mcp', 'MCP'])
  }
  const [images, setImages] = useState(original?.targetImages?.toString() ?? '')
  const [calls, setCalls] = useState(original?.maxCalls || limits?.maxToolCallsPerTask || 30)
  const [price, setPrice] = useState(String(original?.perImageUSD ?? (pricing?.currency !== 'CNY' ? pricing?.perImage : undefined) ?? ''))
  const [max, setMax] = useState(String(original?.maxUSD || limits?.maxCostPerSession || ''))
  const [usage, setUsage] = useState<ProviderUsage>()
  const [loading, setLoading] = useState(false)
  const [unknown, setUnknown] = useState<string[]>([])
  const uncertain = task?.operations.filter(op => op.state === 'unknown') || []
  const estimate = price && images ? Number(price) * Math.max(0, Number(images) - (task?.images || 0)) : null
  const remaining = usage?.metrics.find(m => m.remaining != null && m.unit === 'USD')?.remaining
  const over = max && estimate != null && (task?.estimatedUSD || 0) + estimate > Number(max)
  const lang = (cn: string, en: string) => zh ? cn : en
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const excluded = groups.filter(([key]) => !form.has(key)).map(([key]) => key)
    if (excluded.includes('image') && Number(images)) {
      st.showToast(lang('指定目标图数时请启用图像生成', 'Enable image generation to specify an image target'))
      return
    }
    const plan: TaskPlan = {
      excluded, outputFolder: outputFolder(String(form.get('folder') || '')),
      targetImages: Number(images) || undefined, maxCalls: calls, maxTokens: Number(form.get('tokens')) || undefined, perImageUSD: price ? Number(price) : undefined,
      maxUSD: Number(max) || undefined, allowImageCopies: form.has('copies'), allowNewDocuments: form.has('docs'),
      batchSize: Number(form.get('batch'))
    }
    if (task) void st.resumeTask(task.id, plan, undefined, unknown)
    else void st.sendTextMessage(undefined, undefined, { taskPlan: plan })
    close()
  }
  return <form className="space-y-4 text-sm" onSubmit={submit}>
    <div className="space-y-1">
      <p className="line-clamp-3 font-medium">{task?.title || st.composerPrompt || st.composerAttachments[0]?.name}</p>
      <p className="text-xs text-ag-secondary">{ws?.name} · {provider?.name} · {model}</p>
      <p className="text-xs text-ag-secondary">{lang('工作区', 'Workspace')} · {ws?.primaryFolder}</p>
    </div>
    <fieldset className="flex flex-wrap gap-3">
      <legend className="mb-2">{lang('可用工具范围', 'Enabled tools')}</legend>
      {groups.map(([key, title]) => <label key={key} className="flex gap-2">
        <input type="checkbox" name={key} defaultChecked={!original?.excluded?.includes(key)} />
        {title}
      </label>)}
    </fieldset>
    <label className="block">{lang('生成目录下的子文件夹', 'Subfolder for generated images')}
      <input className="mt-1 w-full" name="folder" maxLength={64} defaultValue={original?.outputFolder}
        placeholder={lang('留空使用默认位置', 'Leave empty for default')}
        onChange={e => {
          try { outputFolder(e.target.value); e.target.setCustomValidity('') }
          catch { e.target.setCustomValidity(lang('请仅使用文字、数字、空格、下划线或短横线', 'Use a single valid folder name')) }
        }} />
    </label>
    <div className="grid grid-cols-2 gap-3 [&_input]:mt-1 [&_input]:w-full">
      <label>{lang('目标总图数', 'Image target')}
        <input type="number" min={Math.max(1, task?.images || 0)} max={5000} placeholder={lang('不指定', 'Optional')}
          value={images} onChange={e => {
            setImages(e.target.value)
            if (Number(e.target.value) > 0) setCalls(Math.min(10000, Math.max(calls, Number(e.target.value) * 3)))
          }} /></label>
      <label>{lang('工具总次数上限', 'Tool call limit')}
        <input required type="number" min={(task?.calls || 0) + 1} max={10000} value={calls || ''}
          onChange={e => setCalls(Number(e.target.value))} /></label>
      <label>{lang('每张估价 · USD', 'USD per image')}
        <input type="number" step="any" min={0} value={price} placeholder={lang('未知', 'Unknown')} onChange={e => setPrice(e.target.value)} /></label>
      <label>{lang('估算费用上限 · USD', 'Estimated cost cap · USD')}
        <input type="number" step="any" min={0.000001} value={max} placeholder={lang('不指定', 'Optional')} onChange={e => setMax(e.target.value)} /></label>
      <label>{lang('每批工具调用数', 'Calls per batch')}
        <input type="number" name="batch" required min={1} max={50} defaultValue={original?.batchSize || settings.taskBatchSize || 12} /></label>
      <label>{lang('Token 总数上限', 'Token limit')}
        <input type="number" min={(task?.tokens || 0) + 1} name="tokens" defaultValue={original?.maxTokens || limits?.maxTokensPerTask || ''}
          placeholder={lang('不指定', 'Optional')} /></label>
      <div className="self-end"><button className="md-button" type="button" disabled={!provider || loading}
        onClick={async () => {
          if (!provider) return
          setLoading(true)
          try { setUsage(await window.aritsia.openai.getProviderUsage(provider)) }
          catch (err) { st.showToast(String(err)) }
          finally { setLoading(false) }
        }}>{loading ? '…' : lang('检查可用额度', 'Check balance')}</button></div>
    </div>
    <div className="text-xs leading-relaxed text-ag-secondary">
      {estimate != null && <p>{lang('剩余图像估价', 'Remaining image estimate')} · ${estimate.toFixed(4)}</p>}
      {usage && (usage.metrics.length ? usage.metrics.map((m, i) => <p key={i}>
        {m.label} · {lang('剩余', 'Remaining')} {m.unlimited ? '∞' : m.remaining ?? '—'} {m.unit}
      </p>) : <p>{usage.message || lang('未提供额度','No balance available')}</p>)}
      {!!over && <p className="text-red-500">{lang('估价超出当前预算，运行时将在额度不足时暂停。', 'Estimate exceeds budget. Work pauses at the limit.')}</p>}
      {remaining != null && estimate != null && remaining < estimate &&
        <p className="text-red-500">{lang('供应商可用额度可能不足。','Provider balance may be insufficient.')}</p>}
      {lang('估价仅计入已配置的价格，实际扣费以供应商为准。授权只适用于本次任务及其子代理。', 'Only configured prices count. The provider determines charges. Authorization covers this task and its children only.')}
    </div>
    {Number(images) > 0 && <p className="text-xs leading-relaxed text-ag-secondary">
      {lang('批准后，Aritsia 可在上述工作区使用指定模型自动生图至目标总数，无须逐次批准。', 'Approval allows image generation in this workspace with the selected provider and model up to the target, without individual prompts.')}
    </p>}
    <label className="flex gap-2"><input type="checkbox" name="copies" defaultChecked={original?.allowImageCopies} />
      {lang('预批准复制生成图到工作区（保留已有文件）', 'Allow new image copies in this workspace')}</label>
    {settings.enableOfficeTools && <label className="flex gap-2"><input type="checkbox" name="docs" defaultChecked={original?.allowNewDocuments} />
      {lang('预批准创建工作区办公文档副本', 'Allow new Office working copies')}</label>}
    {uncertain.length > 0 && <section className="space-y-2 border-t border-ag-border pt-3">
      <p>{lang('以下操作的执行或扣费状态未知。请先核对工作区和供应商用量。', 'Check files and charges for these unconfirmed operations first.')}</p>
      {uncertain.map(o => <label key={o.id} className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={unknown.includes(o.id)}
          onChange={() => setUnknown(prev => prev.includes(o.id) ? prev.filter(id => id !== o.id) : [...prev, o.id])}/>
        <span>{o.label} · {o.requestId}<br/>
          {lang('确认缺失部分未执行，允许补做', 'Missing outputs verified unexecuted. Allow retry of missing work.')}
        </span>
      </label>)}
    </section>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className="md-button" onClick={close}>{lang('取消','Cancel')}</button>
      <button type="submit" className="md-button md-filled">{task ? lang('确认并续作','Confirm and resume') : lang('批准并开始','Approve and start')}</button>
    </div>
  </form>
}

export function TaskCenter() {
  const view = useAppStore(s => s.taskCenter)
  const show = useAppStore(s => s.showTasks)
  const sessions = useAppStore(s => s.sessions)
  const zh = useAppStore(s => s.settings?.locale === 'zh_CN')
  const ref = useRef<HTMLDialogElement>(null)
  const [editing, edit] = useState<string>()
  useEffect(() => {
    if (!view) { edit(undefined); return }
    const dialog = ref.current!
    dialog.showModal()
    const off = registerBackHandler(() => { show(null); return true })
    return () => { dialog.close(); off() }
  }, [view, show])
  if (!view) return null
  const tasks = sessions.flatMap(s => s.agentTasks ?? []).sort((a,b) => b.updatedAt - a.updatedAt)
  const active = tasks.filter(t => !['completed', 'stopped'].includes(t.status))
  const history = tasks.filter(t => ['completed', 'stopped'].includes(t.status))
  const current = tasks.find(t => t.id === editing)
  const plan = view === 'plan' || !!current
  const close = () => show(null)
  return <dialog ref={ref} aria-labelledby="task-title" onCancel={close}
    className="app-no-drag m-auto w-[min(38rem,94vw)] max-w-none rounded-[28px] bg-ag-surface p-0 text-ag-text shadow-xl backdrop:bg-black/40">
    <div className="flex max-h-[85dvh] flex-col [overflow-wrap:anywhere]">
      <div className="flex items-center gap-2 px-5 py-4">
        <ClipboardList size={20} />
        <h2 className="flex-1 text-lg" id="task-title">{plan ? zh ? '任务授权' : 'Task authorization' : zh ? '任务中心' : 'Tasks'}</h2>
        <button className="md-button" onClick={close} aria-label={zh ? '关闭' : 'Close'}><X size={18}/></button>
      </div>
      <div className="overflow-y-auto overscroll-contain px-5 pb-5">
        {plan ? <Plan task={current} zh={zh} close={close} /> : <>
          {!active.length && <p className="py-6 text-center text-sm text-ag-secondary">
            {zh ? '暂无进行中的任务。可从对话框的工具菜单批准并开始长任务。' : 'No active tasks. Authorize a long task from the composer tools menu.'}</p>}
          {active.map(t => <TaskRow key={t.id} task={t} zh={zh} edit={edit} />)}
          {!!history.length && <details><summary className="cursor-pointer py-3 text-sm text-ag-secondary">
            {zh ? '历史任务' : 'History'} · {history.length}</summary>
            {history.map(t => <TaskRow key={t.id} task={t} zh={zh} edit={edit} />)}
          </details>}
        </>}
      </div>
    </div>
  </dialog>
}

function TaskRow({ task: t, zh, edit }: { task: AgentTask; zh: boolean; edit: (id: string) => void }) {
  const st = useAppStore()
  const target = t.plan?.targetImages
  const active = !['completed', 'stopped'].includes(t.status)
  const locale = zh ? 0 : 1
  const open = () => {
    st.selectSession(t.sessionId)
    st.setActiveSubAgent(t.sessionId, t.agentId === t.sessionId ? null : t.agentId)
    st.showTasks(null)
  }
  return <section className="space-y-2 border-t border-ag-border py-4 text-sm">
    <div className="flex items-start gap-2">
      <button onClick={open} className="flex min-w-0 flex-1 items-center gap-1 text-left font-medium">
        <span className="line-clamp-2">{t.title}</span><ChevronRight className="shrink-0" size={15}/>
      </button>
      <span className="shrink-0 text-ag-accent">{labels[t.status][locale]}</span>
    </div>
    {target && <progress max={target} value={t.images} className="h-1.5 w-full accent-ag-accent"/>}
    <p className="text-xs text-ag-secondary">
      {t.images}{target ? ' / ' + target : ''} {zh ? '张图' : 'images'} · {t.calls} {zh ? '次工具调用' : 'calls'} · {t.tokens.toLocaleString()} tokens
      {' · '}{t.unpriced && !t.estimatedUSD ? zh ? '价格未知' : 'Unpriced' : '≈ $' + t.estimatedUSD.toFixed(4) + (t.unpriced ? '+' : '')}
    </p>
    {t.reason && <p className="text-xs text-ag-secondary">{taskReason(t.reason, zh)}</p>}
    {t.operations.map(op => op.pending?.ask).filter(a => !!a).map(ask =>
      ask.kind !== 'confirmation' ? <AskQuestionCard key={ask.askId} ask={ask} locale={st.settings!.locale}/> :
      <div key={ask.askId} className="space-y-2 py-2">
        <pre className="max-h-52 overflow-y-auto whitespace-pre-wrap font-sans text-sm [overflow-wrap:anywhere]">{ask.question}</pre>
        {st.queuedDecisions.includes(ask.askId) ? <p>{zh ? '已记录决定，等待当前步骤完成' : 'Decision queued'}</p> :
        <div className="flex flex-wrap justify-end gap-2">{ask.options.map((opt, index) =>
          <button key={index} className={index ? 'md-button' : 'md-button md-filled'}
            onClick={() => void st.answerAskQuestion(ask.askId, opt, false)}>{opt}</button>)}</div>}
      </div>)}
    {!!t.operations.length && <details className="text-xs"><summary className="cursor-pointer py-1 text-ag-secondary">
      {zh ? '执行清单' : 'Activity'} · {t.operations.length}</summary>
      {t.operations.map(op => <div key={op.id} className="border-l border-ag-border py-1 pl-3">
        <span className="text-ag-secondary">{labels[op.state][locale]} · {op.name} · {new Date(op.startedAt).toLocaleTimeString()}</span>
        <p>{op.assetId && <strong>{op.assetId} · </strong>}{op.label} {op.result}</p>
        {!!op.inputs?.length && <p>{zh ? '输入' : 'Inputs'} · {op.inputs.join(', ')}</p>}
        {op.requestId && <p className="text-ag-secondary">{op.requestId}{op.estimatedUSD != null && ' · ≈ $' + op.estimatedUSD.toFixed(4)}</p>}
        {op.assets?.map(a => <p key={a.id} className="text-ag-secondary">{a.path}</p>)}
      </div>)}
    </details>}
    {active && <div className="flex justify-end gap-1">
      {t.status === 'running' && st.activeTextTasks[t.agentId] &&
        <button className="md-button" disabled={t.reason === 'manual_pause'}
          onClick={() => void window.aritsia.openai.pauseTask(st.activeTextTasks[t.agentId].requestId)}>
          {t.reason === 'manual_pause' ? zh ? '等待当前步骤结束' : 'Pausing…' : zh ? '暂停' : 'Pause'}
        </button>}
      <button className="md-button" onClick={() => void st.stopTask(t.id)}>{zh ? '停止' : 'Stop'}</button>
      {!st.activeTextTasks[t.agentId] && <button className="md-button" onClick={() => edit(t.id)}>{zh ? '调整额度并续作' : 'Review and resume'}</button>}
    </div>}
  </section>
}
