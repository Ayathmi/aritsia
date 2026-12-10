import React, { useMemo } from 'react'
import DOMPurify from 'dompurify'
import 'katex/dist/katex.min.css'
import type { Locale } from '@shared/types'
import { escapeMarkdownHtml, renderFullMarkdownToHtml } from '@shared/markdown'

export { renderFullMarkdownToHtml }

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
  variant?: 'reply' | 'reasoning'
  locale?: Locale
  onContextMenu?: (e: React.MouseEvent) => void
  className?: string
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  text,
  streaming = false,
  variant = 'reply',
  locale = 'zh_CN',
  onContextMenu,
  className = ''
}) => {
  const html = useMemo(() => {
    try {
      const rendered = renderFullMarkdownToHtml(text, { streaming, locale })
      return DOMPurify.sanitize(rendered, DOMPURIFY_CONFIG) as string
    } catch {
      return escapeMarkdownHtml(text)
    }
  }, [text, streaming, locale])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    const copyBtn = target?.closest<HTMLButtonElement>('button[data-copy-code]')
    if (copyBtn) {
      e.preventDefault()
      e.stopPropagation()
      const encoded = copyBtn.getAttribute('data-copy-code') || ''
      try {
        const decoded = decodeURIComponent(encoded)
        void navigator.clipboard.writeText(decoded).then(() => {
          const prev = copyBtn.textContent
          copyBtn.textContent = locale === 'zh_CN' ? '已复制 ✓' : 'Copied ✓'
          copyBtn.classList.add('is-copied')
          setTimeout(() => {
            copyBtn.textContent = prev || (locale === 'zh_CN' ? '复制' : 'Copy')
            copyBtn.classList.remove('is-copied')
          }, 1500)
        })
      } catch {
        // ignore clipboard error
      }
    }
  }

  if (!text) return null

  return (
    <div
      onClick={handleClick}
      onContextMenu={onContextMenu}
      className={`select-text ${className}`}
    >
      <div
        className={`ag-markdown ${variant === 'reasoning' ? 'ag-markdown-reasoning' : ''}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}
