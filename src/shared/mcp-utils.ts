import type { McpArgPair, McpServerConfig, McpTerminalShell } from './types'

export function getDefaultMcpShell(platform: string = 'win32'): McpTerminalShell {
  return platform === 'win32' ? 'pwsh' : 'bash'
}

/**
 * Resolve `${__dirname}` and `${user_config.<key>}` placeholders in MCPB / custom MCP configs.
 */
export function resolveMcpTemplate(
  raw: string,
  server: Pick<McpServerConfig, 'bundleDir' | 'userConfigValues'>
): string {
  if (!raw) return ''
  let out = raw
  if (server.bundleDir) {
    out = out.replace(/\$\{__dirname\}/g, server.bundleDir)
  }
  const values = server.userConfigValues || {}
  out = out.replace(/\$\{user_config\.([a-zA-Z0-9_.-]+)\}/g, (_match, key: string) => {
    const val = values[key]
    return val !== undefined ? String(val) : ''
  })
  return out
}

/**
 * Flatten option+value argument pairs into an executable argv array with variables resolved.
 */
export function flattenMcpArgs(
  server: Pick<McpServerConfig, 'args' | 'bundleDir' | 'userConfigValues'>
): string[] {
  const out: string[] = []
  for (const pair of server.args || []) {
    const opt = resolveMcpTemplate((pair.option || '').trim(), server)
    const val = resolveMcpTemplate((pair.value || '').trim(), server)
    if (opt) out.push(opt)
    if (val) out.push(val)
  }
  return out
}

/**
 * Resolve environment variables map for spawning an MCP server.
 */
export function resolveMcpEnv(
  server: Pick<McpServerConfig, 'env' | 'bundleDir' | 'userConfigValues'>
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const pair of server.env || []) {
    const k = (pair.key || '').trim()
    if (!k) continue
    env[k] = resolveMcpTemplate(pair.value || '', server)
  }
  return env
}

/**
 * Convert a flat argv array (e.g. from MCPB manifest.json) into option/value pairs for UI editing.
 */
export function parseRawArgsToPairs(rawArgs: string[]): McpArgPair[] {
  const pairs: McpArgPair[] = []
  let i = 0
  while (i < rawArgs.length) {
    const cur = String(rawArgs[i] ?? '')
    const id = `arg_${i}_${Math.random().toString(36).slice(2, 6)}`
    if (cur.startsWith('-')) {
      const eqIdx = cur.indexOf('=')
      if (eqIdx > 0) {
        pairs.push({
          id,
          option: cur.slice(0, eqIdx),
          value: cur.slice(eqIdx + 1)
        })
        i += 1
        continue
      }
      const next = i + 1 < rawArgs.length ? String(rawArgs[i + 1] ?? '') : undefined
      if (next !== undefined && !next.startsWith('-')) {
        pairs.push({ id, option: cur, value: next })
        i += 2
        continue
      }
      pairs.push({ id, option: cur, value: '' })
      i += 1
    } else {
      pairs.push({ id, option: '', value: cur })
      i += 1
    }
  }
  return pairs
}

function quotePwshToken(token: string): string {
  if (!token) return "''"
  if (/^[A-Za-z0-9._:/\\@-]+$/.test(token)) {
    return token
  }
  return `'${token.replace(/'/g, "''")}'`
}

function quoteCmdToken(token: string): string {
  if (!token) return '""'
  if (/^[A-Za-z0-9._:/\\@-]+$/.test(token)) {
    return token
  }
  return `"${token.replace(/"/g, '\\"')}"`
}

function quotePosixToken(token: string): string {
  if (!token) return "''"
  if (/^[A-Za-z0-9._:/@-]+$/.test(token)) {
    return token
  }
  return `'${token.replace(/'/g, "'\\''")}'`
}

/**
 * Item #21: Render a live, non-editable startup command preview for the selected terminal shell
 * (pwsh / powershell / cmd / bash / zsh / sh).
 */
export function buildShellPreviewCommand(
  server: McpServerConfig,
  fallbackShell: McpTerminalShell = 'pwsh'
): string {
  const shell: McpTerminalShell = server.terminalShell || fallbackShell
  const cmd = resolveMcpTemplate((server.command || '').trim(), server)
  if (!cmd) {
    return '# (Enter a startup command to preview)'
  }

  const envMap = resolveMcpEnv(server)
  const args = flattenMcpArgs(server)

  if (shell === 'pwsh' || shell === 'powershell') {
    const lines: string[] = []
    for (const [k, v] of Object.entries(envMap)) {
      const safeKey = k.replace(/[^A-Za-z0-9_]/g, '_')
      const escapedVal = v.replace(/'/g, "''")
      lines.push(`$env:${safeKey} = '${escapedVal}'`)
    }
    const cmdPart = `& ${quotePwshToken(cmd)}`
    const argParts = args.map((a) => quotePwshToken(a))
    lines.push([cmdPart, ...argParts].join(' '))
    return lines.join('\n')
  }

  if (shell === 'cmd') {
    const lines: string[] = []
    for (const [k, v] of Object.entries(envMap)) {
      const safeKey = k.replace(/[^A-Za-z0-9_]/g, '_')
      lines.push(`set "${safeKey}=${v.replace(/"/g, '""')}"`)
    }
    lines.push([quoteCmdToken(cmd), ...args.map(quoteCmdToken)].join(' '))
    return lines.join('\n')
  }

  // bash / zsh / sh
  const lines: string[] = []
  for (const [k, v] of Object.entries(envMap)) {
    const safeKey = k.replace(/[^A-Za-z0-9_]/g, '_')
    lines.push(`export ${safeKey}=${quotePosixToken(v)}`)
  }
  lines.push([quotePosixToken(cmd), ...args.map(quotePosixToken)].join(' '))
  return lines.join('\n')
}

/** Backward-compatible alias for pwsh preview helper */
export function buildPwshPreviewCommand(server: McpServerConfig): string {
  return buildShellPreviewCommand({ ...server, terminalShell: 'pwsh' }, 'pwsh')
}
