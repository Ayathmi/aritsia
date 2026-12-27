import { useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { getModelContextLimit, lookupKnownTextModelContextLength } from '@shared/models'
import type { ContextBreakdown, Locale, Session, SubAgentSession, Workspace } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { AnchoredPopover } from '../ui/AnchoredPopover'
import { type ContextReading, useContextUsage } from './useContextUsage'

const categories: { key: keyof ContextBreakdown; zh: string; en: string; color: string }[] = [
  { key: 'conversation', zh: '模型对话', en: 'Conversation', color: 'bg-ag-accent' },
  { key: 'tools', zh: '工具调用', en: 'Tools', color: 'bg-[var(--ag-plot-teal)]' },
  { key: 'other', zh: '其他', en: 'Other', color: 'bg-[var(--ag-plot-purple)]' }
]

function percent(tokens: number, total: number) {
  if (!tokens || !total) return '0%'
  const value = 100 * tokens / total
  return value < 0.1 ? '<0.1%' : Math.round(value * 10) / 10 + '%'
}

function contextLabel(reading: ContextReading, limit: number) {
  if (reading.tokens == null) return reading.unavailable ? '—' : '…'
  return (reading.estimated ? '≈' : '') + percent(reading.tokens, limit)
}

interface DetailsProps {
  locale: Locale
  reading: ContextReading
  limit: number
  defaultLimit: boolean
  projecting: boolean
  conversation?: boolean
}

export function ContextDetails({ locale, reading, limit, defaultLimit, projecting, conversation }: DetailsProps) {
  const zh = locale === 'zh_CN'
  const { tokens, breakdown, estimated } = reading
  const format = (n: number) => n.toLocaleString(zh ? 'zh-CN' : 'en-US')
  const source = conversation ? zh ? '会话上下文估算' : 'Estimated conversation context'
    : projecting ? zh ? '预计输入' : 'Projected input'
    : estimated ? zh ? '估算输入与输出' : 'Estimated input + output'
      : zh ? '服务商计量 · 输入与输出' : 'Reported input + output'
  return (
    <div className="space-y-3 tabular-nums">
      <div className="text-xs text-ag-secondary [overflow-wrap:anywhere]">{reading.model}</div>
      {tokens == null ? (
        <div role="status" className="text-sm text-ag-secondary">
          {reading.unavailable ? zh ? '暂无用量数据' : 'Usage unavailable'
            : projecting ? zh ? '正在估算…' : 'Estimating…' : zh ? '等待用量数据…' : 'Waiting for usage…'}
        </div>
      ) : <>
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <span className="text-2xl font-medium">{contextLabel(reading, limit)}</span>
          <span>{format(tokens)} / {format(limit)} tokens</span>
        </div>
        <div className="flex h-2 overflow-hidden rounded-full bg-ag-hover" aria-hidden>
          {breakdown ? categories.map(({ key, color }) => (
            <span key={key} className={color} style={{ width: 100 * breakdown[key] / Math.max(tokens, limit) + '%' }} />
          )) : <span className="bg-ag-accent" style={{ width: Math.min(100, 100 * tokens / limit) + '%' }} />}
        </div>
        <div className="flex flex-wrap justify-between gap-1 text-xs text-ag-secondary">
          <span>{source}</span>
          <span className={tokens > limit ? 'text-ag-danger' : ''}>
            {tokens > limit ? zh ? '超出' : 'Over by' : zh ? '剩余' : 'Free'} {format(Math.abs(limit - tokens))}
          </span>
          {defaultLimit && <span>{zh ? '默认窗口' : 'Default window'}</span>}
          {reading.checkpointId && <span className="text-ag-accent">{zh ? '已压缩历史' : 'History compacted'}</span>}
        </div>
        {breakdown && (
          <table className="w-full border-t border-ag-border text-sm">
            <thead className="text-xs text-ag-secondary">
              <tr>
                <th className="pt-3 text-left font-normal">{zh ? '分类估算' : 'Estimated split'}</th>
                <th className="pt-3 text-right font-normal">Tokens</th>
                <th className="pt-3 text-right font-normal">{zh ? '占已用' : 'Of used'}</th>
              </tr>
            </thead>
            <tbody>
              {categories.map(({ key, zh: cn, en, color }) => (
                <tr key={key}>
                  <th scope="row" className="pt-2 text-left font-normal">
                    <span className={`mr-2 inline-block size-2.5 rounded-full ${color}`} aria-hidden />
                    {zh ? cn : en}
                  </th>
                  <td className="pt-2 text-right">{format(breakdown[key])}</td>
                  <td className="pt-2 text-right text-ag-secondary">{percent(breakdown[key], tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </>}
    </div>
  )
}

interface ContextMeterProps {
  workspace: Workspace
  session: Session
  subAgent: SubAgentSession | null
  activeItemId?: string
}

export function ContextMeter({ workspace, session, subAgent, activeItemId }: ContextMeterProps) {
  const { locale, modelProfiles, compactionThresholdPercent } = useAppStore(s => s.settings)!
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'conversation' | 'latest' | 'next'>('conversation')
  const { current, latest: measured, projected, running, spent } =
    useContextUsage(workspace, session, subAgent, activeItemId, open)
  const zh = locale === 'zh_CN'
  const limit = getModelContextLimit(current.model, modelProfiles)
  const occupancy = (current.tokens ?? 0) * 100 / limit
  const color = occupancy >= (compactionThresholdPercent || 90)
    ? 'text-ag-danger' : occupancy > 65 ? 'text-ag-warn' : 'text-ag-accent'
  const label = t(locale, 'contextOccupancyLabel')
  const value = contextLabel(current, limit)
  const next = zh ? '下次请求' : 'Next request'
  const latest = running ? zh ? '当前调用' : 'Current call' : zh ? '最近调用' : 'Last call'
  const reading = (tab === 'latest' ? measured : tab === 'next' ? projected : current) ?? current
  const conversation = zh ? '会话' : 'Session'
  const number = (n: number) => n.toLocaleString(zh ? 'zh-CN' : 'en-US')
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label} · ${conversation} ${value}`}
        title={`${label} · ${conversation} ${current.tokens == null ? value : '≈' + number(current.tokens)} / ${number(limit)}`}
        className="ag-toolbar-action tabular-nums"
        onClick={() => { setTab('conversation'); setOpen(!open) }}
      >
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden>
          <circle cx="10" cy="10" r="8" className="text-ag-muted opacity-30" />
          <circle cx="10" cy="10" r="8" className={color} pathLength="100"
            strokeDasharray={`${Math.min(100, occupancy)} 100`} transform="rotate(-90 10 10)" />
        </svg>
        <span className="hidden sm:inline">{label}</span>
        <span>{value}</span>
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} label={zh ? '上下文分析' : 'Context analysis'}
          align="end" width={356} maxHeight={440} onClose={() => setOpen(false)}
          className="space-y-3 overflow-y-auto p-4">
          <div className="md-segmented w-full" role="group" aria-label={label}>
            <button type="button" className="flex-1" aria-pressed={reading === current} onClick={() => setTab('conversation')}>
              {conversation}
            </button>
            {measured && <button type="button" className="flex-1" aria-pressed={reading === measured} onClick={() => setTab('latest')}>
              {latest}
            </button>}
            {projected && <button type="button" className="flex-1" aria-pressed={reading === projected} onClick={() => setTab('next')}>
              {next}
            </button>}
          </div>
          <ContextDetails
            locale={locale}
            reading={reading}
            limit={getModelContextLimit(reading.model, modelProfiles)}
            defaultLimit={!modelProfiles?.[reading.model]?.contextLength && !lookupKnownTextModelContextLength(reading.model)}
            projecting={reading === projected}
            conversation={reading === current}
          />
          {spent && <div className="space-y-1 border-t border-ag-border pt-3 text-sm tabular-nums">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span>{zh ? '会话累计消耗' : 'Total session usage'}</span>
              <span className="font-medium">{spent.estimated && '≈'}{number(spent.totalTokens)} tokens</span>
            </div>
            <div className="flex flex-wrap justify-between gap-1 text-xs text-ag-secondary">
              <span>{zh ? '输入' : 'Input'} {number(spent.inputTokens)}</span>
              <span>{zh ? '输出' : 'Output'} {number(spent.outputTokens)}</span>
            </div>
          </div>}
        </AnchoredPopover>
      )}
    </>
  )
}
