import { useMemo, useState } from 'react'
import { Bot, ChevronRight, FileSearch, Globe, KeyRound, ListFilter, ShieldCheck, Wrench } from 'lucide-react'
import type { AuditLogEntry, Locale, NetworkAuditEntry } from '@shared/types'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { ChatDialog } from '../Chat/ChatDialog'
import { MenuSelect } from '../ui/MenuSelect'

type RecordEntry = AuditLogEntry | NetworkAuditEntry

const categories = {
  model: { zh_CN: '模型通信', en_US: 'Model', icon: Bot },
  network: { zh_CN: '网络请求', en_US: 'Network', icon: Globe },
  tool: { zh_CN: '工具调用', en_US: 'Tool call', icon: Wrench },
  approval: { zh_CN: '提权请求', en_US: 'Approval', icon: KeyRound },
  security: { zh_CN: '安全事件', en_US: 'Security', icon: ShieldCheck }
}

const statuses = {
  ok: { zh_CN: '成功', en_US: 'OK' },
  error: { zh_CN: '失败', en_US: 'Failed' },
  blocked: { zh_CN: '已阻止', en_US: 'Blocked' },
  allowed: { zh_CN: '已允许', en_US: 'Allowed' },
  referred: { zh_CN: '转交用户', en_US: 'Referred to user' },
  confirmed: { zh_CN: '已确认', en_US: 'Confirmed' }
}

function categoryOf(entry: RecordEntry): keyof typeof categories {
  if ('kind' in entry) return entry.kind === 'text' || entry.kind === 'image' ? 'model' : 'network'
  switch (entry.category) {
    case 'approval_request': return 'approval'
    case 'tool_call':
    case 'jsx_exec':
    case 'unrestricted_access':
    case 'out_of_workspace_blocked':
    case 'mcp_event': return 'tool'
    default: return 'security'
  }
}

function describe(entry: RecordEntry, locale: Locale) {
  const category = categoryOf(entry)
  const status = 'kind' in entry ? entry.status : entry.outcome
  const failed = status === 'error' || status === 'blocked'
  const target = 'kind' in entry
    ? entry.model || entry.endpointHost || entry.providerName
    : entry.action
  const summary = 'kind' in entry
    ? [entry.providerName, entry.model && entry.endpointHost].filter(Boolean).join(' · ')
    : entry.summary
  const result = [entry.statusCode, statuses[status][locale]].filter(Boolean).join(' ')
  return { category, target, summary, failed, result }
}

export function filterAuditRows(entries: RecordEntry[], locale: Locale, category: string, failedOnly: boolean, query: string) {
  const term = query.toLowerCase().trim()
  return entries.map((entry) => ({ ...describe(entry, locale), entry }))
    .filter((row) => {
      if (category !== 'all' && row.category !== category) return false
      if (failedOnly && !row.failed) return false
      const { entry } = row
      return !term || [row.target, row.summary, row.result, entry.requestId, entry.error, entry.method, entry.url,
        'kind' in entry ? entry.kind : entry.target].some((value) => value?.toLowerCase().includes(term))
    })
    .sort((a, b) => b.entry.timestamp - a.entry.timestamp)
}

export function AuditDetails({ entry, locale }: { entry: RecordEntry; locale: Locale }) {
  const zh = locale === 'zh_CN'
  const { category, target, summary, failed, result } = describe(entry, locale)
  const reason = entry.error || (failed && !('kind' in entry) && (entry.summary || entry.detail))
  const facts: [string, string | number | undefined][] = [
    [zh ? '时间' : 'Time', new Date(entry.timestamp).toLocaleString(zh ? 'zh-CN' : 'en-US')],
    [zh ? '类型' : 'Type', categories[category][locale] + ' · ' + ('kind' in entry ? entry.kind : entry.category)],
    [zh ? '请求 ID' : 'Request ID', entry.requestId],
    [zh ? '尝试次数' : 'Attempt', entry.attempt],
    [zh ? '耗时' : 'Duration', entry.durationMs === undefined ? undefined : entry.durationMs + ' ms'],
    [zh ? '请求地址' : 'Endpoint', [entry.method, entry.url || ('kind' in entry && entry.endpointHost)].filter(Boolean).join(' ')]
  ]
  if ('kind' in entry) {
    facts.push(
      [zh ? '供应商' : 'Provider', entry.providerName],
      [zh ? '模型' : 'Model', entry.model],
      [zh ? '附件类型' : 'Attachments', entry.attachmentKinds.join(', ')],
      [zh ? '上传原始 PSD' : 'Original PSD uploaded', entry.originalPsdUploaded === false ? (zh ? '否' : 'No') : undefined],
      [zh ? '预计大小' : 'Estimated size', (entry.estimatedBytes / 1024).toFixed(1) + ' KiB']
    )
  } else {
    facts.push(
      [zh ? '目标' : 'Target', entry.target],
      [zh ? '摘要' : 'Summary', summary !== reason ? summary : undefined],
      [zh ? '审计哈希' : 'Audit hash', entry.hash]
    )
  }
  const sections = [
    [zh ? '请求体' : 'Request body', entry.requestBody],
    [zh ? '响应摘要' : 'Response summary', entry.responseBody],
    [zh ? '详细信息' : 'Details', !('kind' in entry) && entry.detail !== reason ? entry.detail : undefined]
  ]
  return (
    <div className="min-h-0 space-y-4 overflow-y-auto px-4 pb-5 text-sm text-ag-text select-text [overflow-wrap:anywhere] sm:px-6" tabIndex={0}>
      <div className="flex flex-wrap items-start justify-between gap-2 font-medium">
        <span>{target}</span>
        <span className={failed ? 'text-ag-danger' : 'text-ag-success'}>{result}</span>
      </div>
      {reason && (
        <div className="border-l-2 border-ag-danger pl-3 text-ag-danger">
          <h4 className="font-medium">{zh ? '失败原因' : 'Failure reason'}</h4>
          <p className="whitespace-pre-wrap">{reason}</p>
        </div>
      )}
      <dl className="grid grid-cols-[minmax(0,32%)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        {facts.flatMap(([label, value]) => value !== undefined && value !== '' ? [
          <dt key={label} className="text-ag-secondary">{label}</dt>,
          <dd key={label + '-value'}>{value}</dd>
        ] : [])}
      </dl>
      {sections.map(([title, body], index) => (body || index === 0) && (
        <section key={title} className="space-y-2 border-t border-ag-border pt-3">
          <h4 className="font-medium">{title}</h4>
          {body ? (
            <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{body}</pre>
          ) : (
            <p className="text-xs text-ag-secondary">{zh ? '此记录不含请求体。' : 'No request body was recorded.'}</p>
          )}
        </section>
      ))}
    </div>
  )
}

export function AuditRequests({ entries, locale }: { entries: RecordEntry[]; locale: Locale }) {
  const zh = locale === 'zh_CN'
  const [filter, setFilter] = useState('all')
  const [failedOnly, setFailedOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string>()
  const entry = entries.find((item) => item.id === selected)
  const close = () => setSelected(undefined)
  useAndroidBackHandler(!!entry, close)
  const rows = useMemo(() => filterAuditRows(entries, locale, filter, failedOnly, query), [entries, locale, filter, failedOnly, query])
  const search = zh ? '搜索模型、工具、请求 ID 或错误' : 'Search model, tool, request ID or error'
  const title = zh ? '请求详情' : 'Request details'
  const language = zh ? 'zh-CN' : 'en-US'
  const date = useMemo(() => new Intl.DateTimeFormat(language, { month: '2-digit', day: '2-digit' }), [language])
  const time = useMemo(() => new Intl.DateTimeFormat(language, { timeStyle: 'medium', hour12: false }), [language])
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="md-field md-compact min-w-0 flex-[1_1_15rem]" type="search" aria-label={search}
          placeholder={search} value={query} onChange={(event) => setQuery(event.target.value)}
        />
        <MenuSelect
          compact label={zh ? '请求类型' : 'Request type'} triggerIcon={<ListFilter className="size-4" />}
          value={filter} onChange={setFilter} options={[
            { value: 'all', label: zh ? '全部类型' : 'All types' },
            ...Object.entries(categories).map(([value, { icon: Icon, ...label }]) => ({
              value, label: label[locale], icon: <Icon className="size-4" />
            }))
          ]}
        />
        <button className="md-chip md-compact" type="button" aria-pressed={failedOnly} onClick={() => setFailedOnly(!failedOnly)}>
          {zh ? '仅看失败' : 'Failed only'}
        </button>
        <span role="status" className="ml-auto text-xs tabular-nums text-ag-secondary">{rows.length} / {entries.length}</span>
      </div>
      <div className="ag-audit-list max-h-[min(56dvh,35rem)] overflow-auto border-y border-ag-border">
        <table className="w-full table-fixed text-left text-xs text-ag-text" aria-label={zh ? '请求记录' : 'Requests'}>
          <thead className="sticky top-0 z-10 bg-ag-bg text-ag-secondary">
            <tr>
              <th scope="col" className="w-20">{zh ? '时间' : 'Time'}</th>
              <th scope="col" className="w-28">{zh ? '类型' : 'Type'}</th>
              <th scope="col">{zh ? '请求' : 'Request'}</th>
              <th scope="col" className="w-28 text-right">{zh ? '状态' : 'Status'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ag-border">
            {rows.map(({ entry: item, target, summary, category, failed, result }) => {
              const Icon = categories[category].icon
              return (
                <tr key={item.id} className="cursor-pointer hover:bg-ag-hover focus-within:bg-ag-hover" onClick={() => setSelected(item.id)}>
                  <td className="text-ag-secondary tabular-nums">
                    <time dateTime={new Date(item.timestamp).toISOString()}>{date.format(item.timestamp)}{' '}{time.format(item.timestamp)}</time>
                  </td>
                  <td>
                    <span className="flex items-center gap-1.5 text-ag-secondary">
                      <Icon className="size-4 text-ag-accent" aria-hidden />
                      {categories[category][locale]}
                    </span>
                  </td>
                  <td>
                    <button type="button" aria-haspopup="dialog" className="block w-full text-left" aria-label={[title, target, result].join(' · ')}>
                      <span className="block truncate text-[13px] font-medium">{target}</span>
                      <span className={'block truncate ' + (failed ? 'text-ag-danger' : 'text-ag-secondary')}>{item.error || summary}</span>
                    </button>
                  </td>
                  <td>
                    <span className={'flex items-center justify-end gap-1 ' + (failed ? 'text-ag-danger' : 'text-ag-success')}>
                      {result}<ChevronRight className="size-4 text-ag-muted" aria-hidden />
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!rows.length && (
          <p className="p-5 text-center text-sm text-ag-secondary">
            {entries.length ? (zh ? '没有符合条件的记录' : 'No matching records') : (zh ? '暂无请求记录' : 'No requests recorded yet')}
          </p>
        )}
      </div>
      {entry && (
        <ChatDialog icon={FileSearch} title={title} className="max-w-[760px]" onClose={close}>
          <AuditDetails entry={entry} locale={locale} />
        </ChatDialog>
      )}
    </>
  )
}
