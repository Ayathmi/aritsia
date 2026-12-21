import React, { useEffect, useState } from 'react'
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid
} from 'recharts'
import { Download, RefreshCw } from 'lucide-react'
import type { StatsOverview, StatsRange } from '@shared/types'
import { estimateModelCost } from '@shared/model-capabilities'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

export const StatsView: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const locale = settings?.locale ?? 'zh_CN'
  const showToast = useAppStore((s) => s.showToast)
  const [range, setRange] = useState<StatsRange>('1h')
  const [data, setData] = useState<StatsOverview | null>(null)
  const [loading, setLoading] = useState(false)

  const defaultTextPricing = settings?.modelProfiles?.[settings.defaultTextModel || '']?.pricing
  const defaultImgPricing = settings?.modelProfiles?.[settings.defaultImageModel || '']?.pricing
  const estTextCost = estimateModelCost({
    inputTokens: data?.totals.cumulativeInputTokens || 0,
    outputTokens: data?.totals.cumulativeOutputTokens || 0,
    pricing: defaultTextPricing
  })
  const estImgCost = estimateModelCost({
    imageCount: data?.totals.totalImagesObtained || 0,
    pricing: defaultImgPricing
  })
  const totalEstCost = Number((estTextCost.amount + estImgCost.amount).toFixed(4))

  const handleExportCsv = () => {
    if (!data) return
    const rows = [
      ['Timestamp', 'Label', 'TextTokens', 'OutputSpeed_tok_s', 'ImageRequests', 'ImagesObtained', 'ImageSuccessRate_%'].join(','),
      ...data.series.map((p) =>
        [
          new Date(p.timestamp).toISOString(),
          `"${p.label}"`,
          p.textTokens,
          p.textOutputSpeed,
          p.imageRequests,
          p.imagesObtained,
          p.imageSuccessRate
        ].join(',')
      )
    ]
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `aritsia_stats_${range}_${Date.now()}.csv`
    a.click()
    URL.revokeObjectURL(url)
    showToast(locale === 'zh_CN' ? '已导出统计报表 CSV' : 'Exported statistics CSV')
  }

  const load = async (r: StatsRange) => {
    setLoading(true)
    try {
      const res = await window.aritsia.stats.getOverview(r)
      setData(res)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(range)
    const interval = setInterval(() => void load(range), 15_000)
    return () => clearInterval(interval)
  }, [range])

  const charts: Array<{
    key: keyof StatsOverview['series'][number]
    title: string
    color: string
    unit?: string
    domain?: [number, number]
  }> = [
    {
      key: 'textTokens',
      title: t(locale, 'chartTextTokens'),
      color: 'var(--ag-plot-blue)'
    },
    {
      key: 'textOutputSpeed',
      title: t(locale, 'chartTextSpeed'),
      color: 'var(--ag-plot-teal)',
      unit: ' tok/s'
    },
    {
      key: 'imageRequests',
      title: t(locale, 'chartImageReqs'),
      color: 'var(--ag-plot-purple)'
    },
    {
      key: 'imagesObtained',
      title: t(locale, 'chartImagesObtained'),
      color: 'var(--ag-plot-amber)'
    },
    {
      key: 'imageSuccessRate',
      title: t(locale, 'chartImageSuccess'),
      color: 'var(--ag-plot-green)',
      unit: '%',
      domain: [0, 100]
    }
  ]

  const isZh = locale === 'zh_CN'
  const ranges = [
    { id: '1h', label: t(locale, 'range1h') },
    { id: '1d', label: t(locale, 'range1d') },
    { id: '30d', label: t(locale, 'range30d') }
  ] as const
  const totals = data?.totals
  const metrics = totals && [
    {
      label: t(locale, 'kpiTotalTokens'),
      value: totals.cumulativeTokens.toLocaleString(),
      detail: `${isZh ? '输入' : 'In'} ${totals.cumulativeInputTokens.toLocaleString()} · ${isZh ? '输出' : 'Out'} ${totals.cumulativeOutputTokens.toLocaleString()}`
    },
    {
      label: t(locale, 'kpiOutputSpeed'),
      value: totals.avgOutputSpeed,
      unit: 'tok/s',
      detail: `${isZh ? '最近一次' : 'Latest'} ${totals.latestOutputSpeed} tok/s`
    },
    { label: t(locale, 'kpiImageRequests'), value: totals.imageRequests.toLocaleString() },
    { label: t(locale, 'kpiImagesObtained'), value: totals.totalImagesObtained.toLocaleString() },
    { label: t(locale, 'kpiSuccessRate'), value: `${totals.imageSuccessRate}%` },
    {
      label: isZh ? '估算费用' : 'Est. Cost',
      value: `${estTextCost.currency === 'CNY' ? '¥' : '$'}${totalEstCost.toFixed(3)}`,
      detail: defaultTextPricing || defaultImgPricing
        ? isZh ? '基于模型单价配置' : 'From model pricing'
        : isZh ? '可在模型设置中配置单价' : 'Set prices in Model Profile'
    }
  ]

  return (
    <div className="min-w-0 flex-1 overflow-y-auto bg-ag-bg px-4 py-4 text-ag-text sm:px-7 sm:py-6">
      <div className="mx-auto max-w-[1160px]">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-3">
          <h1 className="min-w-0 flex-1 text-lg font-semibold tracking-tight sm:text-[22px]">
            {t(locale, 'statsTitle')}
          </h1>
          <div
            className="md-segmented md-compact order-last w-full sm:order-none sm:w-auto"
            role="group"
            aria-label={isZh ? '统计时段' : 'Time range'}
          >
            {ranges.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={range === id}
                onClick={() => setRange(id)}
                className="flex-1 whitespace-nowrap sm:flex-none"
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!data}
              className="md-button md-tonal md-compact"
              aria-label={isZh ? '导出 CSV' : 'Export CSV'}
            >
              <Download className="h-4 w-4" />
              CSV
            </button>
            <button
              type="button"
              onClick={() => void load(range)}
              className="md-icon-button"
              title={isZh ? '刷新' : 'Refresh'}
              disabled={loading}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>
        <dl
          className="grid grid-cols-2 gap-x-5 gap-y-6 border-y border-ag-border py-5 sm:grid-cols-3 lg:grid-cols-6"
          aria-busy={loading}
        >
          {metrics?.map(({ label, value, unit, detail }) => (
            <div key={label} className="min-w-0 [overflow-wrap:anywhere]">
              <dt className="text-[13px] text-ag-secondary">{label}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums sm:text-[22px]">
                {value}
                {unit && <span className="ml-1 text-xs font-normal text-ag-secondary">{unit}</span>}
              </dd>
              {detail && <dd className="mt-1 text-xs text-ag-secondary">{detail}</dd>}
            </div>
          ))}
        </dl>
        <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
          {charts.map((chart, idx) => (
            <section
              key={chart.key}
              className={`min-w-0 border-b border-ag-border py-5 last:border-b-0 ${idx === charts.length - 1 ? 'lg:col-span-2' : ''}`}
            >
              <h2 className="mb-3 text-sm font-medium">{chart.title}</h2>
              <div className="h-[210px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={data?.series || []}
                    margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid
                      stroke="var(--ag-grid)"
                      strokeDasharray="3 3"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="label"
                      stroke="var(--ag-plot-axis)"
                      tick={{ fill: 'var(--ag-plot-axis)', fontSize: 11 }}
                      tickLine={false}
                      axisLine={{ stroke: 'var(--ag-border)' }}
                      minTickGap={22}
                    />
                    <YAxis
                      stroke="var(--ag-plot-axis)"
                      tick={{ fill: 'var(--ag-plot-axis)', fontSize: 11 }}
                      tickLine={false}
                      axisLine={false}
                      domain={chart.domain}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'rgb(var(--ag-elevated-rgb))',
                        border: 'none',
                        borderRadius: '12px',
                        boxShadow: 'var(--ag-shadow-panel)',
                        fontSize: '12px',
                        color: 'rgb(var(--ag-text-rgb))'
                      }}
                      formatter={(val: number) => [`${val}${chart.unit || ''}`, chart.title]}
                    />
                    <Line
                      type="monotone"
                      dataKey={chart.key}
                      stroke={chart.color}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4, fill: chart.color, stroke: 'var(--ag-plot-dot)', strokeWidth: 2 }}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
