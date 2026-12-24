import { app } from 'electron'
import { ChildProcessWithoutNullStreams, execFileSync, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import readline from 'readline'
import type { PythonRuntimeStatus } from '@shared/types'
import { CommandPool, pythonCommandResources } from '../core/command-pool'
import { commandScope } from './command-scope'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (reason?: unknown) => void
  timer: NodeJS.Timeout
}

class PythonWorker {
  private proc: ChildProcessWithoutNullStreams | null = null
  private pending = new Map<string, PendingCall>()
  private reqCounter = 0
  private readyPromise: Promise<void> | null = null
  private status: PythonRuntimeStatus = {
    ready: false,
    pythonPath: ''
  }

  private getInstallDir(): string {
    if (app.isPackaged) {
      return path.dirname(app.getPath('exe'))
    }
    return app.getAppPath()
  }

  private getRuntimeDirsToCheck(): string[] {
    const dirs: string[] = []
    if (app.isPackaged) {
      // Pre-unpacked directory inside resources (ideal for macOS .app bundles)
      dirs.push(path.join(process.resourcesPath, 'python-runtime'))
      // Alongside executable (Windows NSIS extraction target)
      dirs.push(path.join(this.getInstallDir(), 'python-runtime'))
      // Writable fallback for read-only app bundles (e.g., /Applications/Aritsia.app on macOS)
      dirs.push(path.join(app.getPath('userData'), 'python-runtime'))
    } else {
      dirs.push(path.join(app.getAppPath(), 'python-runtime'))
    }
    return dirs
  }

  private getExtractionTargetDir(): string {
    if (!app.isPackaged) {
      return path.join(app.getAppPath(), 'python-runtime')
    }
    if (process.platform === 'win32') {
      return path.join(this.getInstallDir(), 'python-runtime')
    }
    // On macOS / Linux, extract to writable userData so read-only /Applications mounts never fail
    return path.join(app.getPath('userData'), 'python-runtime')
  }

  private findPythonInDir(runtimeDir: string): string | null {
    const candidates =
      process.platform === 'win32'
        ? [path.join(runtimeDir, 'python.exe')]
        : [
            path.join(runtimeDir, 'bin', 'python3'),
            path.join(runtimeDir, 'bin', 'python'),
            path.join(runtimeDir, 'python', 'bin', 'python3'),
            path.join(runtimeDir, 'python3'),
            path.join(runtimeDir, 'python')
          ]
    for (const c of candidates) {
      if (fs.existsSync(c)) return c
    }
    return null
  }

  private getBundledArchivePaths(): string[] {
    const base = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
    if (process.platform === 'darwin') {
      return [
        path.join(base, 'python-runtime-mac.tar.gz'),
        path.join(base, 'python-runtime.tar.gz')
      ]
    }
    if (process.platform === 'linux') {
      return [
        path.join(base, 'python-runtime-linux.tar.gz'),
        path.join(base, 'python-runtime.tar.gz')
      ]
    }
    return [
      path.join(base, 'python-runtime.zip'),
      path.join(base, 'python-runtime.tar.gz')
    ]
  }

  private getWorkerScriptPath(): string {
    if (app.isPackaged) {
      return path.join(process.resourcesPath, 'python', 'aritsia_worker.py')
    }
    return path.join(app.getAppPath(), 'python', 'aritsia_worker.py')
  }

  private getPythonScriptsDir(): string {
    return path.dirname(this.getWorkerScriptPath())
  }

  /**
   * Ensures the offline bundled Python environment is ready across Windows & macOS/Linux.
   * Never downloads Python over the network at runtime.
   */
  public ensureExtracted(): string {
    const archivePath = this.getBundledArchivePaths().find((p) => fs.existsSync(p))
    let existingPython: string | null = null
    for (const dir of this.getRuntimeDirsToCheck()) {
      const found = this.findPythonInDir(dir)
      if (!found) continue
      existingPython ||= found
      const sitePackages = process.platform === 'win32'
        ? path.join(path.dirname(found), 'Lib', 'site-packages')
        : path.join(path.dirname(found), '..', 'lib', 'python3.12', 'site-packages')
      if (!app.isPackaged || !archivePath || fs.existsSync(path.join(sitePackages, 'pypdf'))) {
        return found
      }
    }

    if (archivePath) {
      const targetDir = this.getExtractionTargetDir()
      fs.mkdirSync(targetDir, { recursive: true })

      if (process.platform === 'win32') {
        execFileSync('tar.exe', ['-xf', archivePath, '-C', targetDir], {
          windowsHide: true,
          timeout: 180_000
        })
      } else if (archivePath.endsWith('.zip')) {
        try {
          execFileSync('unzip', ['-oq', archivePath, '-d', targetDir], { timeout: 180_000 })
        } catch {
          execFileSync('tar', ['-xf', archivePath, '-C', targetDir], { timeout: 180_000 })
        }
      } else {
        execFileSync('tar', ['-xzf', archivePath, '-C', targetDir], { timeout: 180_000 })
      }

      const extractedExe = this.findPythonInDir(targetDir)
      if (extractedExe) return extractedExe
    }
    if (existingPython) return existingPython

    // Fallback on macOS/Linux when running without a bundled native runtime archive
    if (process.platform !== 'win32') {
      const sysCandidates = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3']
      for (const candidate of sysCandidates) {
        if (fs.existsSync(candidate)) return candidate
      }
      return 'python3'
    }

    throw new Error(
      `Offline Python runtime not found in ${this.getRuntimeDirsToCheck().join(', ')}`
    )
  }

  public async start(): Promise<PythonRuntimeStatus> {
    if (this.proc && this.status.ready) {
      return this.status
    }
    if (this.readyPromise) {
      await this.readyPromise
      return this.status
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false
      const settleOk = () => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      const settleErr = (err: Error) => {
        if (!settled) {
          settled = true
          this.status = {
            ready: false,
            pythonPath: this.status.pythonPath,
            error: err.message
          }
          reject(err)
        }
      }

      try {
        const pythonExe = this.ensureExtracted()
        const workerPath = this.getWorkerScriptPath()
        const scriptsDir = this.getPythonScriptsDir()
        this.status.pythonPath = pythonExe

        // S10: Build a strict environment allowlist so Python Worker NEVER inherits API keys or secrets
        const safeEnvKeys = [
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
          'HOMEDRIVE',
          'HOMEPATH',
          'LOCALAPPDATA',
          'APPDATA',
          'LANG',
          'LC_ALL',
          'LC_CTYPE',
          'DISPLAY',
          'XDG_RUNTIME_DIR'
        ]
        const cleanEnv: Record<string, string> = {}
        for (const k of safeEnvKeys) {
          const val = process.env[k]
          if (val !== undefined) cleanEnv[k] = val
        }
        cleanEnv.PYTHONUTF8 = '1'
        cleanEnv.PYTHONIOENCODING = 'utf-8'
        cleanEnv.PYTHONPATH = scriptsDir
        cleanEnv.PYTHONNOUSERSITE = '1'

        const child = spawn(pythonExe, ['-u', workerPath], {
          cwd: scriptsDir,
          windowsHide: true,
          env: cleanEnv
        })

        this.proc = child

        const startupTimer = setTimeout(() => {
          settleErr(new Error('Python worker startup timed out'))
          child.kill()
        }, 30_000)

        const rl = readline.createInterface({ input: child.stdout })
        rl.on('line', (line) => {
          if (this.proc !== child) return
          const trimmed = line.trim()
          if (!trimmed) return
          let msg: Record<string, unknown>
          try {
            msg = JSON.parse(trimmed)
          } catch {
            return
          }

          if (msg.event === 'ready') {
            clearTimeout(startupTimer)
            const info = (msg.info || {}) as Record<string, string>
            this.status = {
              ready: true,
              pythonPath: pythonExe,
              pythonVersion: info.pythonVersion,
              pillowVersion: info.pillowVersion,
              psdToolsVersion: info.psdToolsVersion
            }
            settleOk()
            return
          }

          const id = String(msg.id ?? '')
          const pending = this.pending.get(id)
          if (!pending) return
          this.pending.delete(id)
          clearTimeout(pending.timer)
          if (msg.ok) {
            pending.resolve(msg.result)
          } else {
            pending.reject(new Error(String(msg.error || 'Python worker error')))
          }
        })

        let stderrBuf = ''
        child.stderr.on('data', (chunk: Buffer) => {
          stderrBuf += chunk.toString('utf-8')
          if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-4096)
        })

        child.on('error', (err) => {
          clearTimeout(startupTimer)
          if (this.proc === child) this.cleanupProcess(err)
          settleErr(err)
        })

        child.on('exit', (code) => {
          clearTimeout(startupTimer)
          const err = new Error(
            `Python worker exited unexpectedly (code=${code})${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`
          )
          if (this.proc === child) this.cleanupProcess(err)
          settleErr(err)
        })
      } catch (err) {
        settleErr(err instanceof Error ? err : new Error(String(err)))
      }
    })

    try {
      await this.readyPromise
    } finally {
      this.readyPromise = null
    }
    return this.status
  }

  private cleanupProcess(err: Error): void {
    this.proc = null
    this.status.ready = false
    this.status.error = err.message
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  public getStatus(): PythonRuntimeStatus {
    return { ...this.status }
  }

  public async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 120_000,
    signal?: AbortSignal
  ): Promise<T> {
    if (!this.proc || !this.status.ready) {
      await this.start()
    }
    signal?.throwIfAborted()
    if (!this.proc) {
      throw new Error(this.status.error || 'Python runtime is unavailable')
    }

    const id = `py_${++this.reqCounter}_${Date.now()}`
    const payload = JSON.stringify({ id, method, params }) + '\n'

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // S10: Kill hung worker on timeout so malformed files never wedge future tasks
        this.stop()
        reject(new Error(`Python method '${method}' timed out after ${timeoutMs}ms (worker recycled)`))
      }, timeoutMs)

      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer
      })

      this.proc!.stdin.write(payload, 'utf-8', (err) => {
        if (err) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(err)
        }
      })
    })
  }

  public stop(): void {
    if (this.proc) {
      try {
        this.proc.kill()
      } catch {
        // ignore
      }
      this.cleanupProcess(new Error('Python worker stopped'))
    }
    this.status.ready = false
  }
}

// A timeout only recycles the command's own process. Slots 2 and 3 start on
// demand, so a normal single-command turn pays for a single Python runtime.
export class PythonRuntimeManager {
  private readonly workers = Array.from({ length: 3 }, () => new PythonWorker())
  private readonly commands = new CommandPool(this.workers.length)

  start(): Promise<PythonRuntimeStatus> {
    return this.workers[0].start()
  }

  getStatus(): PythonRuntimeStatus {
    return this.workers[0].getStatus()
  }

  call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 120_000,
    signal = commandScope.getStore()
  ): Promise<T> {
    const keys = pythonCommandResources(method, params, (file) =>
      fs.existsSync(file) ? fs.realpathSync.native(file) : path.resolve(file)
    )
    return this.commands.run(
      keys, (slot) => this.workers[slot].call<T>(method, params, timeoutMs, signal), signal
    )
  }

  stop(): void {
    this.commands.cancelWaiting(new Error('Python runtime stopped'))
    for (const worker of this.workers) worker.stop()
  }
}
