import React, { useEffect, useState } from 'react'
import { FolderPlus, Trash2, X } from 'lucide-react'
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

  const [folders, setFolders] = useState<string[]>([])
  const [primaryFolder, setPrimaryFolder] = useState<string>('')
  const [name, setName] = useState<string>('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    if (editing) {
      setFolders(editing.folders)
      setPrimaryFolder(editing.primaryFolder)
      const autoName = folderBaseName(editing.primaryFolder)
      // If stored name equals auto primary name, leave empty so placeholder displays gray auto-detected name cleanly
      setName(editing.name === autoName ? '' : editing.name)
    } else {
      setFolders([])
      setPrimaryFolder('')
      setName('')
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

  const handleSave = async () => {
    if (folders.length === 0) {
      setError(t(locale, 'workspaceNoFolders'))
      return
    }
    const effectivePrimary = primaryFolder || folders[0]
    const finalName = name.trim() || folderBaseName(effectivePrimary)
    if (editing) {
      await updateWorkspace(editing.id, {
        name: finalName,
        folders,
        primaryFolder: effectivePrimary
      })
    } else {
      await createWorkspace({
        name: finalName,
        folders,
        primaryFolder: effectivePrimary
      })
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/72 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[556px] p-2 rounded-[24px] bg-[#141418] border border-white/[0.11] shadow-panel animate-ag-fade-up">
        <div className="rounded-[16px] bg-[#0e0e12] border border-white/[0.06] p-5">
          <div className="flex items-center justify-between mb-5">
            <h3 className="text-[17px] font-medium text-white">
              {editing ? t(locale, 'editWorkspaceTitle') : t(locale, 'createWorkspaceTitle')}
            </h3>
            <button
              onClick={close}
              className="p-1.5 rounded-[10px] text-ag-muted hover:text-white hover:bg-white/[0.06] transition"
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
              <button
                onClick={handleAddFolders}
                className="w-full py-7 rounded-xl border border-dashed border-ag-borderStrong hover:border-white/30 bg-ag-bg/60 text-ag-muted hover:text-ag-text text-[13px] flex flex-col items-center gap-2 transition"
              >
                <FolderPlus className="w-5 h-5 opacity-70" />
                <span>{t(locale, 'workspaceAddFolders')}</span>
              </button>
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
              onClick={handleSave}
              className="px-5 py-2 rounded-full bg-white text-[#09090b] font-medium text-[13px] hover:bg-white/90 transition"
            >
              {t(locale, 'confirm')}
            </button>
          </div>
        </div>
        </div>
      </div>
    </div>
  )
}
