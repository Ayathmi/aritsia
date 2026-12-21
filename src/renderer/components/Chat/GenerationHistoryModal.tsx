import React, { useEffect, useState } from 'react'
import {
  History,
  Search,
  Tag,
  Columns2,
  RotateCcw,
  Trash2,
  X,
  Plus,
  Bookmark,
  Sparkles
} from 'lucide-react'
import type { GenerationRecord, PromptTemplateItem } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'

interface GenerationHistoryModalProps {
  open: boolean
  workspaceId: string
  onClose: () => void
  onReuseParams: (params: {
    prompt: string
    negativePrompt?: string
    size?: string
    quality?: 'auto' | 'low' | 'medium' | 'high'
    background?: 'auto' | 'transparent' | 'opaque'
    seed?: number
  }) => void
}

/**
 * F05: Searchable/taggable Generation History, A/B side-by-side & split-slider comparison,
 * one-click parameter reproducibility, and reusable Prompt Template library.
 */
export const GenerationHistoryModal: React.FC<GenerationHistoryModalProps> = ({
  open,
  workspaceId,
  onClose,
  onReuseParams
}) => {
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const locale = settings?.locale ?? 'zh_CN'

  const [tab, setTab] = useState<'history' | 'templates'>('history')
  const [records, setRecords] = useState<GenerationRecord[]>([])
  const [query, setQuery] = useState('')
  const [compareIds, setCompareIds] = useState<[string | null, string | null]>([null, null])
  const [sliderPos, setSliderPos] = useState(50)
  const [editingTagId, setEditingTagId] = useState<string | null>(null)
  const [tagDraft, setTagDraft] = useState('')

  // Prompt template form
  const [tplName, setTplName] = useState('')
  const [tplCategory, setTplCategory] = useState('Character')
  const [tplPrompt, setTplPrompt] = useState('')
  const [tplNegative, setTplNegative] = useState('')

  const loadRecords = async (q = query) => {
    if (!window.aritsia.history) return
    const list = await window.aritsia.history.list({
      workspaceId,
      query: q.trim() || undefined,
      limit: 120
    })
    setRecords(list || [])
  }

  useEffect(() => {
    if (!open) return
    void loadRecords(query)
  }, [open, workspaceId])

  if (!open) return null

  const templates: PromptTemplateItem[] = settings?.promptTemplates || []
  const recA = records.find((r) => r.id === compareIds[0]) || null
  const recB = records.find((r) => r.id === compareIds[1]) || null

  const toggleCompare = (id: string) => {
    setCompareIds(([a, b]) => {
      if (a === id) return [b, null]
      if (b === id) return [a, null]
      if (!a) return [id, b]
      if (!b) return [a, id]
      return [b, id]
    })
  }

  const handleSaveTags = async (id: string) => {
    const tags = tagDraft
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    await window.aritsia.history?.updateTags(id, tags)
    setEditingTagId(null)
    await loadRecords()
  }

  const handleDeleteRecord = async (id: string) => {
    await window.aritsia.history?.delete(id)
    setCompareIds(([a, b]) => [a === id ? null : a, b === id ? null : b])
    await loadRecords()
  }

  const handleAddTemplate = async () => {
    if (!tplName.trim() || !tplPrompt.trim()) return
    const next: PromptTemplateItem[] = [
      {
        id: `tpl_${Date.now()}`,
        name: tplName.trim(),
        category: tplCategory.trim() || 'General',
        prompt: tplPrompt.trim(),
        negativePrompt: tplNegative.trim() || undefined
      },
      ...templates
    ]
    await updateSettings({ promptTemplates: next })
    setTplName('')
    setTplPrompt('')
    setTplNegative('')
    showToast(locale === 'zh_CN' ? '已保存提示词模板' : 'Prompt template saved')
  }

  const handleDeleteTemplate = async (id: string) => {
    await updateSettings({ promptTemplates: templates.filter((t) => t.id !== id) })
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[1040px] max-h-[88vh] rounded-2xl ag-dialog-surface border border-white/[0.11] shadow-panel flex flex-col overflow-hidden animate-ag-fade-up">
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-ag-accent" />
            <h3 className="text-[15px] font-medium text-white">
              {locale === 'zh_CN' ? '生图历史 · A/B 对比 · 提示词模板库' : 'Generation History & Templates'}
            </h3>
            <div className="ml-3 flex items-center gap-1 p-0.5 rounded-lg bg-ag-bg border border-ag-border">
              <button
                type="button"
                onClick={() => setTab('history')}
                className={`px-2.5 py-1 rounded text-[12px] transition ${
                  tab === 'history' ? 'bg-white/[0.12] text-white' : 'text-ag-muted hover:text-white'
                }`}
              >
                {locale === 'zh_CN' ? `历史记录 (${records.length})` : `History (${records.length})`}
              </button>
              <button
                type="button"
                onClick={() => setTab('templates')}
                className={`px-2.5 py-1 rounded text-[12px] transition ${
                  tab === 'templates' ? 'bg-white/[0.12] text-white' : 'text-ag-muted hover:text-white'
                }`}
              >
                {locale === 'zh_CN' ? `模板库 (${templates.length})` : `Templates (${templates.length})`}
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {tab === 'history' ? (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Search bar */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-ag-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    void loadRecords(e.target.value)
                  }}
                  placeholder={
                    locale === 'zh_CN'
                      ? '按提示词、模型、标签搜索历史生成记录...'
                      : 'Search by prompt, model, or tag...'
                  }
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-ag-bg border border-ag-border text-[12.5px] text-white placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/60"
                />
              </div>
              {(compareIds[0] || compareIds[1]) && (
                <button
                  type="button"
                  onClick={() => setCompareIds([null, null])}
                  className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-[12px] text-ag-secondary"
                >
                  {locale === 'zh_CN' ? '退出对比' : 'Clear Compare'}
                </button>
              )}
            </div>

            {/* A/B Split-Slider Comparison View */}
            {recA && recB && recA.outputPaths[0] && recB.outputPaths[0] && (
              <div className="p-3.5 rounded-xl bg-ag-bg border border-ag-accent/35 space-y-3">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-ag-accent font-medium flex items-center gap-1.5">
                    <Columns2 className="w-3.5 h-3.5" />
                    {locale === 'zh_CN' ? 'A / B 滑块视觉与参数对比' : 'A / B Visual & Parameter Diff'}
                  </span>
                  <span className="text-ag-muted">
                    A: {recA.model} ({recA.size}) vs B: {recB.model} ({recB.size})
                  </span>
                </div>
                <div className="relative rounded-xl overflow-hidden bg-checkerboard max-h-[340px] flex items-center justify-center select-none">
                  <img
                    src={window.aritsia.toFileUrl(recB.outputPaths[0])}
                    alt="B"
                    className="max-h-[340px] w-auto object-contain"
                  />
                  <div
                    className="absolute inset-0 overflow-hidden flex items-center justify-center pointer-events-none"
                    style={{ clipPath: `inset(0 ${100 - sliderPos}% 0 0)` }}
                  >
                    <img
                      src={window.aritsia.toFileUrl(recA.outputPaths[0])}
                      alt="A"
                      className="max-h-[340px] w-auto object-contain"
                    />
                  </div>
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-white/90 pointer-events-none"
                    style={{ left: `${sliderPos}%` }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={sliderPos}
                    onChange={(e) => setSliderPos(Number(e.target.value))}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
                  />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11.5px]">
                  <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                    <div className="text-ag-accent font-medium mb-1">A · {recA.model} {recA.seed !== undefined ? `· Seed ${recA.seed}` : ''}</div>
                    <div className="text-ag-secondary whitespace-pre-wrap break-words">{recA.prompt}</div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                    <div className="text-emerald-300 font-medium mb-1">B · {recB.model} {recB.seed !== undefined ? `· Seed ${recB.seed}` : ''}</div>
                    <div className="text-ag-secondary whitespace-pre-wrap break-words">{recB.prompt}</div>
                  </div>
                </div>
              </div>
            )}

            {/* History Grid */}
            {records.length === 0 ? (
              <div className="py-16 text-center text-[13px] text-ag-muted">
                {locale === 'zh_CN'
                  ? '暂无生图记录。生成图像后将自动归档提示词、参数、Seed 与参考图指纹。'
                  : 'No generation records yet. Generated images are logged automatically.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {records.map((rec) => {
                  const thumb = rec.outputPaths[0]
                  const inCompare = compareIds[0] === rec.id || compareIds[1] === rec.id
                  return (
                    <div
                      key={rec.id}
                      className={`p-3 rounded-xl border transition flex gap-3 ${
                        inCompare
                          ? 'bg-ag-accent/10 dark:bg-ag-active border-ag-accent/50'
                          : 'bg-ag-bg/75 border-ag-border'
                      }`}
                    >
                      {thumb && (
                        <div className="w-24 h-24 rounded-lg bg-checkerboard overflow-hidden shrink-0 border border-white/[0.08] flex items-center justify-center">
                          <img
                            src={window.aritsia.toFileUrl(thumb)}
                            alt="Output"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      )}
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-ag-muted">
                          <span className="truncate font-medium text-white">
                            {rec.model} · {rec.size}
                            {rec.seed !== undefined ? ` · #${rec.seed}` : ''}
                          </span>
                          <span className="shrink-0">
                            {new Date(rec.timestamp).toLocaleString()}
                          </span>
                        </div>
                        <div className="text-[12px] text-ag-secondary line-clamp-2 break-words">
                          {rec.prompt}
                        </div>
                        {rec.negativePrompt && (
                          <div className="text-[11px] text-rose-300/75 truncate">
                            Neg: {rec.negativePrompt}
                          </div>
                        )}
                        {/* Tags */}
                        {editingTagId === rec.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={tagDraft}
                              onChange={(e) => setTagDraft(e.target.value)}
                              placeholder="tag1, tag2"
                              className="flex-1 px-2 py-0.5 rounded bg-ag-surface border border-ag-border text-[11px] text-white"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveTags(rec.id)}
                              className="px-2 py-0.5 rounded bg-white text-black text-[11px]"
                            >
                              OK
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1">
                            {rec.tags.map((tg) => (
                              <span
                                key={tg}
                                className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] text-ag-secondary"
                              >
                                #{tg}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center gap-1.5 pt-1 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              onReuseParams({
                                prompt: rec.prompt,
                                negativePrompt: rec.negativePrompt,
                                size: rec.size,
                                quality: rec.quality as 'auto' | 'low' | 'medium' | 'high',
                                background: rec.background as 'auto' | 'transparent' | 'opaque',
                                seed: rec.seed
                              })
                              onClose()
                            }}
                            className="px-2 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-[11px] text-white flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>{locale === 'zh_CN' ? '复现参数' : 'Re-apply'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleCompare(rec.id)}
                            className={`px-2 py-1 rounded-lg text-[11px] flex items-center gap-1 ${
                              inCompare
                                ? 'bg-ag-accent/25 text-ag-accent'
                                : 'bg-white/[0.05] hover:bg-white/[0.1] text-ag-secondary'
                            }`}
                          >
                            <Columns2 className="w-3 h-3" />
                            <span>{locale === 'zh_CN' ? 'A/B 对比' : 'Compare'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTagId(rec.id)
                              setTagDraft(rec.tags.join(', '))
                            }}
                            className="px-2 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-ag-secondary flex items-center gap-1"
                          >
                            <Tag className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteRecord(rec.id)}
                            className="p-1 rounded-lg text-ag-muted hover:text-red-400"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Add Template Form */}
            <div className="p-3.5 rounded-xl bg-ag-bg border border-ag-border space-y-2.5">
              <div className="text-[12.5px] font-medium text-white flex items-center gap-1.5">
                <Bookmark className="w-3.5 h-3.5 text-ag-accent" />
                <span>{locale === 'zh_CN' ? '新建本地提示词模板' : 'New Local Prompt Template'}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder={locale === 'zh_CN' ? '模板名称（如：二次元角色立绘精修）' : 'Template name'}
                  className="px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                />
                <input
                  type="text"
                  value={tplCategory}
                  onChange={(e) => setTplCategory(e.target.value)}
                  placeholder={locale === 'zh_CN' ? '分类（角色/场景/图标/UI）' : 'Category'}
                  className="px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                />
              </div>
              <textarea
                rows={2}
                value={tplPrompt}
                onChange={(e) => setTplPrompt(e.target.value)}
                placeholder={locale === 'zh_CN' ? '正向提示词内容...' : 'Positive prompt...'}
                className="w-full px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
              />
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={tplNegative}
                  onChange={(e) => setTplNegative(e.target.value)}
                  placeholder={locale === 'zh_CN' ? '负向提示词（可选）' : 'Negative prompt (optional)'}
                  className="flex-1 px-3 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                />
                <button
                  type="button"
                  onClick={() => void handleAddTemplate()}
                  className="px-4 py-1.5 rounded-full bg-white text-[#09090b] text-[12px] font-medium flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{locale === 'zh_CN' ? '保存' : 'Save'}</span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="p-3 rounded-xl bg-ag-bg/75 border border-ag-border flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-white">{tpl.name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10.5px] text-ag-muted">
                        {tpl.category}
                      </span>
                    </div>
                    <div className="text-[12px] text-ag-secondary whitespace-pre-wrap break-words">
                      {tpl.prompt}
                    </div>
                    {tpl.negativePrompt && (
                      <div className="text-[11px] text-rose-300/75">Neg: {tpl.negativePrompt}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onReuseParams({
                          prompt: tpl.prompt,
                          negativePrompt: tpl.negativePrompt
                        })
                        onClose()
                      }}
                      className="px-3 py-1 rounded-full bg-ag-accent/20 hover:bg-ag-accent/30 text-ag-accent text-[11.5px] flex items-center gap-1"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>{locale === 'zh_CN' ? '应用' : 'Apply'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteTemplate(tpl.id)}
                      className="p-1.5 rounded-lg text-ag-muted hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
