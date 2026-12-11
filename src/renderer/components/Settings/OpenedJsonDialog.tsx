import React, { useEffect, useRef, useState } from 'react'
import type { Locale } from '@shared/types'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'

interface OpenedJsonDialogProps {
  path: string
  locale: Locale
  onClose: () => void
}

export function OpenedJsonDialog({ path, locale, onClose }: OpenedJsonDialogProps) {
  const element = useRef<HTMLDialogElement>(null)
  const showToast = useAppStore((s) => s.showToast)
  const [document, setDocument] = useState<{ text: string; canImport: boolean } | null>(null)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const zh = locale === 'zh_CN'

  useEffect(() => {
    const modal = element.current!
    modal.showModal()
    let active = true
    void window.aritsia.security?.readOpenedJson?.(path).then((text) => {
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
      if (active) setDocument({ text, canImport: Array.isArray(parsed?.providers) })
    }).catch(() => {
      if (active) setError(zh ? '无法读取所选 JSON 文件，或文件格式无效。' : 'The selected file could not be read as JSON.')
    })
    return () => { active = false; modal.close() }
  }, [path, zh])

  useAndroidBackHandler(true, () => { if (!importing) onClose() })

  const importConfig = async () => {
    setImporting(true)
    setError('')
    try {
      const result = await window.aritsia.security?.importSafeConfig(path)
      if (result && !result.canceled) {
        if (result.settings) useAppStore.setState({ settings: result.settings })
        showToast(zh ? `已导入 ${result.importedProviders ?? 0} 个供应商模板` : `Imported ${result.importedProviders ?? 0} provider templates`)
        onClose()
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setImporting(false)
    }
  }

  return (
    <dialog
      ref={element}
      onCancel={(event) => { event.preventDefault(); if (!importing) onClose() }}
      aria-labelledby="opened-json-title"
      className="m-auto w-[min(92vw,40rem)] max-h-[75dvh] rounded-2xl border border-ag-border bg-ag-elevated p-4 text-ag-text backdrop:bg-black/50"
    >
      <h2 id="opened-json-title" className="mb-3 text-base font-medium">{zh ? '打开 JSON' : 'Open JSON'}</h2>
      {error && <div role="alert" className="mb-3 text-sm text-red-400">{error}</div>}
      {document && (
        <pre className="mb-3 max-h-[42dvh] overflow-auto rounded-lg bg-ag-bg p-3 text-xs whitespace-pre-wrap break-all">{document.text}</pre>
      )}
      {!document && !error && <p role="status" className="mb-3 text-sm">{zh ? '正在读取…' : 'Reading file…'}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" disabled={importing} onClick={onClose} className="min-h-11 rounded-lg border border-ag-border px-3 text-sm">
          {zh ? '关闭' : 'Close'}
        </button>
        {document?.canImport && (
          <button type="button" disabled={importing} onClick={() => void importConfig()} className="min-h-11 rounded-lg bg-ag-accent px-3 text-sm font-medium text-ag-bg">
            {zh ? '导入配置模板' : 'Import Config Template'}
          </button>
        )}
      </div>
    </dialog>
  )
}
