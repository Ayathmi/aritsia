import React, { useLayoutEffect, useMemo, useRef } from 'react'
import DOMPurify from 'dompurify'
import 'katex/dist/katex.min.css'
import type { Locale } from '@shared/types'
import { markdownCodeSource, renderFullMarkdownToHtml } from '@shared/markdown'
import { useAppStore } from '../../store/useAppStore'
import { captureChatContentPng, copyChatImage } from '../../utils/chat-content-image'

const DOMPURIFY_CONFIG = {
  USE_PROFILES: { html: true, mathMl: true, svg: true },
  ADD_TAGS: ['button', 'semantics', 'annotation', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'msqrt', 'mroot', 'mtext', 'mspace', 'mtable', 'mtr', 'mtd', 'mstyle', 'mpadded', 'mover', 'munder', 'munderover'],
  ADD_ATTR: ['data-copy-code', 'target', 'rel', 'aria-hidden', 'focusable', 'xmlns', 'encoding', 'mathvariant', 'stretchy', 'fence', 'separator', 'lspace', 'rspace', 'linethickness', 'columnalign', 'rowspacing', 'columnspacing'],
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'base', 'meta', 'link', 'style'],
  FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'srcdoc'],
  ALLOW_UNKNOWN_PROTOCOLS: false
}

interface MarkdownRendererProps {
  text: string
  streaming?: boolean
  variant?: 'reply' | 'reasoning' | 'attachment'
  locale?: Locale
  onContextMenu?: (e: React.MouseEvent) => void
}

function richContentText(target: HTMLElement): string {
  if (target.matches('.ag-table-wrap')) {
    return Array.from(target.querySelectorAll('tr'), (row) =>
      Array.from(row.querySelectorAll('th, td'), (cell) =>
        (cell.textContent || '').replace(/\s+/g, ' ').trim()
      ).join('\t')
    ).join('\n')
  }
  return target.querySelector('annotation')?.textContent || target.textContent || ''
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  text,
  streaming = false,
  variant = 'reply',
  locale = 'zh_CN',
  onContextMenu
}) => {
  const root = useRef<HTMLDivElement>(null)
  const workspaceId = useAppStore((s) => s.activeWorkspaceId)
  const showToast = useAppStore((s) => s.showToast)
  const zh = locale === 'zh_CN'
  const html = useMemo(
    () => DOMPurify.sanitize(renderFullMarkdownToHtml(text, { streaming, locale, localPreview: variant === 'attachment' }), DOMPURIFY_CONFIG),
    [text, streaming, locale, variant]
  )

  useLayoutEffect(() => {
    if (streaming || !root.current) return
    const controls: HTMLElement[] = []
    const targets = root.current.querySelectorAll<HTMLElement>(
      '.ag-code-block, .ag-table-wrap, .ag-math-block, .katex, img'
    )
    for (const target of targets) {
      if (target.matches('.katex') && target.closest('.ag-math-block')) continue
      const codeHeader = target.querySelector('.ag-code-header')
      const actions = document.createElement('span')
      actions.className = 'ag-rich-actions'
      const addAction = (label: string, perform: () => Promise<void>) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'ag-code-copy md-button md-compact'
        button.textContent = label
        button.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          button.disabled = true
          void perform().catch(() => {
            showToast(zh ? '操作失败，无法读取或保存该内容' : 'Could not read or save this content')
          }).finally(() => {
            button.disabled = false
          })
        })
        actions.append(button)
      }
      if (!codeHeader) {
        addAction(zh ? '复制' : 'Copy', async () => {
          if (target instanceof HTMLImageElement) await copyChatImage(await captureChatContentPng(target))
          else await navigator.clipboard.writeText(richContentText(target))
          showToast(zh ? '已复制' : 'Copied')
        })
      }
      addAction(zh ? '导出 PNG' : 'Export PNG', async () => {
        const dataUrl = await captureChatContentPng(target)
        const result = await window.aritsia.art.exportDataUrlPng({
          workspaceId: workspaceId || '',
          dataUrl,
          suggestedName: 'chat-content.png'
        })
        if (!result.canceled) showToast(zh ? '图片已保存' : 'Image saved')
      })
      if (codeHeader) codeHeader.append(actions)
      else target.after(actions)
      controls.push(actions)
    }
    return () => controls.forEach((element) => element.remove())
  }, [html, streaming, showToast, workspaceId, zh])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    const copyBtn = target?.closest<HTMLButtonElement>('button[data-copy-code]')
    if (copyBtn) {
      e.preventDefault()
      e.stopPropagation()
      const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-copy-code]')
      const source = markdownCodeSource(text, Array.from(buttons).indexOf(copyBtn))
      if (source === undefined) {
        showToast(zh ? '无法复制代码' : 'Could not copy the code')
        return
      }
      void navigator.clipboard.writeText(source).then(
        () => showToast(zh ? '已复制代码' : 'Code copied'),
        () => showToast(zh ? '无法复制代码' : 'Could not copy the code')
      )
    }
  }

  if (!text) return null

  return (
    <div
      ref={root}
      onClick={handleClick}
      onContextMenu={onContextMenu}
      className={`ag-markdown select-text ${variant === 'reasoning' ? 'ag-markdown-reasoning' : ''}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
