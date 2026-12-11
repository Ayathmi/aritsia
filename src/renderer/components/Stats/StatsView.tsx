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
import {
  BarChart3,
  Coins,
  Gauge,
  Image as ImageIcon,
  Layers,
  CheckCircle2,
  RefreshCw,
  Download,
  DollarSign
} from 'lucide-react'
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

  // F10: Estimate cumulative cost across configured default model pricing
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

  return (
    <div className="flex-1 overflow-y-auto bg-ag-bg px-3.5 sm:px-7 py-4 sm:py-6">
      <div className="max-w-[1160px] mx-auto space-y-5 sm:space-y-6 animate-ag-fade-up">
        {/* Header + Range Switcher (Item #12: no subtitle) */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 flex-wrap">
          <div className="flex items-center gap-2.5">
            <BarChart3 className="w-5 h-5 text-ag-secondary" />
            <h1 className="text-[19px] sm:text-[22px] font-medium text-white tracking-tight">
              {t(locale, 'statsTitle')}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center p-1 rounded-full bg-ag-surface border border-ag-border">
              {(
                [
                  { id: '1h' as const, label: t(locale, 'range1h') },
                  { id: '1d' as const, label: t(locale, 'range1d') },
                  { id: '30d' as const, label: t(locale, 'range30d') }
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => setRange(opt.id)}
                  className={`px-3.5 py-1.5 rounded-full text-[12.5px] transition ${
                    range === opt.id
                      ? 'bg-white text-[#09090b] font-medium'
                      : 'text-ag-secondary hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              onClick={handleExportCsv}
              disabled={!data}
              className="px-3 py-1.5 rounded-full bg-ag-surface border border-ag-border text-[12px] text-ag-secondary hover:text-white hover:bg-white/[0.06] flex items-center gap-1.5 transition disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>

            <button
              onClick={() => load(range)}
              className="p-2 rounded-full bg-ag-surface border border-ag-border text-ag-secondary hover:text-white hover:bg-white/[0.06] transition"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Clean single-layer KPI Cards (Item #2 + F10 Cost Estimation) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3.5">
          <div className="p-4 rounded-xl bg-[#111216] border border-white/[0.08]">
            <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
              <span>{t(locale, 'kpiTotalTokens')}</span>
              <Coins className="w-4 h-4 text-ag-accent" />
            </div>
            <div className="text-[22px] font-medium text-white tabular-nums">
              {(data?.totals.cumulativeTokens || 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-ag-muted mt-1">
              In {(data?.totals.cumulativeInputTokens || 0).toLocaleString()} · Out{' '}
              {(data?.totals.cumulativeOutputTokens || 0).toLocaleString()}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#111216] border border-white/[0.08]">
            <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
              <span>{t(locale, 'kpiOutputSpeed')}</span>
              <Gauge className="w-4 h-4 text-ag-success" />
            </div>
            <div className="text-[22px] font-medium text-white tabular-nums">
              {data?.totals.avgOutputSpeed || 0}
              <span className="text-[12px] text-ag-muted ml-1">tok/s</span>
            </div>
            <div className="text-[11px] text-ag-muted mt-1">
              Latest: {data?.totals.latestOutputSpeed || 0} tok/s
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#111216] border border-white/[0.08]">
            <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
              <span>{t(locale, 'kpiImageRequests')}</span>
              <Layers className="w-4 h-4 text-purple-400" />
            </div>
            <div className="text-[22px] font-medium text-white tabular-nums">
              {data?.totals.imageRequests || 0}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#111216] border border-white/[0.08]">
            <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
              <span>{t(locale, 'kpiImagesObtained')}</span>
              <ImageIcon className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-[22px] font-medium text-white tabular-nums">
              {data?.totals.totalImagesObtained || 0}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#111216] border border-white/[0.08]">
            <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
              <span>{t(locale, 'kpiSuccessRate')}</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-[22px] font-medium text-white tabular-nums">
              {data?.totals.imageSuccessRate || 0}%
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#111216] border border-white/[0.08]">
            <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
              <span>{locale === 'zh_CN' ? '估算费用' : 'Est. Cost'}</span>
              <DollarSign className="w-4 h-4 text-sky-400" />
            </div>
            <div className="text-[22px] font-medium text-white tabular-nums">
              {estTextCost.currency === 'CNY' ? '¥' : '$'}
              {totalEstCost.toFixed(3)}
            </div>
            <div className="text-[11px] text-ag-muted mt-1">
              {defaultTextPricing || defaultImgPricing
                ? locale === 'zh_CN'
                  ? '基于模型单价配置'
                  : 'From model pricing'
                : locale === 'zh_CN'
                  ? '可在模型设置配单价'
                  : 'Set price in Model Profile'}
            </div>
          </div>
        </div>

        {/* 5 Line Charts — Clean single-layer cards */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {charts.map((chart, idx) => (
            <div
              key={chart.key}
              className={`p-4 rounded-xl bg-[#111216] border border-white/[0.08] ${
                idx === charts.length - 1 ? 'lg:col-span-2' : ''
              }`}
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-[14px] font-medium text-white flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: chart.color }}
                  />
                  <span>{chart.title}</span>
                </h3>
              </div>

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
                        border: '1px solid var(--ag-border-strong)',
                        borderRadius: '10px',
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
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
