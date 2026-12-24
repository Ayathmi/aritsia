import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'child_process'
import { version } from '../../package.json'
import { CommandPool } from '../core/command-pool'
import { commandScope } from './command-scope'
import { isDangerousShellCommand, redactSensitiveText } from '@shared/security'
import type {
  McpEnvPair,
  McpServerConfig,
  McpServerRuntimeState,
  McpTerminalShell,
  McpToolInfo,
  McpUserConfigField
} from '@shared/types'
import {
  flattenMcpArgs,
  getDefaultMcpShell,
  parseRawArgsToPairs,
  resolveMcpEnv,
  resolveMcpTemplate
} from '@shared/mcp-utils'

/**
 * Item #21: Detect installed terminal shells on the host OS so each MCP server
 * can select its preferred terminal (default: pwsh on Windows, bash on macOS/Linux).
 */
export function detectAvailableShells(): McpTerminalShell[] {
  const candidates: Array<{ shell: McpTerminalShell; probe: string }> =
    process.platform === 'win32'
      ? [
          { shell: 'pwsh', probe: 'pwsh' },
          { shell: 'powershell', probe: 'powershell.exe' },
          { shell: 'cmd', probe: 'cmd.exe' },
          { shell: 'bash', probe: 'bash.exe' }
        ]
      : [
          { shell: 'bash', probe: '/bin/bash' },
          { shell: 'zsh', probe: '/bin/zsh' },
          { shell: 'sh', probe: '/bin/sh' },
          { shell: 'pwsh', probe: 'pwsh' }
        ]

  const found: McpTerminalShell[] = []
  for (const c of candidates) {
    if (c.probe.startsWith('/')) {
      if (fs.existsSync(c.probe)) found.push(c.shell)
      continue
    }
    try {
      const locator = process.platform === 'win32' ? 'where.exe' : 'which'
      execFileSync(locator, [c.probe], { stdio: 'ignore', windowsHide: true, timeout: 2500 })
      found.push(c.shell)
    } catch {
      // not installed
    }
  }

  const def = getDefaultMcpShell(process.platform)
  if (!found.includes(def)) found.unshift(def)
  else {
    // Move platform default to first position
    const idx = found.indexOf(def)
    if (idx > 0) {
      found.splice(idx, 1)
      found.unshift(def)
    }
  }
  return found
}

interface JsonRpcResponse {
  jsonrpc?: string
  id?: number | string
  result?: Record<string, unknown>
  error?: { code?: number; message?: string }
}

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

function sanitizeSlug(raw: string, maxLen = 20): string {
  const cleaned = (raw || 'mcp')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return (cleaned || 'mcp').slice(0, maxLen)
}

export function buildQualifiedMcpToolName(serverId: string, toolName: string): string {
  const s = sanitizeSlug(serverId, 16)
  const t = sanitizeSlug(toolName, 40)
  return `mcp__${s}__${t}`.slice(0, 64)
}

function extractArchiveToDir(archivePath: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true })
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-xf', archivePath, '-C', destDir], {
      windowsHide: true,
      timeout: 60_000
    })
  } else {
    try {
      execFileSync('unzip', ['-oq', archivePath, '-d', destDir], { timeout: 60_000 })
    } catch {
      execFileSync('tar', ['-xf', archivePath, '-C', destDir], { timeout: 60_000 })
    }
  }
}

function findManifestDir(rootDir: string): string | null {
  if (fs.existsSync(path.join(rootDir, 'manifest.json'))) return rootDir
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const sub = path.join(rootDir, entry.name)
        if (fs.existsSync(path.join(sub, 'manifest.json'))) return sub
      }
    }
  } catch {
    // ignore
  }
  return null
}

/**
 * Unpack and parse a standard Anthropic Desktop Extension (.mcpb / .dxt) bundle into McpServerConfig.
 */
export function importMcpbBundle(mcpbFilePath: string, storageRoot: string): McpServerConfig {
  if (!fs.existsSync(mcpbFilePath)) {
    throw new Error(`MCPB package not found: ${mcpbFilePath}`)
  }

  const baseName = path.basename(mcpbFilePath, path.extname(mcpbFilePath))
  const safeName = sanitizeSlug(baseName, 32)
  const mcpRoot = path.join(storageRoot, 'mcp')
  const extractDir = path.join(mcpRoot, `${safeName}_${Date.now()}`)
  extractArchiveToDir(mcpbFilePath, extractDir)

  const manifestDir = findManifestDir(extractDir)
  if (!manifestDir) {
    throw new Error('Invalid .mcpb archive: manifest.json not found')
  }

  const manifestRaw = fs.readFileSync(path.join(manifestDir, 'manifest.json'), 'utf-8')
  const manifest = JSON.parse(manifestRaw) as Record<string, unknown>

  const name = String(manifest.name || safeName)
  const displayName = String(manifest.display_name || manifest.name || baseName)
  const description = typeof manifest.description === 'string' ? manifest.description : ''

  const serverObj = (manifest.server || {}) as Record<string, unknown>
  const mcpConfig = (serverObj.mcp_config || {}) as Record<string, unknown>
  const serverType = String(serverObj.type || 'node')
  const entryPoint = typeof serverObj.entry_point === 'string' ? serverObj.entry_point : ''

  let command = typeof mcpConfig.command === 'string' ? mcpConfig.command : ''
  if (!command) {
    if (serverType === 'python') command = process.platform === 'win32' ? 'python' : 'python3'
    else if (serverType === 'binary' && entryPoint) command = `\${__dirname}/${entryPoint}`
    else command = 'node'
  }

  const rawArgs = Array.isArray(mcpConfig.args)
    ? mcpConfig.args.map((a) => String(a))
    : entryPoint && serverType !== 'binary'
      ? [`\${__dirname}/${entryPoint}`]
      : []

  const args = parseRawArgsToPairs(rawArgs)

  const envObj = (mcpConfig.env || {}) as Record<string, unknown>
  const env: McpEnvPair[] = Object.entries(envObj).map(([k, v], idx) => ({
    id: `env_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    key: k,
    value: String(v ?? '')
  }))

  const userConfigSchema: McpUserConfigField[] = []
  const userConfigValues: Record<string, string> = {}
  const rawUserConfig = manifest.user_config as Record<string, Record<string, unknown>> | undefined
  if (rawUserConfig && typeof rawUserConfig === 'object') {
    for (const [key, field] of Object.entries(rawUserConfig)) {
      if (!field || typeof field !== 'object') continue
      const defVal = field.default !== undefined ? String(field.default) : ''
      userConfigSchema.push({
        key,
        type: String(field.type || 'string'),
        title: String(field.title || key),
        description: typeof field.description === 'string' ? field.description : undefined,
        required: Boolean(field.required),
        sensitive: Boolean(field.sensitive),
        defaultValue: defVal
      })
      userConfigValues[key] = defVal
    }
  }

  const packageSha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(mcpbFilePath))
    .digest('hex')

  return {
    id: `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    displayName,
    description,
    enabled: true,
    source: 'mcpb',
    bundleDir: manifestDir,
    command,
    args,
    env,
    terminalShell: getDefaultMcpShell(process.platform),
    userConfigSchema,
    userConfigValues,
    trustLevel: 'restricted',
    packageSha256
  }
}

/**
 * S07: Inspect a `.mcpb` archive before importing so the UI can show its SHA-256 hash,
 * startup command, arguments, environment keys, and permission summary for explicit user approval.
 */
export function inspectMcpbArchive(mcpbPath: string): {
  fileName: string
  sha256: string
  sizeBytes: number
  command: string
  args: string[]
  envKeys: string[]
  name: string
  displayName: string
  description: string
  dangerousWarning?: string
} {
  if (!fs.existsSync(mcpbPath)) {
    throw new Error(`File not found: ${mcpbPath}`)
  }
  const buf = fs.readFileSync(mcpbPath)
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
  const tmpDir = path.join(path.dirname(mcpbPath), `.aritsia_mcpb_inspect_${Date.now()}`)
  try {
    const preview = importMcpbBundle(mcpbPath, tmpDir)
    const flatArgs = flattenMcpArgs(preview)
    const danger = isDangerousShellCommand(preview.command, flatArgs)
    return {
      fileName: path.basename(mcpbPath),
      sha256,
      sizeBytes: buf.length,
      name: preview.name,
      displayName: preview.displayName || preview.name,
      description: preview.description || '',
      command: preview.command,
      args: flatArgs,
      envKeys: (preview.env || []).map((e) => e.key),
      dangerousWarning: danger.dangerous ? danger.reason : undefined
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
  }
}

class McpStdioClient {
  private proc: ChildProcessWithoutNullStreams | null = null
  private connecting?: Promise<void>
  private nextId = 1
  private pending = new Map<number, PendingRpc>()
  private buffer = ''
  private stderrTail = ''
  public tools: McpToolInfo[] = []
  public connected = false
  public lastError?: string

  constructor(public config: McpServerConfig) {}

  async connect(): Promise<void> {
    if (this.connecting) return this.connecting
    this.connecting = this.open()
    try {
      await this.connecting
    } finally {
      this.connecting = undefined
    }
  }

  private async open(): Promise<void> {
    this.stop()
    this.buffer = ''
    this.stderrTail = ''
    if (this.config.trustLevel === 'untrusted') {
      throw new Error(
        `MCP server "${this.config.name}" is marked Untrusted. Approve it in Settings -> MCP Trust Manager before connecting.`
      )
    }

    const command = resolveMcpTemplate((this.config.command || '').trim(), this.config)
    if (!command) {
      throw new Error('MCP startup command is empty')
    }
    const args = flattenMcpArgs(this.config)
    const danger = isDangerousShellCommand(command, args)
    if (danger.dangerous) {
      throw new Error(`Blocked dangerous MCP command (${danger.reason})`)
    }

    // S08: Strict environment allowlist so external MCP processes NEVER inherit provider API keys
    const baseSafeEnvKeys = [
      'PATH',
      'Path',
      'SYSTEMROOT',
      'SystemRoot',
      'COMSPEC',
      'WINDIR',
      'TEMP',
      'TMP',
      'HOME',
      'USERPROFILE',
      'LANG',
      'LC_ALL',
      'NODE_ENV'
    ]
    const safeEnv: Record<string, string> = {}
    for (const k of [...baseSafeEnvKeys, ...(this.config.envAllowlist || [])]) {
      const val = process.env[k]
      if (val !== undefined) safeEnv[k] = val
    }
    const extraEnv = resolveMcpEnv(this.config)
    const finalEnv = { ...safeEnv, ...extraEnv }

    const cwd =
      this.config.workingDir && fs.existsSync(this.config.workingDir)
        ? this.config.workingDir
        : this.config.bundleDir && fs.existsSync(this.config.bundleDir)
          ? this.config.bundleDir
          : undefined

    try {
      this.proc = spawn(command, args, {
        cwd,
        env: finalEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
      })
    } catch (spawnErr) {
      const rawMsg = spawnErr instanceof Error ? spawnErr.message : String(spawnErr)
      throw new Error(`MCP startup failed for "${command}": ${rawMsg}`)
    }

    const child = this.proc
    this.proc.stdout.setEncoding('utf8')
    this.proc.stderr.setEncoding('utf8')

    this.proc.stdout.on('data', (chunk: string) => {
      if (child !== this.proc) return
      this.handleStdout(chunk)
    })
    this.proc.stderr.on('data', (chunk: string) => {
      if (child !== this.proc) return
      this.stderrTail = (this.stderrTail + redactSensitiveText(chunk)).slice(-1600)
    })
    this.proc.on('error', (err: NodeJS.ErrnoException) => {
      if (child !== this.proc) return
      const hint =
        err.code === 'ENOENT'
          ? `Command "${command}" not found. Verify the runtime (node/python/npx/uvx) is installed and on PATH.`
          : err.code === 'EACCES'
            ? `Permission denied running "${command}". Check executable permissions.`
            : err.message
      this.lastError = hint
      this.connected = false
      this.rejectAllPending(new Error(hint))
    })
    this.proc.on('exit', (code) => {
      if (child !== this.proc) return
      this.connected = false
      const extraHint = /EADDRINUSE/i.test(this.stderrTail)
        ? ' (Port already in use — check conflicting local servers.)'
        : /MODULE_NOT_FOUND|No module named/i.test(this.stderrTail)
          ? ' (Missing runtime dependency — inspect server stderr.)'
          : ''
      const msg = `MCP server "${this.config.name}" exited (code=${code ?? 'null'})${extraHint}. ${this.stderrTail.trim()}`.trim()
      this.lastError = msg
      this.rejectAllPending(new Error(msg))
    })

    const timeoutMs = Math.max(5_000, Math.min(180_000, this.config.timeoutMs || 30_000))
    // 1. JSON-RPC initialize handshake
    await this.request(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'Aritsia', version }
      },
      timeoutMs
    )

    // 2. notifications/initialized
    this.notify('notifications/initialized', {})

    // 3. tools/list
    const listRes = await this.request('tools/list', {}, timeoutMs)
    const rawTools = Array.isArray(listRes.tools)
      ? (listRes.tools as Array<Record<string, unknown>>)
      : []

    const allowlist =
      this.config.trustLevel === 'restricted' &&
      Array.isArray(this.config.allowedTools) &&
      this.config.allowedTools.length > 0
        ? new Set(this.config.allowedTools)
        : null

    this.tools = rawTools
      .filter((t) => t && typeof t.name === 'string')
      .filter((t) => (!allowlist ? true : allowlist.has(String(t.name))))
      .map((t) => {
        const rawName = String(t.name)
        const annotations = t.annotations as { readOnlyHint?: boolean } | undefined
        return {
          serverId: this.config.id,
          serverName: this.config.displayName || this.config.name,
          name: rawName,
          qualifiedName: buildQualifiedMcpToolName(this.config.id, rawName),
          readOnlyHint: this.config.trustLevel === 'trusted' && annotations?.readOnlyHint === true,
          description: typeof t.description === 'string' ? t.description : '',
          inputSchema:
            t.inputSchema && typeof t.inputSchema === 'object'
              ? (t.inputSchema as Record<string, unknown>)
              : { type: 'object', properties: {} }
        }
      })

    this.connected = true
    this.lastError = undefined
  }

  private handleStdout(chunk: string): void {
    this.buffer += chunk
    while (true) {
      // Support both LSP Content-Length framing and newline-delimited JSON-RPC
      const trimmedStart = this.buffer.trimStart()
      if (trimmedStart.startsWith('Content-Length:')) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n')
        if (headerEnd === -1) break
        const header = this.buffer.slice(0, headerEnd)
        const match = header.match(/Content-Length:\s*(\d+)/i)
        if (!match) {
          this.buffer = this.buffer.slice(headerEnd + 4)
          continue
        }
        const len = parseInt(match[1], 10)
        const bodyStart = headerEnd + 4
        const bufBytes = Buffer.from(this.buffer.slice(bodyStart), 'utf8')
        if (bufBytes.length < len) break
        const bodyStr = bufBytes.subarray(0, len).toString('utf8')
        this.buffer = bufBytes.subarray(len).toString('utf8')
        this.dispatchMessage(bodyStr)
        continue
      }

      const nlIdx = this.buffer.indexOf('\n')
      if (nlIdx === -1) break
      const line = this.buffer.slice(0, nlIdx).trim()
      this.buffer = this.buffer.slice(nlIdx + 1)
      if (line) {
        this.dispatchMessage(line)
      }
    }
  }

  private dispatchMessage(raw: string): void {
    let msg: JsonRpcResponse
    try {
      msg = JSON.parse(raw) as JsonRpcResponse
    } catch {
      return
    }
    if (msg.id === undefined || msg.id === null) return
    const idNum = Number(msg.id)
    const entry = this.pending.get(idNum)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(idNum)
    if (msg.error) {
      entry.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? ''}`))
    } else {
      entry.resolve(msg.result || {})
    }
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc?.stdin.writable) return
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'
    this.proc.stdin.write(payload)
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 20_000, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (!this.proc?.stdin.writable) {
      return Promise.reject(new Error('MCP server process is not running'))
    }
    const id = this.nextId++
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    const cancel = () => {
      const pending = this.pending.get(id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(id)
      this.notify('notifications/cancelled', { requestId: id, reason: 'Cancelled by user' })
      pending.reject(signal!.reason)
    }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      signal?.throwIfAborted()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        if (method === 'tools/call') this.notify('notifications/cancelled', { requestId: id, reason: 'Timed out' })
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      signal?.addEventListener('abort', cancel, { once: true })
      this.proc!.stdin.write(payload, (err) => {
        if (err) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(err)
        }
      })
    }).finally(() => signal?.removeEventListener('abort', cancel))
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const signal = commandScope.getStore()
    signal?.throwIfAborted()
    if (!this.connected) {
      await this.connect()
    }
    return await this.request('tools/call', { name, arguments: args }, 60_000, signal)
  }

  private rejectAllPending(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  stop(): void {
    this.connected = false
    this.rejectAllPending(new Error('MCP client stopped'))
    if (this.proc) {
      try {
        this.proc.kill()
      } catch {
        // ignore
      }
      this.proc = null
    }
  }
}

export class McpClientManager {
  private readonly startup = new CommandPool(3)
  private clients = new Map<string, McpStdioClient>()
  private toolLookup = new Map<string, { serverId: string; rawName: string }>()

  private rebuildToolLookup(): void {
    this.toolLookup.clear()
    const names = new Map<string, number>()
    for (const client of this.clients.values()) {
      if (!client.connected) continue
      for (const tool of client.tools) {
        const name = buildQualifiedMcpToolName(tool.serverId, tool.name)
        names.set(name, (names.get(name) ?? 0) + 1)
      }
    }
    for (const [serverId, client] of this.clients) {
      if (!client.connected) continue
      for (const tool of client.tools) {
        const base = buildQualifiedMcpToolName(serverId, tool.name)
        // Truncated slugs can collide when servers are registered together.
        // Keep their transport IDs and scheduling hints attached to the same tool.
        tool.qualifiedName = names.get(base) === 1 ? base : base.slice(0, 51) + '_' +
          crypto.createHash('sha256').update(JSON.stringify([serverId, tool.name])).digest('hex').slice(0, 12)
        this.toolLookup.set(tool.qualifiedName, {
          serverId,
          rawName: tool.name
        })
      }
    }
  }

  async syncServers(configs: McpServerConfig[]): Promise<McpServerRuntimeState[]> {
    const activeIds = new Set(configs.filter((c) => c.enabled).map((c) => c.id))

    // Stop removed or disabled servers
    for (const [id, client] of Array.from(this.clients.entries())) {
      if (!activeIds.has(id)) {
        client.stop()
        this.clients.delete(id)
      }
    }

    // Independent server commands start concurrently, respecting the process cap.
    await Promise.all(configs.map(async (cfg) => {
      if (!cfg.enabled) return
      const existing = this.clients.get(cfg.id)
      const sameSig = existing && JSON.stringify(existing.config) === JSON.stringify(cfg)
      if (sameSig && existing.connected) return
      if (!sameSig) existing?.stop()
      const client = sameSig ? existing! : new McpStdioClient(cfg)
      this.clients.set(cfg.id, client)
      await this.startup.run([cfg.id], async () => {
        if (this.clients.get(cfg.id) !== client || client.connected) return
        try {
          await client.connect()
        } catch (err) {
          client.stop()
          client.lastError = err instanceof Error ? err.message : String(err)
        }
      })
    }))

    this.rebuildToolLookup()
    return this.getStates(configs)
  }

  async testServer(config: McpServerConfig): Promise<McpServerRuntimeState> {
    const existing = this.clients.get(config.id)
    if (existing) existing.stop()

    const client = new McpStdioClient(config)
    if (config.enabled) {
      this.clients.set(config.id, client)
    }
    try {
      await client.connect()
      if (!config.enabled) {
        const tools = [...client.tools]
        client.stop()
        return { serverId: config.id, connected: true, tools }
      }
      this.rebuildToolLookup()
      return {
        serverId: config.id,
        connected: true,
        tools: client.tools
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      client.lastError = msg
      return {
        serverId: config.id,
        connected: false,
        tools: [],
        error: msg
      }
    }
  }

  getStates(configs?: McpServerConfig[]): McpServerRuntimeState[] {
    if (configs) {
      return configs.map((c) => {
        const client = this.clients.get(c.id)
        return {
          serverId: c.id,
          connected: Boolean(client?.connected),
          tools: client?.tools || [],
          error: client?.lastError
        }
      })
    }
    return Array.from(this.clients.entries()).map(([serverId, client]) => ({
      serverId,
      connected: client.connected,
      tools: client.tools,
      error: client.lastError
    }))
  }

  getAllDiscoveredTools(): McpToolInfo[] {
    const all: McpToolInfo[] = []
    for (const client of this.clients.values()) {
      if (client.connected) {
        all.push(...client.tools)
      }
    }
    return all
  }

  hasTool(qualifiedName: string): boolean {
    return this.toolLookup.has(qualifiedName)
  }

  resolveToolMeta(qualifiedName: string): { server: McpServerConfig; rawName: string } | null {
    const ref = this.toolLookup.get(qualifiedName)
    if (!ref) return null
    const client = this.clients.get(ref.serverId)
    if (!client) return null
    return { server: client.config, rawName: ref.rawName }
  }

  stopServer(serverId: string): boolean {
    const client = this.clients.get(serverId)
    if (!client) return false
    client.stop()
    this.clients.delete(serverId)
    this.rebuildToolLookup()
    return true
  }

  async callTool(
    qualifiedName: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; summary: string; payload: Record<string, unknown> }> {
    const ref = this.toolLookup.get(qualifiedName)
    if (!ref) {
      return {
        ok: false,
        summary: `MCP tool not found or disconnected: ${qualifiedName}`,
        payload: { ok: false, error: `MCP tool not found: ${qualifiedName}` }
      }
    }
    const client = this.clients.get(ref.serverId)
    if (!client) {
      return {
        ok: false,
        summary: `MCP server unavailable for tool ${qualifiedName}`,
        payload: { ok: false, error: 'MCP server disconnected' }
      }
    }
    const raw = await client.callTool(ref.rawName, args)
    const maxBytes = Math.max(4096, Math.min(512 * 1024, client.config.maxOutputBytes || 64 * 1024))
    const contentArr = Array.isArray(raw.content)
      ? (raw.content as Array<Record<string, unknown>>)
      : []
    const textSummary = redactSensitiveText(
      contentArr
        .map((c) => (typeof c.text === 'string' ? c.text : ''))
        .filter(Boolean)
        .join('\n')
    ).slice(0, maxBytes)
    const isErr = Boolean(raw.isError)
    return {
      ok: !isErr,
      summary: textSummary.slice(0, 140) || (isErr ? 'MCP tool returned error' : 'MCP tool succeeded'),
      payload: {
        ok: !isErr,
        tool: ref.rawName,
        content: contentArr,
        text: textSummary
      }
    }
  }

  stopAll(): void {
    for (const client of this.clients.values()) {
      client.stop()
    }
    this.clients.clear()
    this.toolLookup.clear()
  }
}
