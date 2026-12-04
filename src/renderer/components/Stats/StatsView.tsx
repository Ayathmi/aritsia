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
  RefreshCw
} from 'lucide-react'
import type { StatsOverview, StatsRange } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

export const StatsView: React.FC = () => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const [range, setRange] = useState<StatsRange>('1h')
  const [data, setData] = useState<StatsOverview | null>(null)
  const [loading, setLoading] = useState(false)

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
      color: '#a8c7fa'
    },
    {
      key: 'textOutputSpeed',
      title: t(locale, 'chartTextSpeed'),
      color: '#60e8c8',
      unit: ' tok/s'
    },
    {
      key: 'imageRequests',
      title: t(locale, 'chartImageReqs'),
      color: '#c084fc'
    },
    {
      key: 'imagesObtained',
      title: t(locale, 'chartImagesObtained'),
      color: '#fbbf24'
    },
    {
      key: 'imageSuccessRate',
      title: t(locale, 'chartImageSuccess'),
      color: '#4ade80',
      unit: '%',
      domain: [0, 100]
    }
  ]

  return (
    <div className="flex-1 overflow-y-auto bg-ag-bg px-7 py-6">
      <div className="max-w-[1160px] mx-auto space-y-6 animate-ag-fade-up">
        {/* Header + Range Switcher (Item #12: no subtitle) */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2.5">
            <BarChart3 className="w-5 h-5 text-ag-secondary" />
            <h1 className="text-[22px] font-medium text-white tracking-tight">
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
              onClick={() => load(range)}
              className="p-2 rounded-full bg-ag-surface border border-ag-border text-ag-secondary hover:text-white hover:bg-white/[0.06] transition"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Concentric KPI Cards: outer rounded-[20px] p-1.5 -> inner rounded-[14px] */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
          <div className="p-1.5 rounded-[20px] bg-[#141418] border border-white/[0.08]">
            <div className="h-full p-3.5 rounded-[14px] bg-[#0e0e12] border border-white/[0.05]">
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
          </div>

          <div className="p-1.5 rounded-[20px] bg-[#141418] border border-white/[0.08]">
            <div className="h-full p-3.5 rounded-[14px] bg-[#0e0e12] border border-white/[0.05]">
              <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
                <span>{t(locale, 'kpiOutputSpeed')}</span>
                <Gauge className="w-4 h-4 text-[#60e8c8]" />
              </div>
              <div className="text-[22px] font-medium text-white tabular-nums">
                {data?.totals.avgOutputSpeed || 0}
                <span className="text-[12px] text-ag-muted ml-1">tok/s</span>
              </div>
              <div className="text-[11px] text-ag-muted mt-1">
                Latest: {data?.totals.latestOutputSpeed || 0} tok/s
              </div>
            </div>
          </div>

          <div className="p-1.5 rounded-[20px] bg-[#141418] border border-white/[0.08]">
            <div className="h-full p-3.5 rounded-[14px] bg-[#0e0e12] border border-white/[0.05]">
              <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
                <span>{t(locale, 'kpiImageRequests')}</span>
                <Layers className="w-4 h-4 text-purple-400" />
              </div>
              <div className="text-[22px] font-medium text-white tabular-nums">
                {data?.totals.imageRequests || 0}
              </div>
            </div>
          </div>

          <div className="p-1.5 rounded-[20px] bg-[#141418] border border-white/[0.08]">
            <div className="h-full p-3.5 rounded-[14px] bg-[#0e0e12] border border-white/[0.05]">
              <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
                <span>{t(locale, 'kpiImagesObtained')}</span>
                <ImageIcon className="w-4 h-4 text-amber-400" />
              </div>
              <div className="text-[22px] font-medium text-white tabular-nums">
                {data?.totals.totalImagesObtained || 0}
              </div>
            </div>
          </div>

          <div className="p-1.5 rounded-[20px] bg-[#141418] border border-white/[0.08]">
            <div className="h-full p-3.5 rounded-[14px] bg-[#0e0e12] border border-white/[0.05]">
              <div className="flex items-center justify-between text-ag-muted text-[12px] mb-2">
                <span>{t(locale, 'kpiSuccessRate')}</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="text-[22px] font-medium text-white tabular-nums">
                {data?.totals.imageSuccessRate || 0}%
              </div>
            </div>
          </div>
        </div>

        {/* 5 Line Charts — Concentric outer rounded-[22px] p-2 -> inner rounded-[14px] */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {charts.map((chart, idx) => (
            <div
              key={chart.key}
              className={`p-2 rounded-[22px] bg-[#141418] border border-white/[0.08] ${
                idx === charts.length - 1 ? 'lg:col-span-2' : ''
              }`}
            >
              <div className="p-4 rounded-[14px] bg-[#0d0d10] border border-white/[0.05]">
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
                        stroke="rgba(255,255,255,0.06)"
                        strokeDasharray="3 3"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="label"
                        stroke="#63636c"
                        tick={{ fill: '#63636c', fontSize: 11 }}
                        tickLine={false}
                        axisLine={{ stroke: 'rgba(255,255,255,0.08)' }}
                        minTickGap={22}
                      />
                      <YAxis
                        stroke="#63636c"
                        tick={{ fill: '#63636c', fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                        domain={chart.domain}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#1d1d21',
                          border: '1px solid rgba(255,255,255,0.13)',
                          borderRadius: '12px',
                          fontSize: '12px',
                          color: '#ededf0'
                        }}
                        formatter={(val: number) => [`${val}${chart.unit || ''}`, chart.title]}
                      />
                      <Line
                        type="monotone"
                        dataKey={chart.key}
                        stroke={chart.color}
                        strokeWidth={2}
                        dot={false}
                        activeDot={{ r: 4, fill: chart.color, stroke: '#09090b', strokeWidth: 2 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
