import React, { useState } from 'react'
import { outputFolder, type AgentTask, type TaskGroup, type TaskPlan } from '@shared/agent-task'
import type { ProviderUsage } from '@shared/provider-check'
import { resolveModelProfile } from '@shared/models'
import { useAppStore } from '../../store/useAppStore'
import { selectedImageConfig } from '../../store/request-context'

export function TaskPlanForm({ task, zh, close }: { task?: AgentTask; zh: boolean; close: () => void }) {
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
  return <form className="space-y-5 text-sm" onSubmit={submit}>
    <div className="space-y-1">
      <p className="line-clamp-3 text-lg font-medium">{task?.title || st.composerPrompt || st.composerAttachments[0]?.name}</p>
      <p className="text-xs text-ag-secondary">{[ws?.name, provider?.name, model].filter(Boolean).join(' · ')}</p>
      <p className="text-xs text-ag-secondary">{lang('工作区', 'Workspace')} · {ws?.primaryFolder}</p>
    </div>
    <fieldset className="flex flex-wrap gap-x-5 gap-y-1 border-t border-ag-border pt-2">
      <legend className="pr-3 font-medium">{lang('可用工具范围', 'Enabled tools')}</legend>
      {groups.map(([key, title]) => <label key={key} className="flex min-h-9 cursor-pointer items-center gap-2">
        <input type="checkbox" name={key} defaultChecked={!original?.excluded?.includes(key)} />
        {title}
      </label>)}
    </fieldset>
    <label className="block">{lang('生成目录下的子文件夹', 'Subfolder for generated images')}
      <input className="md-field mt-1 w-full" name="folder" maxLength={64} defaultValue={original?.outputFolder}
        placeholder={lang('留空使用默认位置', 'Leave empty for default')}
        onChange={e => {
          try { outputFolder(e.target.value); e.target.setCustomValidity('') }
          catch { e.target.setCustomValidity(lang('请仅使用文字、数字、空格、下划线或短横线', 'Use a single valid folder name')) }
        }} />
    </label>
    <div className="grid grid-cols-2 items-end gap-4 sm:grid-cols-3 [&_input]:mt-1 [&_input]:w-full [&_label]:min-w-0">
      <label>{lang('目标总图数', 'Image target')}
        <input className="md-field" type="number" min={Math.max(1, task?.images || 0)} max={5000} placeholder={lang('不指定', 'Optional')}
          value={images} onChange={e => {
            setImages(e.target.value)
            if (Number(e.target.value) > 0) setCalls(Math.min(10000, Math.max(calls, Number(e.target.value) * 3)))
          }} /></label>
      <label>{lang('工具总次数上限', 'Tool call limit')}
        <input required className="md-field" type="number" min={(task?.calls || 0) + 1} max={10000} value={calls || ''}
          onChange={e => setCalls(Number(e.target.value))} /></label>
      <label>{lang('每张估价 · USD', 'USD per image')}
        <input className="md-field" type="number" step="any" min={0} value={price} placeholder={lang('未知', 'Unknown')} onChange={e => setPrice(e.target.value)} /></label>
      <label>{lang('估算费用上限 · USD', 'Estimated cost cap · USD')}
        <input className="md-field" type="number" step="any" min={0.000001} value={max} placeholder={lang('不指定', 'Optional')} onChange={e => setMax(e.target.value)} /></label>
      <label>{lang('每批工具调用数', 'Calls per batch')}
        <input className="md-field" type="number" name="batch" required min={1} max={50} defaultValue={original?.batchSize || settings.taskBatchSize || 12} /></label>
      <label>{lang('Token 总数上限', 'Token limit')}
        <input className="md-field" type="number" min={(task?.tokens || 0) + 1} name="tokens" defaultValue={original?.maxTokens || limits?.maxTokensPerTask || ''}
          placeholder={lang('不指定', 'Optional')} /></label>
    </div>
    <div className="space-y-1 text-xs leading-relaxed text-ag-secondary">
      <button className="md-button md-tonal" type="button" disabled={!provider || loading}
        onClick={async () => {
          if (!provider) return
          setLoading(true)
          try { setUsage(await window.aritsia.openai.getProviderUsage(provider)) }
          catch (err) { st.showToast(String(err)) }
          finally { setLoading(false) }
        }}>{loading ? '…' : lang('检查可用额度', 'Check balance')}</button>
      {estimate != null && <p>{lang('剩余图像估价', 'Remaining image estimate')} · ${estimate.toFixed(4)}</p>}
      {usage && (usage.metrics.length ? usage.metrics.map((m, i) => <p key={i}>
        {m.label} · {lang('剩余', 'Remaining')} {m.unlimited ? '∞' : m.remaining ?? '—'} {m.unit}
      </p>) : <p>{usage.message || lang('未提供额度','No balance available')}</p>)}
      {!!over && <p className="text-ag-danger">{lang('估价超出当前预算，运行时将在额度不足时暂停。', 'Estimate exceeds budget. Work pauses at the limit.')}</p>}
      {remaining != null && estimate != null && remaining < estimate &&
        <p className="text-ag-danger">{lang('供应商可用额度可能不足。','Provider balance may be insufficient.')}</p>}
      <p>{lang('估价仅计入已配置的价格，实际扣费以供应商为准。授权只适用于本次任务及其子代理。', 'Only configured prices count. The provider determines charges. Authorization covers this task and its children only.')}</p>
    </div>
    {Number(images) > 0 && <p className="text-xs leading-relaxed text-ag-secondary">
      {lang('批准后，Aritsia 可在上述工作区使用指定模型自动生图至目标总数，无须逐次批准。', 'Approval allows image generation in this workspace with the selected provider and model up to the target, without individual prompts.')}
    </p>}
    <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" name="copies" defaultChecked={original?.allowImageCopies} />
      {lang('预批准复制生成图到工作区（保留已有文件）', 'Allow new image copies in this workspace')}</label>
    {settings.enableOfficeTools && <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" name="docs" defaultChecked={original?.allowNewDocuments} />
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
    <div className="flex flex-wrap justify-end gap-2 border-t border-ag-border pt-4">
      <button type="button" className="md-button" onClick={close}>{lang('取消','Cancel')}</button>
      <button type="submit" className="md-button md-filled">{task ? lang('确认并续作','Confirm and resume') : lang('批准并开始','Approve and start')}</button>
    </div>
  </form>
}
