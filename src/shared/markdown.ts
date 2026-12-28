import { Marked } from 'marked'
import katex from 'katex'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import json from 'highlight.js/lib/languages/json'
import bash from 'highlight.js/lib/languages/bash'
import powershell from 'highlight.js/lib/languages/powershell'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import sql from 'highlight.js/lib/languages/sql'
import yaml from 'highlight.js/lib/languages/yaml'
import markdownLang from 'highlight.js/lib/languages/markdown'
import csharp from 'highlight.js/lib/languages/csharp'
import cpp from 'highlight.js/lib/languages/cpp'
import cLang from 'highlight.js/lib/languages/c'
import java from 'highlight.js/lib/languages/java'
import kotlin from 'highlight.js/lib/languages/kotlin'
import glsl from 'highlight.js/lib/languages/glsl'
import diff from 'highlight.js/lib/languages/diff'
import ini from 'highlight.js/lib/languages/ini'
import plaintext from 'highlight.js/lib/languages/plaintext'
import type { Locale } from './types'
import { sanitizeHtmlString, sanitizeUrlProtocol } from './security'

hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('js', javascript)
hljs.registerLanguage('jsx', javascript)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('ts', typescript)
hljs.registerLanguage('tsx', typescript)
hljs.registerLanguage('python', python)
hljs.registerLanguage('py', python)
hljs.registerLanguage('json', json)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('sh', bash)
hljs.registerLanguage('shell', bash)
hljs.registerLanguage('zsh', bash)
hljs.registerLanguage('powershell', powershell)
hljs.registerLanguage('ps1', powershell)
hljs.registerLanguage('pwsh', powershell)
hljs.registerLanguage('css', css)
hljs.registerLanguage('html', xml)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('svg', xml)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('yaml', yaml)
hljs.registerLanguage('yml', yaml)
hljs.registerLanguage('markdown', markdownLang)
hljs.registerLanguage('md', markdownLang)
hljs.registerLanguage('csharp', csharp)
hljs.registerLanguage('cs', csharp)
hljs.registerLanguage('cpp', cpp)
hljs.registerLanguage('c++', cpp)
hljs.registerLanguage('c', cLang)
hljs.registerLanguage('java', java)
hljs.registerLanguage('kotlin', kotlin)
hljs.registerLanguage('kt', kotlin)
hljs.registerLanguage('glsl', glsl)
hljs.registerLanguage('hlsl', glsl)
hljs.registerLanguage('shader', glsl)
hljs.registerLanguage('diff', diff)
hljs.registerLanguage('ini', ini)
hljs.registerLanguage('toml', ini)
hljs.registerLanguage('plaintext', plaintext)
hljs.registerLanguage('text', plaintext)

function escapeMarkdownHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Safely closes unclosed fenced code blocks during live token streaming so
 * partially streamed Markdown code blocks never corrupt subsequent text.
 */
function balanceStreamingFences(input: string): string {
  const lines = input.split('\n')
  let openFence: string | null = null
  for (const line of lines) {
    const m = /^(\s*)(`{3,}|~{3,})/.exec(line)
    if (m) {
      const marker = m[2]
      if (!openFence) {
        openFence = marker[0].repeat(marker.length)
      } else if (marker[0] === openFence[0] && marker.length >= openFence.length) {
        openFence = null
      }
    }
  }
  return openFence ? `${input}\n${openFence}` : input
}

/**
 * Extracts LaTeX math segments outside code blocks/spans into placeholders,
 * renders them via KaTeX, and restores them after Marked parses Markdown.
 */
function preprocessMathToPlaceholders(source: string): {
  processed: string
  placeholders: Map<string, string>
} {
  const placeholders = new Map<string, string>()
  let counter = 0

  const makeSlot = (html: string) => {
    const key = `@@ARITSIA_MATH_${counter++}@@`
    placeholders.set(key, html)
    return key
  }

  const renderMath = (expr: string, displayMode: boolean): string => {
    const trimmed = expr.trim()
    if (!trimmed) return ''
    const html = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false
    })
    return displayMode ? `<div class="ag-math-block">${html}</div>` : html
  }

  // Temporarily shield fenced code blocks and inline code spans from math parsing
  const codeShield: string[] = []
  let text = source.replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (m) => {
    const idx = codeShield.length
    codeShield.push(m)
    return `@@ARITSIA_CODE_SHIELD_${idx}@@`
  })
  text = text.replace(/`[^`\n]+`/g, (m) => {
    const idx = codeShield.length
    codeShield.push(m)
    return `@@ARITSIA_CODE_SHIELD_${idx}@@`
  })

  // 1. Display math: $$ ... $$
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => makeSlot(renderMath(expr, true)))

  // 2. Display math: \[ ... \]
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr: string) => makeSlot(renderMath(expr, true)))

  // 3. Inline math: \( ... \)
  text = text.replace(/\\\((.+?)\\\)/g, (_m, expr: string) => makeSlot(renderMath(expr, false)))

  // 4. Inline math: $ ... $ (avoids currency like "$100" and escaped "\$")
  text = text.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)(?<!\\)\$/g, (full, expr: string) => {
    if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return full
    return makeSlot(renderMath(expr, false))
  })

  // Restore shielded code blocks/spans
  text = text.replace(/@@ARITSIA_CODE_SHIELD_(\d+)@@/g, (_m, idxStr: string) => {
    return codeShield[Number(idxStr)] ?? ''
  })

  return { processed: text, placeholders }
}

function createMarkdownParser(copyLabel: string, localPreview = false): Marked {
  const parser = new Marked({
    gfm: true,
    breaks: true
  })

  parser.use({
    renderer: {
      code({ text, lang }: { text: string; lang?: string }) {
        const cleanLang = (lang || '').trim().split(/\s+/)[0].toLowerCase()
        const highlighted = cleanLang && hljs.getLanguage(cleanLang)
          ? hljs.highlight(text, { language: cleanLang, ignoreIllegals: true }).value
          : hljs.highlightAuto(text).value
        const displayLang = escapeMarkdownHtml(cleanLang || 'text')
        return `<div class="ag-code-block"><div class="ag-code-header"><span class="ag-code-lang">${displayLang}</span><button type="button" class="ag-code-copy md-button md-compact" data-copy-code="">${escapeMarkdownHtml(copyLabel)}</button></div><pre><code class="hljs language-${displayLang}">${highlighted}</code></pre></div>`
      },
      table(token) {
        let headerHtml = ''
        if (token.header && token.header.length > 0) {
          const cells = token.header
            .map((cell) => {
              const align = cell.align ? ` style="text-align:${cell.align}"` : ''
              return `<th${align}>${this.parser.parseInline(cell.tokens)}</th>`
            })
            .join('')
          headerHtml = `<thead><tr>${cells}</tr></thead>`
        }
        const bodyRows = (token.rows || [])
          .map((row) => {
            const cells = row
              .map((cell) => {
                const align = cell.align ? ` style="text-align:${cell.align}"` : ''
                return `<td${align}>${this.parser.parseInline(cell.tokens)}</td>`
              })
              .join('')
            return `<tr>${cells}</tr>`
          })
          .join('')
        return `<div class="ag-table-wrap"><table>${headerHtml}<tbody>${bodyRows}</tbody></table></div>`
      },
      link({ href, title, tokens }) {
        if (localPreview) return this.parser.parseInline(tokens)
        const safeUrl = sanitizeUrlProtocol(href || '', ['https:', 'http:', 'mailto:'])
        const safeHref = safeUrl ? escapeMarkdownHtml(safeUrl) : '#'
        const titleAttr = title ? ` title="${escapeMarkdownHtml(title)}"` : ''
        const label = this.parser.parseInline(tokens)
        return `<a href="${safeHref}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`
      },
      image({ href, title, text }) {
        if (localPreview) return `<span class="text-ag-secondary">[${escapeMarkdownHtml(text || 'Image')}]</span>`
        const safeUrl = sanitizeUrlProtocol(href || '', ['https:', 'http:'])
        if (!safeUrl) {
          return `<span class="text-xs opacity-60">[blocked image: ${escapeMarkdownHtml(text || '')}]</span>`
        }
        const titleAttr = title ? ` title="${escapeMarkdownHtml(title)}"` : ''
        return `<img src="${escapeMarkdownHtml(safeUrl)}" alt="${escapeMarkdownHtml(text || '')}"${titleAttr} loading="lazy" />`
      },
      html({ text }) {
        // Strip attributes only from raw HTML. Code examples can contain literal "onclick = …".
        return escapeMarkdownHtml(sanitizeHtmlString(text))
      }
    }
  })

  return parser
}

const parserZh = createMarkdownParser('复制')
const parserEn = createMarkdownParser('Copy')
// Prevent attachment previews from contacting linked servers, even during HTML sanitization.
const previewZh = createMarkdownParser('复制', true)
const previewEn = createMarkdownParser('Copy', true)

// Read code from the message before math substitution, highlighting and HTML
// sanitization. Resolve on click so long answers don't store a second copy in the DOM.
export function markdownCodeSource(markdown: string, index: number): string | undefined {
  let source: string | undefined
  parserEn.walkTokens(parserEn.lexer(markdown), token => {
    if (token.type === 'code' && index-- === 0) source = token.text
  })
  return markdown.includes('\r\n') ? source?.replaceAll('\n', '\r\n') : source
}

export function renderFullMarkdownToHtml(
  rawText: string,
  options?: { streaming?: boolean; locale?: Locale; localPreview?: boolean }
): string {
  if (!rawText) return ''
  const streaming = Boolean(options?.streaming)
  const locale = options?.locale ?? 'zh_CN'
  const prepared = streaming ? balanceStreamingFences(rawText) : rawText
  const { processed, placeholders } = preprocessMathToPlaceholders(prepared)
  const parser = options?.localPreview
    ? locale === 'zh_CN' ? previewZh : previewEn
    : locale === 'zh_CN' ? parserZh : parserEn
  let html = parser.parse(processed) as string
  if (placeholders.size > 0) {
    html = html.replace(/@@ARITSIA_MATH_\d+@@/g, (key) => placeholders.get(key) ?? key)
  }
  return html
}
