import React, { useEffect, useState } from 'react'
import { Search, X, FileImage, Layers, RefreshCw, FileText, FileSpreadsheet, Presentation } from 'lucide-react'
import type { WorkspaceFileEntry } from '@shared/types'
import { isMarkdownFile } from '@shared/models'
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
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="md-dialog w-full max-w-[624px] p-4 sm:p-6 flex flex-col max-h-[80dvh] animate-ag-fade-up">
        <div className="flex items-center justify-between mb-3.5">
          <h3 className="text-xl font-medium text-ag-text">{t(locale, 'workspaceFilesTitle')}</h3>
          <div className="flex items-center gap-1.5">
            <button
              onClick={loadFiles}
              aria-label={locale === 'zh_CN' ? '刷新' : 'Refresh'}
              className="md-icon-button"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              aria-label={t(locale, 'close')}
              className="md-icon-button"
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
            className="md-field w-full !pl-9"
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-0.5">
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
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer ${
                    checked
                      ? 'bg-[var(--md-primary-container)] text-[color:var(--md-on-primary-container)]'
                      : 'hover:bg-ag-hover text-ag-secondary'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelected((prev) => ({ ...prev, [f.path]: e.target.checked }))
                    }
                    className="shrink-0"
                  />
                  {isPsd ? (
                    <Layers className="w-4 h-4 text-ag-accent shrink-0" />
                  ) : isMarkdownFile(f.name) ? (
                    <FileText className="w-4 h-4 text-ag-accent shrink-0" />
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
                    <div className="text-sm [overflow-wrap:anywhere]">{f.name}</div>
                    <div className="text-xs text-ag-secondary [overflow-wrap:anywhere]">{f.relativePath}</div>
                  </div>
                  <span className="text-[11px] uppercase text-ag-muted">
                    {f.ext.slice(1)}
                  </span>
                </label>
              )
            })
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="md-button"
          >
            {t(locale, 'cancel')}
          </button>
          <button
            disabled={chosenPaths.length === 0}
            onClick={() => {
              onSelectPaths(chosenPaths)
              onClose()
            }}
            className="md-button md-filled"
          >
            {t(locale, 'confirm')} ({chosenPaths.length})
          </button>
        </div>
      </div>
    </div>
  )
}
