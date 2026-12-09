import React, { useEffect, useState } from 'react'
import { Search, X, FileImage, Layers, RefreshCw, FileText, FileSpreadsheet, Presentation } from 'lucide-react'
import type { WorkspaceFileEntry } from '@shared/types'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'

interface WorkspaceFilePickerProps {
  open: boolean
  workspaceId: string
  onClose: () => void
  onSelectPaths: (paths: string[]) => void
}

export const WorkspaceFilePicker: React.FC<WorkspaceFilePickerProps> = ({
  open,
  workspaceId,
  onClose,
  onSelectPaths
}) => {
  const locale = useAppStore((s) => s.settings?.locale ?? 'zh_CN')
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Record<string, boolean>>({})

  const loadFiles = async () => {
    setLoading(true)
    try {
      const list = await window.aritsia.workspace.scanFiles(workspaceId)
      setFiles(list)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (open && workspaceId) {
      setSelected({})
      setQuery('')
      void loadFiles()
    }
  }, [open, workspaceId])

  if (!open) return null

  const filtered = files.filter((f) => {
    if (!query.trim()) return true
    const q = query.toLowerCase()
    return f.name.toLowerCase().includes(q) || f.relativePath.toLowerCase().includes(q)
  })

  const chosenPaths = Object.keys(selected).filter((p) => selected[p])

  return (
    <div className="fixed inset-0 z-50 bg-black/72 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[624px] rounded-2xl bg-[#111216] border border-white/[0.11] shadow-panel p-4 flex flex-col max-h-[80vh] animate-ag-fade-up">
        <div className="flex items-center justify-between mb-3.5">
          <h3 className="text-[16px] font-medium text-white">{t(locale, 'workspaceFilesTitle')}</h3>
          <div className="flex items-center gap-1.5">
            <button
              onClick={loadFiles}
              className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06] transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06] transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative mb-3">
          <Search className="w-3.5 h-3.5 text-ag-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(locale, 'searchFilesPlaceholder')}
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-ag-bg border border-ag-border text-[13px] text-white placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/60"
          />
        </div>

        <div className="flex-1 overflow-y-auto space-y-1 pr-1 min-h-[200px]">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-ag-muted">
              {t(locale, 'workspaceFilesEmpty')}
            </div>
          ) : (
            filtered.map((f) => {
              const checked = Boolean(selected[f.path])
              const isPsd = f.ext === '.psd'
              const isWord = f.ext === '.doc' || f.ext === '.docx'
              const isExcel = f.ext === '.xls' || f.ext === '.xlsx'
              const isPpt = f.ext === '.ppt' || f.ext === '.pptx'
              return (
                <label
                  key={f.path}
                  className={`flex items-center gap-3 px-3 py-2 rounded-xl cursor-pointer border transition ${
                    checked
                      ? 'bg-ag-accent/10 border-ag-accent/40 text-white'
                      : 'bg-ag-bg/40 border-transparent hover:bg-white/[0.04] text-ag-secondary'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelected((prev) => ({ ...prev, [f.path]: e.target.checked }))
                    }
                    className="w-3.5 h-3.5 accent-[#9cc2ff]"
                  />
                  {isPsd ? (
                    <Layers className="w-4 h-4 text-ag-accent shrink-0" />
                  ) : isWord ? (
                    <FileText className="w-4 h-4 text-sky-400 shrink-0" />
                  ) : isExcel ? (
                    <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : isPpt ? (
                    <Presentation className="w-4 h-4 text-orange-400 shrink-0" />
                  ) : (
                    <FileImage className="w-4 h-4 text-ag-secondary shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] text-ag-text truncate">{f.name}</div>
                    <div className="text-[11px] text-ag-muted truncate">{f.relativePath}</div>
                  </div>
                  <span className="text-[11px] uppercase px-1.5 py-0.5 rounded bg-white/[0.05] text-ag-muted">
                    {f.ext.slice(1)}
                  </span>
                </label>
              )
            })
          )}
        </div>

        <div className="mt-4 flex items-center justify-end gap-2.5 pt-3 border-t border-ag-border">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-[13px] text-ag-secondary hover:text-white hover:bg-white/[0.06] transition"
          >
            {t(locale, 'cancel')}
          </button>
          <button
            disabled={chosenPaths.length === 0}
            onClick={() => {
              onSelectPaths(chosenPaths)
              onClose()
            }}
            className="px-5 py-1.5 rounded-full bg-white text-[#0c0d10] font-medium text-[13px] disabled:opacity-40 hover:bg-white/90 transition"
          >
            {t(locale, 'confirm')} ({chosenPaths.length})
          </button>
        </div>
      </div>
    </div>
  )
}
