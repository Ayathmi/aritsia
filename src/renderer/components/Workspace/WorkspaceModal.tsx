import React, { useEffect, useState } from 'react'
import { FolderPlus, Trash2, X, ChevronDown, ChevronRight, Sliders } from 'lucide-react'
import type { ControlMode } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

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
    const presetPatch = {
      systemPrompt: systemPrompt.trim() || undefined,
      artStyleGuide: artStyleGuide.trim() || undefined,
      glossary: glossary.trim() || undefined,
      defaultControlMode: (defaultControlMode || undefined) as ControlMode | undefined,
      defaultImageSize: defaultImageSize.trim() || undefined,
      budgetLimits: maxImagesPerTask.trim()
        ? { maxImagesPerTask: Math.max(1, Number(maxImagesPerTask) || 4) }
        : undefined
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
    <div className="fixed inset-0 z-50 bg-black/72 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[580px] max-h-[88vh] overflow-y-auto rounded-2xl bg-[#111216] border border-white/[0.11] shadow-panel p-5 animate-ag-fade-up">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-[17px] font-medium text-white">
            {editing ? t(locale, 'editWorkspaceTitle') : t(locale, 'createWorkspaceTitle')}
          </h3>
          <button
            onClick={close}
            className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06] transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-[12.5px] text-ag-secondary">
                {t(locale, 'workspaceFoldersLabel')}
              </label>
              {/* Item #16: Only show top-right Add Folders button once at least 1 folder is added */}
              {folders.length > 0 && (
                <button
                  onClick={handleAddFolders}
                  className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-[12px] text-white flex items-center gap-1.5 transition"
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
                  className="w-full py-6 rounded-xl border border-dashed border-ag-borderStrong hover:border-white/30 bg-ag-bg/60 text-ag-muted hover:text-ag-text text-[13px] flex flex-col items-center gap-2 transition"
                >
                  <FolderPlus className="w-5 h-5 opacity-70" />
                  <span>{t(locale, 'workspaceAddFolders')}</span>
                </button>
                {isAndroid && (
                  <button
                    type="button"
                    onClick={handleQuickAndroidFolder}
                    className="w-full py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.11] border border-white/10 text-[12.5px] text-white/90 transition"
                  >
                    {locale === 'zh_CN'
                      ? '直接创建应用内工作区目录（推荐，无需授权系统目录）'
                      : 'Create App Workspace Folder (Recommended on Android)'}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[210px] overflow-y-auto pr-1">
                {folders.map((folder) => {
                  const isPrimary = folder === primaryFolder
                  return (
                    <div
                      key={folder}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-[12.5px] ${
                        isPrimary
                          ? 'bg-white/[0.08] border-white/20 text-white'
                          : 'bg-ag-bg/70 border-ag-border text-ag-secondary'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium truncate flex items-center gap-1.5">
                          <span>{folderBaseName(folder)}</span>
                          {isPrimary && (
                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-white/15 text-white/90">
                              {t(locale, 'workspacePrimaryBadge')}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-ag-muted truncate">{folder}</div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {/* Item #17: Clear labeled "设置主文件夹" button instead of star icon */}
                        {!isPrimary && (
                          <button
                            type="button"
                            onClick={() => handleSelectPrimary(folder)}
                            className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[11.5px] text-ag-text transition"
                          >
                            {t(locale, 'workspaceSetPrimary')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRemoveFolder(folder)}
                          className="p-1 rounded-md text-ag-muted hover:text-red-400 hover:bg-white/[0.06] transition"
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
            <label className="block text-[12.5px] text-ag-secondary mb-1.5">
              {t(locale, 'workspaceNameLabel')}
            </label>
            {/* Item #15: Automatically identifies primary folder name and gray-fills placeholder when blank */}
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={detectedPrimaryName || t(locale, 'workspaceNamePlaceholder')}
              className="w-full px-3.5 py-2.5 rounded-xl bg-ag-bg border border-ag-border text-[13.5px] text-white placeholder:text-ag-muted focus:outline-none focus:border-white/30"
            />
          </div>

          {/* F13: Project-Level Art Presets, Style Guide & SubAgent Inherited Instructions */}
          <div className="pt-1 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={() => setShowPresets((v) => !v)}
              className="flex items-center gap-1.5 text-[12.5px] text-ag-secondary hover:text-white transition"
            >
              {showPresets ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <Sliders className="w-3.5 h-3.5 text-ag-accent" />
              <span>
                {locale === 'zh_CN'
                  ? '项目级艺术规范、术语表与默认预设（子 Agent 自动继承）'
                  : 'Project Presets, Art Style Guide & Glossary (SubAgents inherit)'}
              </span>
            </button>

            {showPresets && (
              <div className="mt-3 space-y-3 p-3.5 rounded-xl bg-ag-bg/75 border border-ag-border">
                <div>
                  <label className="block text-[11.5px] text-ag-secondary mb-1">
                    {locale === 'zh_CN' ? '项目系统指令 (System Prompt)' : 'Workspace System Prompt'}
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
                    className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] text-ag-secondary mb-1">
                    {locale === 'zh_CN' ? '美术风格指南 (Art Style Guide)' : 'Art Style Guide'}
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
                    className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] text-ag-secondary mb-1">
                    {locale === 'zh_CN' ? '专有术语表 / 角色映射 (Glossary)' : 'Project Glossary'}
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
                    className="w-full px-3 py-2 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-ag-muted mb-1">
                      {locale === 'zh_CN' ? '默认权限档位' : 'Default Mode'}
                    </label>
                    <select
                      value={defaultControlMode}
                      onChange={(e) => setDefaultControlMode(e.target.value as ControlMode | '')}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                    >
                      <option value="">{locale === 'zh_CN' ? '跟随全局' : 'Global Default'}</option>
                      <option value="read_only">{locale === 'zh_CN' ? '只读' : 'Read Only'}</option>
                      <option value="fill_prompt">{locale === 'zh_CN' ? '帮我填写' : 'Fill Prompt'}</option>
                      <option value="auto_generate">{locale === 'zh_CN' ? '自动生成' : 'Auto Generate'}</option>
                      <option value="accelerate">{locale === 'zh_CN' ? '加速模式' : 'Accelerate'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-ag-muted mb-1">
                      {locale === 'zh_CN' ? '默认画布尺寸' : 'Default Canvas'}
                    </label>
                    <input
                      type="text"
                      value={defaultImageSize}
                      onChange={(e) => setDefaultImageSize(e.target.value)}
                      placeholder="1024x1024"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ag-muted mb-1">
                      {locale === 'zh_CN' ? '单次生图上限' : 'Max Imgs/Turn'}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={maxImagesPerTask}
                      onChange={(e) => setMaxImagesPerTask(e.target.value)}
                      placeholder="4"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ag-surface border border-ag-border text-[12px] text-white"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {error && <p className="text-[12px] text-red-400">{error}</p>}
        </div>

        <div className="mt-6 flex items-center justify-between">
          <div>
            {editing && (
              <button
                onClick={async () => {
                  await deleteWorkspace(editing.id)
                  close()
                }}
                className="px-3 py-2 rounded-lg text-[12.5px] text-red-400 hover:bg-red-500/10 transition"
              >
                {t(locale, 'delete')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={close}
              className="px-4 py-2 rounded-lg text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.06] transition"
            >
              {t(locale, 'cancel')}
            </button>
            <button
              onClick={() => {
                void handleSave().catch((cause: unknown) =>
                  setError(cause instanceof Error ? cause.message : String(cause))
                )
              }}
              className="px-5 py-2 rounded-full bg-white text-[#09090b] font-medium text-[13px] hover:bg-white/90 transition"
            >
              {t(locale, 'confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
