import React, { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { outputFolder, type AgentTask, type TaskGroup, type TaskPlan } from '@shared/agent-task'
import { taskLimits } from '@shared/task-limits'
import type { ProviderUsage } from '@shared/provider-check'
import { resolveModelProfile } from '@shared/models'
import { useAppStore } from '../../store/useAppStore'
import { selectedImageConfig } from '../../store/request-context'

type PlanProps = { zh: boolean } & (
  | { task?: never; close: () => void; saving?: never; save?: never }
  | { task: AgentTask; close?: never; saving: boolean; save: (plan: TaskPlan) => Promise<boolean> }
)

// A single step can overshoot its ceiling. Leave that saved value valid when editing another field.
function minimumCount(used = 0, saved = used) {
  return Math.max(1, Math.min(used, saved))
}

export function TaskPlanForm({ task, zh, close, saving, save }: PlanProps) {
  const { settings, ws, model, provider, title, showToast, sendTextMessage } = useAppStore(useShallow(st => {
    const settings = st.settings!
    const session = st.sessions.find(s => s.id === (task?.sessionId ?? st.activeSessionId))
    const ws = st.workspaces.find(w => w.id === (task?.workspaceId ?? session?.workspaceId ?? st.activeWorkspaceId))
    const sub = session?.subAgents?.find(s => s.id === (task?.agentId ?? st.activeAgentBySession[session!.id]))
    const selected = selectedImageConfig(settings, session || st.draftModels, sub)
    return {
      settings, ws, model: task?.imageModel || selected.imageModel,
      provider: settings.providers.find(p => p.id === (task?.imageProviderId || selected.imageProviderId)),
      title: task?.title ?? (st.composerPrompt || st.composerAttachments[0]?.name),
      showToast: st.showToast, sendTextMessage: st.sendTextMessage
    }
  }))
  const limits = taskLimits(settings.budgetLimits, ws?.budgetLimits)
  const pricing = resolveModelProfile(model, settings.modelProfiles).pricing
  const original = task?.plan
  const running = task?.status === 'running'
  const groups: [TaskGroup, string][] = [['image', zh ? '图像生成与复制' : 'Generate and copy images']]
  if (settings.enableOfficeTools) groups.push(['office', 'Office'])
  if (window.aritsia.platform !== 'android') {
    if (settings.enableAdobeTools) groups.push(['adobe', 'Adobe'])
    groups.push(['mcp', 'MCP'])
  }
  const defaultPrice = pricing?.currency !== 'CNY' ? pricing?.perImage : undefined
  const [images, setImages] = useState(original?.targetImages?.toString() ?? '')
  const [price, setPrice] = useState(String((task ? original?.perImageUSD : defaultPrice) ?? ''))
  const [max, setMax] = useState(String((task ? original?.maxUSD : limits.maxCostPerSession) || ''))
  const [usage, setUsage] = useState<ProviderUsage>()
  const [loading, setLoading] = useState(false)
  const [dirty, setDirty] = useState(false)
  const effectivePrice = price ? Number(price) : defaultPrice
  const effectiveMax = Number(max) || limits.maxCostPerSession
  const estimate = effectivePrice != null && images ? effectivePrice * Math.max(0, Number(images) - (task?.images || 0)) : null
  const remaining = usage?.metrics.find(m => m.remaining != null && m.unit === 'USD')?.remaining
  const over = effectiveMax && estimate != null && (task?.estimatedUSD || 0) + estimate > effectiveMax
  const lang = (cn: string, en: string) => zh ? cn : en
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const plan: TaskPlan = {
      ...original,
      targetImages: Number(images) || undefined, maxCalls: Number(form.get('calls')) || undefined,
      maxTokens: Number(form.get('tokens')) || undefined, perImageUSD: price ? Number(price) : undefined,
      maxUSD: Number(max) || undefined, batchSize: Number(form.get('batch')) || undefined
    }
    if (!running) {
      const hidden = original?.excluded?.filter(key => !groups.some(([group]) => group === key)) ?? []
      plan.excluded = [...hidden, ...groups.filter(([key]) => !form.has(key)).map(([key]) => key)]
      plan.outputFolder = outputFolder(String(form.get('folder') || ''))
      plan.allowImageCopies = form.has('copies')
      if (!task || settings.enableOfficeTools) plan.allowNewDocuments = form.has('docs')
    }
    if (plan.excluded?.includes('image') && plan.targetImages) {
      showToast(lang('指定目标图数时请启用图像生成', 'Enable image generation to specify an image target'))
      return
    }
    if (task) {
      if (await save(plan)) setDirty(false)
      return
    }
    void sendTextMessage(undefined, undefined, { taskPlan: plan })
    close()
  }
  const scope = <>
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
  </>
  const grants = <>
    <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" name="copies" defaultChecked={original?.allowImageCopies} />
      {lang('预批准复制生成图到工作区（保留已有文件）', 'Allow new image copies in this workspace')}</label>
    {settings.enableOfficeTools && <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" name="docs" defaultChecked={original?.allowNewDocuments} />
      {lang('预批准创建工作区办公文档副本', 'Allow new Office working copies')}</label>}
  </>
  return <form className="text-sm" onSubmit={submit} onChange={task ? () => setDirty(true) : undefined}>
    <fieldset className="min-w-0 space-y-5" disabled={saving}>
      {task ? <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-medium">{lang('任务额度', 'Task limits')}</h3>
        <span role="status" className="text-xs text-ag-secondary">
          {dirty ? lang('未保存', 'Unsaved') : task.pendingLimits && lang('下一步生效', 'Applies next step')}
        </span>
      </div> : <>
        <div className="space-y-1">
          <p className="line-clamp-3 text-lg font-medium">{title}</p>
          <p className="text-xs text-ag-secondary">{[ws?.name, provider?.name, model].filter(Boolean).join(' · ')}</p>
          <p className="text-xs text-ag-secondary">{lang('工作区', 'Workspace')} · {ws?.primaryFolder}</p>
        </div>
        {scope}
      </>}
      <div className="grid grid-cols-2 items-end gap-4 sm:grid-cols-3 [&_input]:mt-1 [&_input]:w-full [&_label]:min-w-0">
        <label>{lang('目标总图数', 'Image target')}
          <input className="md-field" type="number" name="images" min={minimumCount(task?.images, original?.targetImages)}
            placeholder={lang('不指定', 'Optional')}
            value={images} onChange={e => setImages(e.target.value)} /></label>
        <label>{lang('工具总次数上限', 'Tool call limit')}
          <input className="md-field" type="number" name="calls" min={minimumCount(task?.calls, original?.maxCalls)}
            defaultValue={original?.maxCalls || ''}
            placeholder={limits.maxToolCallsPerTask ? String(limits.maxToolCallsPerTask) : lang('不限', 'No limit')} /></label>
        <label>{lang('每张估价 · USD', 'USD per image')}
          <input className="md-field" type="number" name="price" step="any" min={0} value={price}
            placeholder={task && defaultPrice != null ? String(defaultPrice) : lang('未知', 'Unknown')} onChange={e => setPrice(e.target.value)} /></label>
        <label>{lang('估算费用上限 · USD', 'Estimated cost cap · USD')}
          <input className="md-field" type="number" name="maxUSD" step="any" min={0.000001} value={max}
            placeholder={task && limits.maxCostPerSession ? String(limits.maxCostPerSession) : lang('不指定', 'Optional')} onChange={e => setMax(e.target.value)} /></label>
        <label>{lang('每批工具调用数', 'Calls per batch')}
          <input className="md-field" type="number" name="batch" required={!task} min={1} max={50}
            defaultValue={task ? original?.batchSize ?? '' : settings.taskBatchSize || 12} placeholder={String(settings.taskBatchSize || 12)} /></label>
        <label>{lang('Token 总数上限', 'Token limit')}
          <input className="md-field" type="number" name="tokens" min={minimumCount(task?.tokens, original?.maxTokens)}
            defaultValue={(task ? original?.maxTokens : limits.maxTokensPerTask) || ''}
            placeholder={task && limits.maxTokensPerTask ? String(limits.maxTokensPerTask) : lang('不指定', 'Optional')} /></label>
      </div>
      {task && !running && <details className="space-y-3">
        <summary className="cursor-pointer font-medium">{lang('任务授权', 'Task authorization')}</summary>
        {scope}
        {grants}
      </details>}
      <div className="space-y-1 text-xs leading-relaxed text-ag-secondary">
        {task && Number(images) > 0 && <p>{lang('保存即授权自动生图至目标总数。', 'Saving authorizes automatic image generation up to the target.')}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button className="md-button md-tonal" type="button" disabled={!provider || loading}
            onClick={async () => {
              if (!provider) return
              setLoading(true)
              try { setUsage(await window.aritsia.openai.getProviderUsage(provider)) }
              catch (err) { showToast(String(err)) }
              finally { setLoading(false) }
            }}>{loading ? '…' : lang('检查可用额度', 'Check balance')}</button>
          {task && <button type="submit" className="md-button md-filled" disabled={!dirty}>
            {saving ? lang('保存中…', 'Saving…') : lang('保存', 'Save')}
          </button>}
        </div>
        {estimate != null && <p>{lang('剩余图像估价', 'Remaining image estimate')} · ${estimate.toFixed(4)}</p>}
        {usage && (usage.metrics.length ? usage.metrics.map((m, i) => <p key={i}>
          {m.label} · {lang('剩余', 'Remaining')} {m.unlimited ? '∞' : m.remaining ?? '—'} {m.unit}
        </p>) : <p>{usage.message || lang('未提供额度','No balance available')}</p>)}
        {!!over && <p className="text-ag-danger">{lang('估价超出当前预算，运行时将在额度不足时暂停。', 'Estimate exceeds budget. Work pauses at the limit.')}</p>}
        {remaining != null && estimate != null && remaining < estimate &&
          <p className="text-ag-danger">{lang('供应商可用额度可能不足。','Provider balance may be insufficient.')}</p>}
        {!task && <p>{lang('估价仅计入已配置的价格，实际扣费以供应商为准。授权只适用于本次任务及其子代理。', 'Only configured prices count. The provider determines charges. Authorization covers this task and its children only.')}</p>}
      </div>
      {!task && <>
        {Number(images) > 0 && <p className="text-xs leading-relaxed text-ag-secondary">
          {lang('批准后，Aritsia 可在上述工作区使用指定模型自动生图至目标总数，无须逐次批准。', 'Approval allows image generation in this workspace with the selected provider and model up to the target, without individual prompts.')}
        </p>}
        {grants}
        <div className="flex flex-wrap justify-end gap-2 border-t border-ag-border pt-4">
          <button type="button" className="md-button" onClick={close}>{lang('取消','Cancel')}</button>
          <button type="submit" className="md-button md-filled">{lang('批准并开始','Approve and start')}</button>
        </div>
      </>}
    </fieldset>
  </form>
}
