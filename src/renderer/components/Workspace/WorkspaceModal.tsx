import React, { useEffect, useState } from 'react'
import { FolderPlus, Trash2, X, ChevronDown, ChevronRight, Sliders } from 'lucide-react'
import type { ControlMode } from '@shared/types'
import { taskCount } from '@shared/task-limits'
import { controlModeOptions } from '../ui/controlModeOptions'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { MenuSelect } from '../ui/MenuSelect'

function folderBaseName(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

export const WorkspaceModal: React.FC = () => {
  const open = useAppStore((s) => s.workspaceModalOpen)
  const editing = useAppStore((s) => s.editingWorkspace)
  const close = useAppStore((s) => s.closeWorkspaceModal)
  const createWorkspace = useAppStore((s) => s.createWorkspace)
  const updateWorkspace = useAppStore((s) => s.updateWorkspace)
  const deleteWorkspace = useAppStore((s) => s.deleteWorkspace)
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const storageRoot = useAppStore((s) => s.settings?.storageRoot ?? '')
  const imageLimit = useAppStore((s) => taskCount(s.settings?.budgetLimits?.maxImagesPerTask))
  const isAndroid = window.aritsia.platform === 'android'

  const [folders, setFolders] = useState<string[]>([])
  const [primaryFolder, setPrimaryFolder] = useState<string>('')
  const [name, setName] = useState<string>('')
  const [showPresets, setShowPresets] = useState<boolean>(false)
  const [systemPrompt, setSystemPrompt] = useState<string>('')
  const [artStyleGuide, setArtStyleGuide] = useState<string>('')
  const [glossary, setGlossary] = useState<string>('')
  const [defaultControlMode, setDefaultControlMode] = useState<ControlMode | ''>('')
  const [defaultImageSize, setDefaultImageSize] = useState<string>('')
  const [maxImagesPerTask, setMaxImagesPerTask] = useState<string>('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    if (editing) {
      setFolders(editing.folders)
      setPrimaryFolder(editing.primaryFolder)
      const autoName = folderBaseName(editing.primaryFolder)
      setName(editing.name === autoName ? '' : editing.name)
      setSystemPrompt(editing.systemPrompt || '')
      setArtStyleGuide(editing.artStyleGuide || '')
      setGlossary(editing.glossary || '')
      setDefaultControlMode(editing.defaultControlMode || '')
      setDefaultImageSize(editing.defaultImageSize || '')
      setMaxImagesPerTask(
        editing.budgetLimits?.maxImagesPerTask ? String(editing.budgetLimits.maxImagesPerTask) : ''
      )
      setShowPresets(
        Boolean(editing.systemPrompt || editing.artStyleGuide || editing.glossary || editing.defaultControlMode)
      )
    } else {
      setFolders([])
      setPrimaryFolder('')
      setName('')
      setSystemPrompt('')
      setArtStyleGuide('')
      setGlossary('')
      setDefaultControlMode('')
      setDefaultImageSize('')
      setMaxImagesPerTask('')
      setShowPresets(false)
    }
    setError(null)
  }, [open, editing])

  if (!open) return null

  const detectedPrimaryName = primaryFolder ? folderBaseName(primaryFolder) : ''

  const handleAddFolders = async () => {
    const picked = await window.aritsia.dialog.pickFolders(true)
    if (picked.length === 0) return
    const merged = Array.from(new Set([...folders, ...picked]))
    setFolders(merged)
    if (!primaryFolder) {
      setPrimaryFolder(merged[0])
    }
    setError(null)
  }

  const handleSelectPrimary = (folder: string) => {
    setPrimaryFolder(folder)
  }

  const handleRemoveFolder = (folder: string) => {
    const next = folders.filter((f) => f !== folder)
    setFolders(next)
    if (primaryFolder === folder) {
      setPrimaryFolder(next[0] || '')
    }
  }

  const handleQuickAndroidFolder = () => {
    const cleanRoot = (storageRoot || '/data/user/0/com.aritsia.client/files/aritsia').replace(
      /\/+$/,
      ''
    )
    const slug = (name.trim() || `project_${Date.now().toString().slice(-4)}`).replace(
      /[^\w\u4e00-\u9fa5-]+/g,
      '_'
    )
    const dir = `${cleanRoot}/workspaces/${slug}`
    const merged = Array.from(new Set([...folders, dir]))
    setFolders(merged)
    if (!primaryFolder) setPrimaryFolder(dir)
    setError(null)
  }

  const handleSave = async () => {
    let effectiveFolders = folders
    let effectivePrimary = primaryFolder || folders[0] || ''
    if (effectiveFolders.length === 0) {
      if (isAndroid) {
        const cleanRoot = (storageRoot || '/data/user/0/com.aritsia.client/files/aritsia').replace(
          /\/+$/,
          ''
        )
        const slug = (name.trim() || `project_${Date.now().toString().slice(-4)}`).replace(
          /[^\w\u4e00-\u9fa5-]+/g,
          '_'
        )
        effectivePrimary = `${cleanRoot}/workspaces/${slug}`
        effectiveFolders = [effectivePrimary]
      } else {
        setError(t(locale, 'workspaceNoFolders'))
        return
      }
    }
    const finalName = name.trim() || folderBaseName(effectivePrimary)
    const budgetLimits = { ...editing?.budgetLimits }
    if (maxImagesPerTask.trim()) {
      const images = taskCount(Number(maxImagesPerTask))
      if (!images) {
        setError(locale === 'zh_CN' ? '生图张数上限须为正整数，留空则沿用全局设置。' : 'Enter a positive image limit or leave it empty to inherit the global setting.')
        return
      }
      budgetLimits.maxImagesPerTask = images
    } else delete budgetLimits.maxImagesPerTask
    const presetPatch = {
      systemPrompt: systemPrompt.trim() || undefined,
      artStyleGuide: artStyleGuide.trim() || undefined,
      glossary: glossary.trim() || undefined,
      defaultControlMode: (defaultControlMode || undefined) as ControlMode | undefined,
      defaultImageSize: defaultImageSize.trim() || undefined,
      budgetLimits: Object.keys(budgetLimits).length ? budgetLimits : undefined
    }
    if (editing) {
      await updateWorkspace(editing.id, {
        name: finalName,
        folders: effectiveFolders,
        primaryFolder: effectivePrimary,
        ...presetPatch
      })
    } else {
      const created = await createWorkspace({
        name: finalName,
        folders: effectiveFolders,
        primaryFolder: effectivePrimary
      })
      if (
        presetPatch.systemPrompt ||
        presetPatch.artStyleGuide ||
        presetPatch.glossary ||
        presetPatch.defaultControlMode ||
        presetPatch.defaultImageSize ||
        presetPatch.budgetLimits
      ) {
        await updateWorkspace(created.id, presetPatch)
      }
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="md-dialog w-full max-w-[580px] max-h-[88dvh] overflow-y-auto p-4 sm:p-6 animate-ag-fade-up">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-xl font-medium text-ag-text">
            {editing ? t(locale, 'editWorkspaceTitle') : t(locale, 'createWorkspaceTitle')}
          </h3>
          <button
            onClick={close}
            aria-label={t(locale, 'close')}
            className="md-icon-button"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-[13px] text-ag-secondary">
                {t(locale, 'workspaceFoldersLabel')}
              </label>
              {/* Item #16: Only show top-right Add Folders button once at least 1 folder is added */}
              {folders.length > 0 && (
                <button
                  onClick={handleAddFolders}
                  className="md-button md-compact"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>{t(locale, 'workspaceAddFolders')}</span>
                </button>
              )}
            </div>

            {folders.length === 0 ? (
              <div className="space-y-2">
                <button
                  onClick={handleAddFolders}
                  className="md-button md-outlined w-full"
                >
                  <FolderPlus className="w-5 h-5 opacity-70" />
                  <span>{t(locale, 'workspaceAddFolders')}</span>
                </button>
                {isAndroid && (
                  <button
                    type="button"
                    onClick={handleQuickAndroidFolder}
                    className="md-button md-tonal w-full !whitespace-normal"
                  >
                    {locale === 'zh_CN'
                      ? '直接创建应用内工作区目录（推荐，无需授权系统目录）'
                      : 'Create App Workspace Folder (Recommended on Android)'}
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-ag-border max-h-[min(210px,35dvh)] overflow-y-auto">
                {folders.map((folder) => {
                  const isPrimary = folder === primaryFolder
                  return (
                    <div
                      key={folder}
                      className="flex items-center justify-between gap-2 py-2.5 text-[13px] [overflow-wrap:anywhere]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium flex flex-wrap items-center gap-1.5">
                          <span>{folderBaseName(folder)}</span>
                          {isPrimary && (
                            <span className="text-xs text-ag-accent">
                              {t(locale, 'workspacePrimaryBadge')}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-ag-secondary select-text">{folder}</div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isPrimary && (
                          <button
                            type="button"
                            onClick={() => handleSelectPrimary(folder)}
                            className="md-button md-compact"
                          >
                            {t(locale, 'workspaceSetPrimary')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRemoveFolder(folder)}
                          className="md-icon-button md-compact md-danger"
                          title={t(locale, 'workspaceRemoveFolder')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          <div>
            <label className="block text-[13px] text-ag-secondary mb-1.5">
              {t(locale, 'workspaceNameLabel')}
            </label>
            {/* Item #15: Automatically identifies primary folder name and gray-fills placeholder when blank */}
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={detectedPrimaryName || t(locale, 'workspaceNamePlaceholder')}
              className="md-field w-full"
            />
          </div>

          {/* F13: Project-Level Art Presets, Style Guide & SubAgent Inherited Instructions */}
          <div className="pt-2 border-t border-ag-border">
            <button
              type="button"
              onClick={() => setShowPresets((v) => !v)}
              aria-expanded={showPresets}
              className="md-button md-compact"
            >
              {showPresets ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <Sliders className="w-3.5 h-3.5 text-ag-accent" />
              <span>
                {t(locale, 'workspacePresets')}
              </span>
            </button>

            {showPresets && (
              <div className="mt-3 space-y-4">
                <div>
                  <label className="block text-[13px] text-ag-secondary mb-1.5">
                    {t(locale, 'workspacePrompt')}
                  </label>
                  <textarea
                    rows={2}
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    placeholder={
                      locale === 'zh_CN'
                        ? '例：这是二次元 RPG 项目，输出提示词需始终保持赛璐璐厚涂风格与干净边缘。'
                        : 'e.g. Stylized cel-shaded RPG art project...'
                    }
                    className="md-field w-full"
                  />
                </div>
                <div>
                  <label className="block text-[13px] text-ag-secondary mb-1.5">
                    {t(locale, 'workspaceStyle')}
                  </label>
                  <textarea
                    rows={2}
                    value={artStyleGuide}
                    onChange={(e) => setArtStyleGuide(e.target.value)}
                    placeholder={
                      locale === 'zh_CN'
                        ? '色彩基调、光影规范、透视/头身比、线稿粗细等...'
                        : 'Palette, lighting, proportions, linework...'
                    }
                    className="md-field w-full"
                  />
                </div>
                <div>
                  <label className="block text-[13px] text-ag-secondary mb-1.5">
                    {t(locale, 'workspaceGlossary')}
                  </label>
                  <textarea
                    rows={2}
                    value={glossary}
                    onChange={(e) => setGlossary(e.target.value)}
                    placeholder={
                      locale === 'zh_CN'
                        ? '例：星辉徽章=silver eight-pointed star emblem'
                        : 'Term mappings...'
                    }
                    className="md-field w-full"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="min-w-0">
                    <span className="block text-[13px] text-ag-secondary mb-1.5">
                      {locale === 'zh_CN' ? '默认权限档位' : 'Default Mode'}
                    </span>
                    <MenuSelect
                      label={locale === 'zh_CN' ? '默认权限档位' : 'Default Mode'}
                      value={defaultControlMode === 'fill_prompt' ? t(locale, 'mode_fill_prompt_name') : defaultControlMode}
                      onChange={(value) => setDefaultControlMode(value as ControlMode | '')}
                      options={[
                        { value: '', label: locale === 'zh_CN' ? '跟随全局' : 'Global Default' },
                        ...controlModeOptions(locale).filter(({ value }) => value !== 'unrestricted')
                      ]}
                    />
                  </div>
                  <div>
                    <label className="block text-[13px] text-ag-secondary mb-1.5">
                      {locale === 'zh_CN' ? '默认画布尺寸' : 'Default Canvas'}
                    </label>
                    <input
                      type="text"
                      value={defaultImageSize}
                      onChange={(e) => setDefaultImageSize(e.target.value)}
                      placeholder="1024x1024"
                      className="md-field w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[13px] text-ag-secondary mb-1.5">
                      {locale === 'zh_CN' ? '每个任务的生图张数上限' : 'Images per task'}
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={maxImagesPerTask}
                      onChange={(e) => setMaxImagesPerTask(e.target.value)}
                      placeholder={imageLimit ? String(imageLimit) : locale === 'zh_CN' ? '不限' : 'No limit'}
                      className="md-field w-full"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {error && <p className="text-sm text-ag-danger">{error}</p>}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
          <div>
            {editing && (
              <button
                onClick={async () => {
                  await deleteWorkspace(editing.id)
                  close()
                }}
                className="md-button md-danger"
              >
                {t(locale, 'delete')}
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={close}
              className="md-button"
            >
              {t(locale, 'cancel')}
            </button>
            <button
              onClick={() => {
                void handleSave().catch((cause: unknown) =>
                  setError(cause instanceof Error ? cause.message : String(cause))
                )
              }}
              className="md-button md-filled"
            >
              {t(locale, 'confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
