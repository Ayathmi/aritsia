import { describe, it, expect, afterAll } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import readline from 'readline'

const rootDir = path.resolve(__dirname, '..')
const pythonExe =
  process.platform === 'win32'
    ? path.join(rootDir, 'python-runtime', 'python.exe')
    : path.join(rootDir, 'python-runtime', 'bin', 'python3')
const workerScript = path.join(rootDir, 'python', 'aritsia_worker.py')

describe('Bundled offline Python JSON-RPC worker', () => {
  let proc: ChildProcessWithoutNullStreams | null = null
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let readyPromise: Promise<Record<string, unknown>>

  const ensureWorker = () => {
    if (proc) return readyPromise
    readyPromise = new Promise((resolve, reject) => {
      proc = spawn(pythonExe, ['-u', workerScript], {
        cwd: path.join(rootDir, 'python'),
        env: { ...process.env, PYTHONUTF8: '1', PYTHONPATH: path.join(rootDir, 'python') }
      })
      const rl = readline.createInterface({ input: proc.stdout })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.event === 'ready') {
          resolve(msg.info)
          return
        }
        const p = pending.get(msg.id)
        if (!p) return
        pending.delete(msg.id)
        if (msg.ok) p.resolve(msg.result)
        else p.reject(new Error(msg.error))
      })
      let stderr = ''
      proc.stderr.on('data', (d) => {
        stderr += d.toString()
      })
      proc.on('exit', (code) => {
        reject(new Error(`Python worker exited (code=${code}): ${stderr}`))
      })
      proc.on('error', reject)
    })
    return readyPromise
  }

  const rpc = async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> => {
    await ensureWorker()
    const id = `t_${Date.now()}_${Math.random()}`
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve: (v) => resolve(v as T), reject })
      proc!.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  afterAll(() => {
    proc?.kill()
  })

  it('starts offline embedded Python 3.12 with Pillow and psd-tools', async () => {
    const info = await ensureWorker()
    expect(String(info.pythonVersion)).toMatch(/^3\.12\./)
    expect(info.pillowVersion).toBeTruthy()
    expect(info.psdToolsVersion).toBeTruthy()
  })

  it('handles PSD inspect, styled/raw layer export, save-as & overwrite merge', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-py-test-'))
    try {
      const psdPath = path.join(tmpDir, 'art.psd')
      await rpc('create_sample_psd', { output_path: psdPath, width: 256, height: 256 })

      const info = await rpc<{ layers: Array<{ id: string; name: string }>; width: number }>('inspect_psd', {
        psd_path: psdPath,
        thumb_dir: path.join(tmpDir, 'thumbs')
      })
      expect(info.width).toBe(256)
      expect(info.layers.length).toBe(2)

      const exported = await rpc<Array<{ outputPath: string }>>('export_psd_layers', {
        psd_path: psdPath,
        layer_ids: [info.layers[0].id],
        output_dir: path.join(tmpDir, 'layers'),
        apply_styles: true,
        keep_canvas_size: true
      })
      expect(exported.length).toBe(1)
      expect(fs.existsSync(exported[0].outputPath)).toBe(true)

      const mergedCopy = path.join(tmpDir, 'art_merged.psd')
      await rpc('merge_image_into_psd', {
        source_psd_path: psdPath,
        image_path: exported[0].outputPath,
        target_psd_path: mergedCopy,
        mode: 'save_as',
        layer_name: 'AI Gen Copy'
      })
      const afterCopy = await rpc<{ layers: unknown[] }>('inspect_psd', { psd_path: mergedCopy })
      expect(afterCopy.layers.length).toBe(3)
      // Original untouched
      expect((await rpc<{ layers: unknown[] }>('inspect_psd', { psd_path: psdPath })).layers.length).toBe(2)

      await rpc('merge_image_into_psd', {
        source_psd_path: psdPath,
        image_path: exported[0].outputPath,
        target_psd_path: psdPath,
        mode: 'overwrite',
        layer_name: 'AI Gen Overwrite'
      })
      expect((await rpc<{ layers: unknown[] }>('inspect_psd', { psd_path: psdPath })).layers.length).toBe(3)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
