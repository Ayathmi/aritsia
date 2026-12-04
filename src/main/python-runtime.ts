import { app } from 'electron'
import { ChildProcessWithoutNullStreams, execFileSync, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import readline from 'readline'
import type { PythonRuntimeStatus } from '@shared/types'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (reason?: unknown) => void
  timer: NodeJS.Timeout
}

export class PythonRuntimeManager {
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

  private getRuntimeDir(): string {
    return path.join(this.getInstallDir(), 'python-runtime')
  }

  private getBundledArchivePath(): string {
    if (app.isPackaged) {
      return path.join(process.resourcesPath, 'python-runtime.zip')
    }
    return path.join(app.getAppPath(), 'resources', 'python-runtime.zip')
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
   * Ensures the offline bundled Python environment is extracted under <installDir>/python-runtime.
   * Never downloads anything from the network at runtime.
   */
  public ensureExtracted(): string {
    const runtimeDir = this.getRuntimeDir()
    const pythonExe = path.join(runtimeDir, 'python.exe')
    if (fs.existsSync(pythonExe)) {
      return pythonExe
    }

    const archivePath = this.getBundledArchivePath()
    if (!fs.existsSync(archivePath)) {
      throw new Error(
        `Offline Python runtime not found at ${pythonExe} and bundled archive missing at ${archivePath}`
      )
    }

    fs.mkdirSync(runtimeDir, { recursive: true })
    // Windows 10/11 includes bsdtar (tar.exe) capable of extracting zip archives offline
    execFileSync('tar.exe', ['-xf', archivePath, '-C', runtimeDir], {
      windowsHide: true,
      timeout: 120_000
    })

    if (!fs.existsSync(pythonExe)) {
      throw new Error(`Python extraction completed but python.exe not found in ${runtimeDir}`)
    }
    return pythonExe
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

        const child = spawn(pythonExe, ['-u', workerPath], {
          cwd: scriptsDir,
          windowsHide: true,
          env: {
            ...process.env,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
            PYTHONPATH: scriptsDir
          }
        })

        this.proc = child

        const startupTimer = setTimeout(() => {
          settleErr(new Error('Python worker startup timed out'))
        }, 30_000)

        const rl = readline.createInterface({ input: child.stdout })
        rl.on('line', (line) => {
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
          this.cleanupProcess(err)
          settleErr(err)
        })

        child.on('exit', (code) => {
          clearTimeout(startupTimer)
          const err = new Error(
            `Python worker exited unexpectedly (code=${code})${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`
          )
          this.cleanupProcess(err)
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
    timeoutMs = 120_000
  ): Promise<T> {
    if (!this.proc || !this.status.ready) {
      await this.start()
    }
    if (!this.proc) {
      throw new Error(this.status.error || 'Python runtime is unavailable')
    }

    const id = `py_${++this.reqCounter}_${Date.now()}`
    const payload = JSON.stringify({ id, method, params }) + '\n'

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Python method '${method}' timed out after ${timeoutMs}ms`))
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
      this.proc = null
    }
    this.status.ready = false
  }
}
