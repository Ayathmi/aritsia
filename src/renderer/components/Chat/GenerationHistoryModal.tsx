import React, { useEffect, useState } from 'react'
import {
  History,
  Search,
  Tag,
  Columns2,
  RotateCcw,
  Trash2,
  Plus,
  Bookmark,
  Sparkles
} from 'lucide-react'
import type { GenerationRecord, PromptTemplateItem } from '@shared/types'
import { t } from '@shared/i18n'
import { ChatDialog } from './ChatDialog'
import { ImageComparison } from './ImageComparison'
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
    geminiLayerMode?: GenerationRecord['geminiLayerMode']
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
    <ChatDialog
      icon={History}
      title={locale === 'zh_CN' ? '生图历史与提示词模板' : 'Generation History & Templates'}
      className="max-w-[1040px]"
      onClose={onClose}
      toolbar={
        <div className="md-segmented md-compact">
          <button type="button" aria-pressed={tab === 'history'} onClick={() => setTab('history')}>
            {locale === 'zh_CN' ? '历史记录' : 'History'} ({records.length})
          </button>
          <button type="button" aria-pressed={tab === 'templates'} onClick={() => setTab('templates')}>
            {locale === 'zh_CN' ? '模板库' : 'Templates'} ({templates.length})
          </button>
        </div>
      }
    >
      {tab === 'history' ? (
        <div className="flex-1 min-h-24 overflow-y-auto px-4 pb-5 sm:px-6 space-y-4">
          {/* Search bar */}
          <div className="flex items-center gap-2">
            <div className="ag-menu-search min-w-0 flex-1 focus-within:ring-2 focus-within:ring-ag-accent">
              <Search className="size-4 shrink-0 text-ag-muted" />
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
                aria-label={locale === 'zh_CN' ? '搜索生图历史' : 'Search generation history'}
              />
            </div>
            {(compareIds[0] || compareIds[1]) && (
              <button
                type="button"
                onClick={() => setCompareIds([null, null])}
                className="md-button md-compact"
              >
                {locale === 'zh_CN' ? '退出对比' : 'Clear Compare'}
              </button>
            )}
          </div>

          {/* A/B Split-Slider Comparison View */}
          {recA && recB && recA.outputPaths[0] && recB.outputPaths[0] && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] [overflow-wrap:anywhere]">
                <span className="text-ag-accent font-medium flex items-center gap-1.5">
                  <Columns2 className="w-3.5 h-3.5" />
                  {locale === 'zh_CN' ? 'A / B 滑块视觉与参数对比' : 'A / B Visual & Parameter Diff'}
                </span>
                <span className="text-ag-muted">
                  A: {recA.model} ({recA.size}) vs B: {recB.model} ({recB.size})
                </span>
              </div>
              <ImageComparison
                before={{ path: recA.outputPaths[0], label: 'A' }}
                after={{ path: recB.outputPaths[0], label: 'B' }}
                ariaLabel={locale === 'zh_CN' ? '对照图分割位置' : 'Comparison divider'}
                position={sliderPos}
                onChange={setSliderPos}
                maxHeight={340}
              />
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px] [overflow-wrap:anywhere]">
                <div>
                  <div className="text-ag-accent font-medium mb-1">A · {recA.model} {recA.seed !== undefined ? `· Seed ${recA.seed}` : ''}</div>
                  <div className="text-ag-secondary whitespace-pre-wrap break-words">{recA.prompt}</div>
                </div>
                <div>
                  <div className="text-ag-accent font-medium mb-1">B · {recB.model} {recB.seed !== undefined ? `· Seed ${recB.seed}` : ''}</div>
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
                    className={`p-3 rounded-2xl border transition-colors flex gap-3 ${
                      inCompare ? 'bg-ag-active border-ag-accent' : 'bg-ag-surface border-transparent'
                    }`}
                  >
                    {thumb && (
                      <div className="size-14 sm:size-20 rounded-xl bg-checkerboard overflow-hidden shrink-0">
                        <img
                          src={window.aritsia.toFileUrl(thumb, 'thumbnail')}
                          decoding="async" loading="lazy"
                          alt="Output"
                          className="w-full h-full object-cover"
                        />
                      </div>
                    )}
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-ag-muted">
                        <span className="truncate font-medium text-[13px] text-ag-text">
                          {rec.model} · {rec.size}
                          {rec.seed !== undefined ? ` · #${rec.seed}` : ''}
                        </span>
                        <span className="min-w-0">
                          {new Date(rec.timestamp).toLocaleString()}
                        </span>
                      </div>
                      <div className="text-[13px] text-ag-secondary line-clamp-2 break-words">
                        {rec.prompt}
                      </div>
                      {rec.negativePrompt && (
                        <div className="text-xs text-[var(--ag-negative)] truncate">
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
                            className="md-field flex-1 min-w-0"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveTags(rec.id)}
                            className="md-button md-compact md-filled"
                          >
                            {t(locale, 'confirm')}
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1">
                          {rec.tags.map((tg) => (
                            <span
                              key={tg}
                              className="text-xs text-ag-secondary [overflow-wrap:anywhere]"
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
                              geminiLayerMode: rec.geminiLayerMode,
                              seed: rec.seed
                            })
                            onClose()
                          }}
                          className="md-button md-compact md-tonal"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{locale === 'zh_CN' ? '复现参数' : 'Re-apply'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleCompare(rec.id)}
                          aria-pressed={inCompare}
                          className="md-chip"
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
                          aria-label={locale === 'zh_CN' ? '编辑标签' : 'Edit tags'}
                          className="md-icon-button md-compact"
                        >
                          <Tag className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRecord(rec.id)}
                          aria-label={t(locale, 'delete')}
                          className="md-icon-button md-compact md-danger"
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
        <div className="flex-1 min-h-24 overflow-y-auto px-4 pb-5 sm:px-6 space-y-4">
          {/* Add Template Form */}
          <div className="space-y-3">
            <div className="text-sm font-medium text-ag-text flex items-center gap-2">
              <Bookmark className="w-3.5 h-3.5 text-ag-accent" />
              <span>{locale === 'zh_CN' ? '新建本地提示词模板' : 'New Local Prompt Template'}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                placeholder={locale === 'zh_CN' ? '模板名称（如：二次元角色立绘精修）' : 'Template name'}
                className="md-field min-w-0"
              />
              <input
                type="text"
                value={tplCategory}
                onChange={(e) => setTplCategory(e.target.value)}
                placeholder={locale === 'zh_CN' ? '分类（角色/场景/图标/UI）' : 'Category'}
                className="md-field min-w-0"
              />
            </div>
            <textarea
              rows={2}
              value={tplPrompt}
              onChange={(e) => setTplPrompt(e.target.value)}
              placeholder={locale === 'zh_CN' ? '正向提示词内容...' : 'Positive prompt...'}
              className="md-field w-full"
            />
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={tplNegative}
                onChange={(e) => setTplNegative(e.target.value)}
                placeholder={locale === 'zh_CN' ? '负向提示词' : 'Negative prompt'}
                className="md-field flex-1 min-w-0"
              />
              <button
                type="button"
                onClick={() => void handleAddTemplate()}
                className="md-button md-filled"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{locale === 'zh_CN' ? '保存' : 'Save'}</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-ag-border">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="py-4 flex flex-wrap items-start justify-between gap-3 [overflow-wrap:anywhere]"
              >
                <div className="min-w-0 flex-[1_1_200px] space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-ag-text">{tpl.name}</span>
                    <span className="text-xs text-ag-muted">
                      {tpl.category}
                    </span>
                  </div>
                  <div className="text-[13px] text-ag-secondary whitespace-pre-wrap break-words">
                    {tpl.prompt}
                  </div>
                  {tpl.negativePrompt && (
                    <div className="text-xs text-[var(--ag-negative)]">Neg: {tpl.negativePrompt}</div>
                  )}
                </div>
                <div className="ml-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onReuseParams({
                        prompt: tpl.prompt,
                        negativePrompt: tpl.negativePrompt
                      })
                      onClose()
                    }}
                    className="md-button md-compact md-tonal"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>{locale === 'zh_CN' ? '应用' : 'Apply'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteTemplate(tpl.id)}
                    aria-label={t(locale, 'delete') + ' ' + tpl.name}
                    className="md-icon-button md-compact md-danger"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </ChatDialog>
  )
}
