import { describe, it, expect, afterAll, vi } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import readline from 'readline'
import { createAndroidAritsiaBridge } from '../src/core/android-bridge'
import { runImageGenerationNativeWithRetry, runTextStreamNativeWithRetry } from '../src/core/android-openai'
import type { NativeEnvInfo } from '../src/core/native-protocol'
import { executeOfficeAgentTool } from '../src/core/office-tools'
import { runTextTurn, TextRequestError } from '../src/core/text-turn'
import { getChatCompletionsTools } from '../src/shared/agent-tools'

vi.mock('../src/core/android-openai', async (load) => ({
  ...await load<typeof import('../src/core/android-openai')>(),
  runImageGenerationNativeWithRetry: vi.fn(),
  runTextStreamNativeWithRetry: vi.fn()
}))

const rootDir = path.resolve(__dirname, '..')
const pythonExe =
  process.platform === 'win32'
    ? path.join(rootDir, 'python-runtime', 'python.exe')
    : path.join(rootDir, 'python-runtime', 'bin', 'python3')
const workerScript = path.join(rootDir, 'python', 'aritsia_worker.py')
const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGMMaFrFwMDAxAAGABGgAYC2ZXPWAAAAAElFTkSuQmCC', 'base64')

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

  it('checks the approved source version inside the Python worker before a queued write', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-reviewed-'))
    try {
      const source = path.join(dir, 'approved.png')
      fs.writeFileSync(source, samplePng)
      const versions = await rpc('review_file_versions', { file_paths: [source] })
      expect(versions[source]).toMatch(/^[0-9a-f]{64}$/)
      fs.appendFileSync(source, 'modified')
      await expect(rpc('copy_generated_image_to_workspace', {
        workspace_root: dir, source_path: source, target_name: 'saved.png', _approved_sources: versions
      })).rejects.toThrow('Reviewed file changed')
      expect(fs.existsSync(path.join(dir, 'saved.png'))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  const stubAndroidHost = (storageRoot: string) => {
    const env: NativeEnvInfo = {
      storageRoot: storageRoot.replaceAll('\\', '/'),
      cacheDir: path.join(storageRoot, 'cache'),
      generatedDir: path.join(storageRoot, 'generated'),
      psdLayerCacheDir: path.join(storageRoot, 'cache', 'psd_layers'),
      apiLevel: 35,
      deviceModel: 'Test Android'
    }
    const dispatch = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      const file = String(params.path)
      switch (method) {
        case 'env.getInfo':
          return env
        case 'workspace.ensureDirectory':
          expect(path.dirname(path.resolve(file))).toBe(path.join(storageRoot, 'workspaces'))
          fs.mkdirSync(file, { recursive: true })
          return true
        case 'fs.readText':
          return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
        case 'fs.delete':
          expect(path.dirname(path.resolve(file))).toBe(env.cacheDir)
          fs.rmSync(file, { force: true })
          return true
        case 'dialog.saveFile': {
          expect(params.mimeType).toBe('image/png')
          const outputPath = path.join(storageRoot, 'export.png')
          fs.copyFileSync(String(params.sourcePath), outputPath)
          return { canceled: false, outputPath }
        }
        case 'fs.writeText':
        case 'fs.appendText':
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, String(params.content), { flag: method === 'fs.appendText' ? 'a' : 'w' })
          return true
        case 'service.setRunningTasks':
          return true
        case 'python.call':
          try {
            const result = await rpc(String(params.method), params.params as Record<string, unknown>)
            return { ok: true, result }
          } catch (error) {
            return { ok: false, error: (error as Error).message }
          }
        default:
          throw new Error(`Unexpected Android call: ${method}`)
      }
    }
    const host: Pick<Window, 'AritsiaNative' | '__aritsiaNativeResolve'> = {
      AritsiaNative: {
        invoke(id, method, json) {
          void dispatch(method, JSON.parse(json)).then(
            (value) => host.__aritsiaNativeResolve?.(id, true, JSON.stringify(value)),
            (error) => host.__aritsiaNativeResolve?.(id, false, JSON.stringify({ error: error.message }))
          )
        }
      }
    }
    vi.stubGlobal('window', host)
    return createAndroidAritsiaBridge()
  }

  it('saves only the processed Android PNG and surfaces provenance failures', async () => {
    const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-android-png-'))
    try {
      fs.writeFileSync(path.join(storageRoot, 'config.json'), JSON.stringify({ embedAiProvenanceMetadata: true }))
      const bridge = stubAndroidHost(storageRoot)
      const imagePath = path.join(storageRoot, 'source.png')
      const outputPath = path.join(storageRoot, 'export.png')
      const exportPng = () => bridge.art.exportPng({ workspaceId: 'ws', imagePath, model: 'Test model' })
      fs.writeFileSync(imagePath, 'invalid image')
      await expect(exportPng()).rejects.toThrow(/cannot identify image file/i)
      expect(fs.existsSync(outputPath)).toBe(false)

      fs.writeFileSync(imagePath, samplePng)
      await expect(exportPng()).resolves.toEqual({ canceled: false, outputPath })
      expect(fs.readFileSync(outputPath).includes('AI-Generated')).toBe(true)
      expect(fs.readFileSync(imagePath)).toEqual(samplePng)
      expect(fs.readdirSync(path.join(storageRoot, 'cache'))).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      fs.rmSync(storageRoot, { recursive: true, force: true })
    }
  })

  it('materializes Android default and user-created workspaces before returning them', async () => {
    const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-android-workspaces-'))
    try {
      const bridge = stubAndroidHost(storageRoot)
      const [first, second] = await Promise.all([bridge.workspace.list(), bridge.workspace.list()])
      expect(first).toEqual(second)
      expect(fs.statSync(first[0].primaryFolder).isDirectory()).toBe(true)

      const customDir = path.join(storageRoot, 'workspaces', '美术工作区')
      const custom = await bridge.workspace.create({ name: '美术工作区', primaryFolder: customDir, folders: [customDir] })
      expect(fs.statSync(customDir).isDirectory()).toBe(true)
      const importedDir = path.join(storageRoot, 'workspaces', 'Imported')
      fs.mkdirSync(importedDir)
      const original = path.join(importedDir, 'keep.txt')
      fs.writeFileSync(original, 'original')
      await bridge.workspace.update(custom.id, { primaryFolder: importedDir, folders: [importedDir] })
      expect(fs.readFileSync(original, 'utf8')).toBe('original')
    } finally {
      vi.unstubAllGlobals()
      fs.rmSync(storageRoot, { recursive: true, force: true })
    }
  })

  it('repairs an Android workspace and runs Auto Generate Office copy, edit and export without prompts', async () => {
    const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-android-office-'))
    try {
      const workspaceRoot = path.join(storageRoot, 'workspaces', 'default').replaceAll('\\', '/')
      const workspace = {
        id: 'ws_legacy', name: 'Android Art Studio', folders: [workspaceRoot],
        primaryFolder: workspaceRoot, createdAt: 1, updatedAt: 1
      }
      fs.writeFileSync(path.join(storageRoot, 'workspaces.json'), JSON.stringify([workspace]))
      fs.writeFileSync(path.join(storageRoot, 'config.json'), JSON.stringify({
        enableOfficeTools: true, enableSystemNotifications: false, locale: 'en_US',
        dryRunHighRiskTools: true, twoPhaseWorkspaceWrites: true
      }))
      const { docx } = await rpc<{ docx: string }>('create_sample_office_docs', {
        output_dir: path.join(storageRoot, 'imports')
      })
      const original = fs.readFileSync(docx)
      await expect(rpc('copy_office_working_document', {
        workspace_root: workspaceRoot, source_path: docx
      })).rejects.toThrow(/^An existing workspace directory is required\.$/)

      const bridge = stubAndroidHost(storageRoot)
      expect(await bridge.workspace.list()).toEqual([workspace])
      expect(fs.existsSync(workspaceRoot)).toBe(false)
      const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
      const prompts: string[] = []
      bridge.openai.onTextEvent((event) => {
        const ask = event.type === 'ask_prompt' ? event.ask : undefined
        if (ask) {
          prompts.push(ask.question)
          queueMicrotask(() => void bridge.agent.answerAsk({ askId: ask.askId, answer: '', skipped: true }))
        }
      })
      vi.mocked(runTextStreamNativeWithRetry).mockImplementationOnce(async ({ executeTool }) => {
        if (!executeTool) throw new Error('Office tools were not available')
        const copy = await executeTool('copy', 'copy_office_document', JSON.stringify({ attachment_id: 'doc' }))
        expect(copy).toMatchObject({ ok: true, payload: { workingCopyId: expect.any(String) } })
        const edit = await executeTool('edit', 'edit_office_document', JSON.stringify({
          working_copy_id: copy.payload.workingCopyId,
          operations: [{ action: 'append_paragraph', text: 'Edited from Android' }]
        }))
        expect(edit.ok).toBe(true)
        const exported = await executeTool('export', 'export_office_document', JSON.stringify({
          working_copy_id: copy.payload.workingCopyId, output_name: 'Edited.docx'
        }))
        expect(exported.payload).toMatchObject({ ok: true, relativePath: 'Edited.docx' })
        expect(exported.payload.savedToDevice).toBeUndefined()
        expect(exported.payload.deviceSaveError).toBeUndefined()
        const edited = await rpc('inspect_office_doc', {
          file_path: path.join(workspaceRoot, String(exported.payload.relativePath)), render_preview: false
        })
        expect(JSON.stringify(edited)).toContain('Edited from Android')
        return {
          text: 'Done', reasoning: '', inlineImages: [],
          usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, totalTokens: 2 }
        }
      })
      expect(await bridge.openai.sendText({
        requestId: 'request', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
        model: 'test-model', controlMode: 'auto_generate',
        history: [{
          id: 'message', role: 'user', mode: 'text', createdAt: 1, content: 'Edit the attachment',
          attachments: [{
            id: 'doc', kind: 'office', name: path.basename(docx), mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            path: docx, sourcePath: docx
          }]
        }]
      })).toEqual({ ok: true })
      expect(prompts).toEqual([])
      expect(fs.readFileSync(docx)).toEqual(original)
    } finally {
      vi.unstubAllGlobals()
      fs.rmSync(storageRoot, { recursive: true, force: true })
    }
  })

  it('copies a newly generated image and reuses the workspace file for image and Office edits on Android', async () => {
    const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-android-image-workflow-'))
    const storageRoot = path.join(fixtureRoot, 'android-data')
    try {
      const backingDir = path.join(fixtureRoot, 'data')
      fs.mkdirSync(backingDir)
      // Exercise a workspace path alias even when the host temp directory is canonical.
      fs.symlinkSync(backingDir, storageRoot, process.platform === 'win32' ? 'junction' : 'dir')
      fs.writeFileSync(path.join(storageRoot, 'config.json'), JSON.stringify({
        enableOfficeTools: true, enableSystemNotifications: false,
        dryRunHighRiskTools: false, twoPhaseWorkspaceWrites: false
      }))
      const bridge = stubAndroidHost(storageRoot)
      const [workspace] = await bridge.workspace.list()
      const session = await bridge.session.create({ workspaceId: workspace.id, kind: 'chat' })
      const generatedPath = path.join(storageRoot, 'generated', 'original.png')
      const savedPath = path.join(workspace.primaryFolder, 'poster.png')
      fs.mkdirSync(path.dirname(generatedPath), { recursive: true })
      fs.writeFileSync(generatedPath, samplePng)
      const generateImage = vi.mocked(runImageGenerationNativeWithRetry)
      generateImage
        .mockResolvedValueOnce([{ id: 'img_poster', path: generatedPath }])
        .mockResolvedValueOnce([{ id: 'img_revised', path: generatedPath }])
      vi.mocked(runTextStreamNativeWithRetry).mockImplementationOnce(async ({ executeTool }) => {
        if (!executeTool) throw new Error('Agent tools were not available')
        const call = async (tool: string, args: Record<string, unknown>) => {
          const result = await executeTool(tool, tool, JSON.stringify(args))
          if (!result.ok) throw new Error(`${tool}: ${result.payload.error || result.summary}`)
          return result.payload
        }
        const generated = await call('generate_image', { prompt: 'A game poster' })
        expect(generated.images).toEqual([expect.objectContaining({ image_id: 'img_poster' })])
        const copy = await call('copy_generated_image_to_workspace', { image_id: 'img_poster', output_name: 'poster' })
        expect(copy.relativePath).toBe('poster.png')
        expect(fs.readFileSync(savedPath)).toEqual(samplePng)

        for (const format of ['docx', 'pptx']) {
          const doc = await call('create_office_document', { format })
          const operations = format === 'docx'
            ? [{ action: 'insert_image', workspace_image: copy.relativePath }]
            : [{ action: 'append_slide', layout: 7 }, {
                action: 'add_image', slide: 1, image_id: 'img_poster', left_pt: 12, top_pt: 12, width_pt: 120
              }]
          await call('edit_office_document', { working_copy_id: doc.workingCopyId, operations })
          const officeBytes = fs.readFileSync(path.join(workspace.primaryFolder, String(doc.relativePath)))
          expect(officeBytes.includes(`${format === 'docx' ? 'word' : 'ppt'}/media/image1.png`)).toBe(true)
        }
        const revised = await call('generate_image', { prompt: 'Change the palette', workspace_image_files: [copy.relativePath] })
        expect(revised.images).toEqual([expect.objectContaining({ image_id: 'img_revised' })])
        return {
          text: 'Done', reasoning: '', inlineImages: [],
          usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, totalTokens: 2 }
        }
      })
      expect(await bridge.openai.sendText({
        requestId: 'request', sessionId: session.id, workspaceId: workspace.id, itemId: 'reply',
        model: 'test-text-model', imageModel: 'test-image-model', controlMode: 'auto_generate',
        history: [{ id: 'request-message', role: 'user', mode: 'text', createdAt: 1, content: 'Generate a poster' }]
      })).toEqual({ ok: true })
      const editAttachments = generateImage.mock.lastCall?.[0].params.attachments
      expect(editAttachments?.map(({ path: filePath, mimeType }) => ({
        path: fs.realpathSync.native(filePath), mimeType
      }))).toEqual([{ path: fs.realpathSync.native(savedPath), mimeType: 'image/png' }])
      expect(fs.readFileSync(generatedPath)).toEqual(samplePng)
    } finally {
      vi.unstubAllGlobals()
      fs.rmSync(fixtureRoot, { recursive: true, force: true })
    }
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

  it('parses and renders stitched screenshots of Office documents (docx, xlsx, pptx)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-office-test-'))
    try {
      const samples = await rpc<{ docx: string; xlsx: string; pptx: string }>(
        'create_sample_office_docs',
        { output_dir: tmpDir }
      )
      expect(fs.existsSync(samples.docx)).toBe(true)
      expect(fs.existsSync(samples.xlsx)).toBe(true)
      expect(fs.existsSync(samples.pptx)).toBe(true)

      // 1. Inspect Word, Excel, PowerPoint
      const docInfo = await rpc<{
        category: string
        format: string
        summaryText: string
        previewPath: string
        word: { paragraphs: Array<{ text: string }>; tables: unknown[] }
      }>('inspect_office_doc', {
        file_path: samples.docx,
        thumb_dir: path.join(tmpDir, 'thumbs'),
        render_preview: true
      })
      expect(docInfo.category).toBe('word')
      expect(docInfo.format).toBe('docx')
      expect(docInfo.summaryText).toContain('Aritsia')
      expect(docInfo.word.paragraphs.length).toBeGreaterThanOrEqual(2)
      expect(docInfo.previewPath && fs.existsSync(docInfo.previewPath)).toBe(true)

      const xlsInfo = await rpc<{
        category: string
        excel: {
          sheets: Array<{
            name: string
            rows: string[][]
            styledRows?: Array<Array<{ v: string; bg?: string; bold?: boolean }>>
            merges?: Array<{ r1: number; c1: number; r2: number; c2: number }>
            colWidths?: number[]
          }>
        }
      }>('inspect_office_doc', {
        file_path: samples.xlsx,
        thumb_dir: path.join(tmpDir, 'thumbs')
      })
      expect(xlsInfo.category).toBe('excel')
      expect(xlsInfo.excel.sheets[0].name).toBe('Assets')
      expect(xlsInfo.excel.sheets[0].rows[2][1]).toBe('Hero_Idle')
      expect(xlsInfo.excel.sheets[0].merges).toContainEqual({ r1: 0, c1: 0, r2: 0, c2: 3 })
      expect(xlsInfo.excel.sheets[0].styledRows?.[0][0].bold).toBe(true)
      expect(xlsInfo.excel.sheets[0].styledRows?.[0][0].bg?.toLowerCase()).toBe('#2563eb')
      expect((xlsInfo.excel.sheets[0].colWidths?.length || 0)).toBeGreaterThanOrEqual(4)

      const pptInfo = await rpc<{
        category: string
        powerpoint: {
          slides: Array<{ title: string; notes: string }>
          slideWidthEmu?: number
          slideHeightEmu?: number
        }
      }>('inspect_office_doc', {
        file_path: samples.pptx,
        thumb_dir: path.join(tmpDir, 'thumbs')
      })
      expect(pptInfo.category).toBe('powerpoint')
      expect(pptInfo.powerpoint.slides[0].title).toContain('Aritsia')
      expect(pptInfo.powerpoint.slideWidthEmu || 0).toBeGreaterThan(10_000_000)
      expect(pptInfo.powerpoint.slideHeightEmu || 0).toBeGreaterThan(5_000_000)

      // 2. Render high-fidelity scene-graph paginated screenshots + stitched long screenshot PNG
      for (const file of [samples.docx, samples.xlsx, samples.pptx]) {
        const rendered = await rpc<{
          pages: Array<{ path: string; width: number; height: number }>
          longScreenshotPath: string
          longWidth: number
          longHeight: number
        }>('render_office_screenshots', {
          file_path: file,
          output_dir: path.join(tmpDir, 'renders'),
          include_long_screenshot: true
        })
        expect(rendered.pages.length).toBeGreaterThanOrEqual(1)
        expect(fs.existsSync(rendered.pages[0].path)).toBe(true)
        expect(rendered.pages[0].width).toBeGreaterThan(200)
        expect(rendered.longScreenshotPath && fs.existsSync(rendered.longScreenshotPath)).toBe(true)
        expect(rendered.longHeight).toBeGreaterThan(200)
      }

      // Editing a caller-supplied source path is unavailable.
      await expect(
        rpc('edit_office_doc', {
          file_path: samples.docx,
          edits: {}
        })
      ).rejects.toThrow(/Unknown method/i)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('keeps legacy inspection and conversion in sync without changing the original', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-legacy-read-'))
    try {
      const source = path.join(tmpDir, 'Draft.DOC')
      const text = 'Hero roster\nInitial design'
      fs.writeFileSync(source, text)
      const original = await rpc('inspect_office_doc', { file_path: source, render_preview: false })
      expect(original).toMatchObject({ category: 'word', legacy: true, summaryText: text, previewPath: null })
      const copy = await rpc<{ relativePath: string }>('copy_office_working_document', {
        workspace_root: tmpDir, source_path: source, convert_legacy: true
      })
      expect(copy).toMatchObject({ format: 'docx', convertedFrom: 'doc' })
      const converted = path.join(tmpDir, copy.relativePath)
      expect(await rpc('inspect_office_doc', { file_path: converted }))
        .toMatchObject({ legacy: false, summaryText: text })
      expect(await rpc('render_office_screenshots', {
        file_path: converted, output_dir: tmpDir, max_pages: 1, include_long_screenshot: false
      })).toMatchObject({
        category: 'word', pages: [{ index: 0, width: 1080 }], longScreenshotPath: null, longWidth: 0, longHeight: 0
      })
      expect(fs.readFileSync(source, 'utf8')).toBe(text)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('edits and exports workspace copies of DOCX, XLSX, PPTX and PDF without touching originals', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-office-edits-'))
    try {
      const workspace = fs.mkdtempSync(path.join(tmpDir, 'workspace-'))
      const samples = await rpc<{ docx: string; xlsx: string; pptx: string }>(
        'create_sample_office_docs', { output_dir: tmpDir }
      )
      const pdf = path.join(tmpDir, 'sample.pdf')
      const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>'
      ]
      let rawPdf = '%PDF-1.4\n'
      const offsets = objects.map((object, index) => {
        const offset = Buffer.byteLength(rawPdf)
        rawPdf += `${index + 1} 0 obj\n${object}\nendobj\n`
        return offset
      })
      const xref = Buffer.byteLength(rawPdf)
      rawPdf += `xref\n0 4\n0000000000 65535 f \n${offsets
        .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
      rawPdf += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
      fs.writeFileSync(pdf, rawPdf)

      const edits = [
        {
          source: samples.docx,
          format: 'docx',
          operations: [{ action: 'append_paragraph', text: 'Aritsia Word edit' }],
          expected: 'Aritsia Word edit'
        },
        {
          source: samples.xlsx,
          format: 'xlsx',
          operations: [{ action: 'set_cell', sheet: 'Assets', cell: 'B3', value: 'Aritsia Excel edit' }],
          expected: 'Aritsia Excel edit'
        },
        {
          source: samples.pptx,
          format: 'pptx',
          operations: [{ action: 'append_slide', title: 'Aritsia PowerPoint edit', text: 'New content' }],
          expected: 'Aritsia PowerPoint edit'
        },
        {
          source: pdf,
          format: 'pdf',
          operations: [
            { action: 'rotate_page', page: 1, degrees: 90 },
            { action: 'add_text_annotation', page: 1, rect: [20, 20, 180, 70], text: 'Aritsia PDF edit' }
          ],
          expected: 'Aritsia PDF edit'
        }
      ]
      for (const { source, format, operations, expected } of edits) {
        const original = fs.readFileSync(source)
        const working = await rpc<{ workingCopyId: string; relativePath: string }>(
          'copy_office_working_document', { workspace_root: workspace, source_path: source }
        )
        const params = { workspace_root: workspace, working_copy_id: working.workingCopyId }
        const workingPath = path.join(workspace, working.relativePath)
        expect(fs.readFileSync(workingPath)).toEqual(original)
        await expect(rpc('edit_office_working_document', {
          ...params, operations: [...operations, { action: 'invalid_operation' }]
        })).rejects.toThrow(/Unknown/)
        expect(fs.readFileSync(workingPath)).toEqual(original)

        await rpc('edit_office_working_document', { ...params, operations })
        expect(fs.readFileSync(source)).toEqual(original)
        const outputName = `published.${format}`
        await rpc('export_office_working_document', { ...params, output_name: outputName })
        const exported = path.join(workspace, outputName)
        expect(fs.readFileSync(exported)).toEqual(fs.readFileSync(workingPath))
        if (format === 'pdf') {
          const doc = await rpc('inspect_pdf_document', { file_path: exported })
          expect(doc.pageCount).toBe(1)
          const contents = fs.readFileSync(exported, 'utf8')
          expect(contents).toContain('/Rotate 90')
          expect(contents).toContain('/FreeText')
        } else {
          const doc = await rpc('inspect_office_doc', { file_path: exported, render_preview: false })
          expect(JSON.stringify(doc)).toContain(expected)
        }
        await expect(rpc('export_office_working_document', { ...params, output_name: outputName }))
          .rejects.toThrow(/already exists/)
        await expect(rpc('export_office_working_document', { ...params, output_name: `../escaped.${format}` }))
          .rejects.toThrow(/filename/)
        await expect(rpc('edit_office_working_document', { ...params, workspace_root: tmpDir, operations }))
          .rejects.toThrow(/does not exist/)
      }
      await expect(rpc('edit_office_working_document', {
        workspace_root: workspace, working_copy_id: samples.docx, operations: edits[0].operations
      })).rejects.toThrow(/identifier/)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('creates a workbook and edits native XLSX ranges, formulas, styles, validation, tables and charts', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-xlsx-agent-'))
    try {
      const working = await rpc<{ workingCopyId: string; relativePath: string }>(
        'create_office_working_document', { workspace_root: workspace, file_format: 'xlsx', name: 'Assets' }
      )
      const params = { workspace_root: workspace, working_copy_id: working.workingCopyId }
      const file = path.join(workspace, working.relativePath)
      const sheet = 'Assets'
      await rpc('edit_office_working_document', {
        ...params,
        operations: [
          { action: 'rename_sheet', sheet: 'Sheet', name: sheet },
          { action: 'set_range', sheet, range: 'A1:C4', values: [
            ['Asset', 'Count', 'Cost'], ['Sword', 2, 5], ['Shield', 3, 7], ['Potion', 1, 2]
          ] },
          { action: 'fill_formula', sheet, range: 'D2:D4', formula: '=B2*C2' },
          { action: 'format_range', sheet, range: 'D2:D4', style: { number_format: '0.00', font: { bold: true } } },
          { action: 'set_cell_comment', sheet, cell: 'B2', text: 'Confirmed by art' },
          { action: 'add_table', sheet, name: 'AssetTable', range: 'A1:C4' },
          { action: 'add_validation', sheet, range: 'E2:E4', kind: 'list', choices: ['Draft', 'Approved'] },
          { action: 'add_conditional_format', sheet, range: 'D2:D4', kind: 'color_scale' },
          { action: 'add_chart', sheet, kind: 'column', range: 'B1:B4', categories: 'A2:A4', target: 'G2', header: true },
          { action: 'define_name', sheet, range: 'D2:D4', name: 'AssetCosts' },
          { action: 'set_view', sheet, freeze_panes: 'B2', show_grid_lines: false }
        ]
      })
      const cells = await rpc<{ rows: Array<Array<{ value: unknown }>>; next_offset: number }>('read_office_structure', {
        file_path: file, selector: { sheet, range: 'B2:D4', include_styles: true, include_comments: true }, limit: 1
      })
      expect(cells).toMatchObject({
        next_offset: 1,
        rows: [[{ value: 2, comment: 'Confirmed by art' }, { value: 5 }, { value: '=B2*C2', number_format: '0.00', bold: true }]]
      })
      expect(await rpc('read_office_structure', { file_path: file, selector: { kind: 'sheet', sheet } }))
        .toMatchObject({ charts: 1, freeze_panes: 'B2', features: expect.arrayContaining([
          { kind: 'table', value: { name: 'AssetTable', range: 'A1:C4' } },
          { kind: 'validation', value: { range: 'E2:E4', kind: 'list', operator: null } },
          { kind: 'conditional_format', value: 'D2:D4' }
        ]) })
      expect(await rpc('read_office_structure', { file_path: file, selector: { kind: 'names' } }))
        .toMatchObject({ names: [{ name: 'AssetCosts', reference: "'Assets'!$D$2:$D$4" }] })
      const before = fs.readFileSync(file)
      await expect(rpc('edit_office_working_document', {
        ...params,
        operations: [
          { action: 'set_cell', sheet, cell: 'A2', value: 'Should roll back' },
          { action: 'set_formula', sheet, cell: 'D2', formula: '=WEBSERVICE("https://example.test")' }
        ]
      })).rejects.toThrow(/local workbook/)
      expect(fs.readFileSync(file)).toEqual(before)
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('keeps workbook references in sync when inserting rows, renaming sheets, and copying formulas', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-xlsx-refs-'))
    try {
      const working = await rpc<{ workingCopyId: string; relativePath: string }>(
        'create_office_working_document', { workspace_root: workspace, file_format: 'xlsx' }
      )
      const file = path.join(workspace, working.relativePath)
      await rpc('edit_office_working_document', {
        workspace_root: workspace,
        working_copy_id: working.workingCopyId,
        operations: [
          { action: 'set_range', sheet: 'Sheet', range: 'A1:A3', values: [[1], [2], [3]] },
          { action: 'set_formula', sheet: 'Sheet', cell: 'B1', formula: '=SUM($A$1:$A$3)' },
          { action: 'add_sheet', sheet: 'Summary' },
          { action: 'set_formula', sheet: 'Summary', cell: 'A1', formula: '=Sheet!A2' },
          { action: 'insert_rows', sheet: 'Sheet', index: 2, count: 1 },
          { action: 'rename_sheet', sheet: 'Sheet', name: 'Asset Data' },
          { action: 'copy_range', sheet: 'Asset Data', range: 'B1', target: 'C1' },
          { action: 'copy_range', sheet: 'Asset Data', range: 'A3', target: 'A4', overwrite: true },
          { action: 'set_cell', sheet: 'Summary', cell: 'A2', value: '=this is literal text' }
        ]
      })
      expect(await rpc('read_office_structure', {
        file_path: file, selector: { sheet: 'Summary', range: 'A1:A2' }
      })).toMatchObject({ rows: [[{ value: "='Asset Data'!A3", type: 'f' }], [{ value: '=this is literal text', type: 's' }]] })
      expect(await rpc('read_office_structure', {
        file_path: file, selector: { sheet: 'Asset Data', range: 'B1:C1' }
      })).toMatchObject({ rows: [[{ value: '=SUM($A$1:$A$4)' }, { value: '=SUM($A$1:$A$4)' }]] })
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('continues a real DOCX edit after a retried connection and more than ten tool rounds', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-office-multi-turn-'))
    try {
      const context = {
        workspaceRoot: workspace, history: [], callPython: rpc, outputDir: workspace,
        saveToDevice: async () => false,
        renderPdf: async () => { throw new Error('Unexpected PDF operation') }
      }
      let round = 0
      let retries = 0
      const toolCount = 12
      const mockResponse = (message: object, finishReason: string) =>
        JSON.stringify({ choices: [{ message, finish_reason: finishReason }] })
      const reply = await runTextTurn({
        protocol: 'chat_completions', model: 'offline-office-model',
        requestId: 'request', sessionId: 'session', itemId: 'reply',
        initialInput: [{ role: 'user', content: 'Create and edit a twelve-paragraph document.' }],
        tools: getChatCompletionsTools('auto_generate', { enableOfficeTools: true }),
        requestFields: {}, signal: new AbortController().signal, emit: () => {},
        executeTool: (_, name, args) => executeOfficeAgentTool(name, JSON.parse(args), context),
        request: async (body) => {
          const messages = body.messages as Array<{ role: string; content: string }>
          if (round === 6 && retries++ === 0) throw new TextRequestError(0, 'Simulated disconnect')
          const current = round++
          if (current > toolCount) {
            return mockResponse({ role: 'assistant', content: 'All twelve paragraphs are saved.' }, 'stop')
          }
          const workingCopyId = current > 0
            ? JSON.parse(messages.find((message) => message.role === 'tool')!.content).workingCopyId
            : undefined
          const action = current === 0
            ? { name: 'create_office_document', arguments: JSON.stringify({ format: 'docx', name: 'Storyboard' }) }
            : {
                name: 'edit_office_document',
                arguments: JSON.stringify({
                  working_copy_id: workingCopyId,
                  operations: [{ action: 'append_paragraph', text: `Panel ${current}` }]
                })
              }
          return mockResponse({
            role: 'assistant', content: null, tool_calls: [{ id: `tool_${current}`, type: 'function', function: action }]
          }, 'tool_calls')
        }
      })
      expect(reply.text).toBe('All twelve paragraphs are saved.')
      const workRoot = path.join(workspace, 'Aritsia Office')
      const [id] = fs.readdirSync(workRoot)
      expect(fs.readdirSync(workRoot)).toHaveLength(1)
      const document = await rpc<{ items: Array<{ text: string }> }>('read_office_structure', {
        file_path: path.join(workRoot, id, 'Storyboard.docx'), selector: { kind: 'paragraphs' }
      })
      expect(document.items.map(({ text }) => text)).toEqual(
        Array.from({ length: toolCount }, (_, index) => `Panel ${index + 1}`)
      )
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('E01 & F01/F02/F03/F07/S15: PSD golden regression (ICC, lazy thumb, precise merge, backup restore), Outpaint, WebP GIF & AI Provenance PNG', async () => {
    const crypto = await import('crypto')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-golden-test-'))
    try {
      const psdPath = path.join(tmpDir, 'hero.psd')
      const backupDir = path.join(tmpDir, 'psd_backups')
      const thumbDir = path.join(tmpDir, 'thumbs')
      await rpc('create_sample_psd', { output_path: psdPath, width: 128, height: 128 })
      const origHash = crypto.createHash('sha256').update(fs.readFileSync(psdPath)).digest('hex')

      // 1. Inspect PSD metadata + lazy layer thumb
      const info = await rpc<{
        width: number
        mtimeMs: number
        layers: Array<{ id: string; name: string }>
      }>('inspect_psd', { psd_path: psdPath, thumb_dir: thumbDir, lazy_preview: true })
      expect(info.width).toBe(128)
      expect(info.mtimeMs).toBeGreaterThan(0)
      expect(info.layers.length).toBe(2)

      const layerThumb = await rpc<{ previewPath: string; width: number }>('render_psd_layer_thumb', {
        psd_path: psdPath,
        layer_id: info.layers[0].id,
        thumb_dir: thumbDir,
        max_size: 96
      })
      expect(fs.existsSync(layerThumb.previewPath)).toBe(true)

      // 2. Precise overwrite merge with blend_mode, clipping, template naming & timestamped backup
      const mergeRes = await rpc<{
        outputPath: string
        layerName: string
        backupPath: string
      }>('merge_image_into_psd', {
        source_psd_path: psdPath,
        image_path: layerThumb.previewPath,
        target_psd_path: psdPath,
        mode: 'overwrite',
        layer_name: 'Fallback',
        name_template: 'AI_{角色}_{部位}_{日期}',
        role_name: 'Hero',
        part_name: 'Hair',
        target_layer_id: info.layers[0].id,
        insert_position: 'above_layer',
        blend_mode: 'multiply',
        clipping: true,
        backup_dir: backupDir,
        backup_retention: 3
      })
      expect(mergeRes.layerName).toMatch(/^AI_Hero_Hair_\d{8}$/)
      expect(mergeRes.backupPath && fs.existsSync(mergeRes.backupPath)).toBe(true)

      const backups = await rpc<Array<{ path: string }>>('list_psd_backups', {
        source_psd_path: psdPath,
        backup_dir: backupDir
      })
      expect(backups.length).toBeGreaterThanOrEqual(1)

      // Restore backup -> byte-for-byte SHA-256 matches original PSD!
      await rpc('restore_psd_backup', {
        backup_path: backups[0].path,
        target_psd_path: psdPath,
        backup_dir: backupDir
      })
      const restoredHash = crypto.createHash('sha256').update(fs.readFileSync(psdPath)).digest('hex')
      expect(restoredHash).toBe(origHash)

      // 3. F03: Outpaint canvas + mask preparation
      const outpaint = await rpc<{
        canvasPath: string
        inpaintMaskPath: string
        width: number
        height: number
      }>('prepare_outpaint_canvas', {
        source_image_path: layerThumb.previewPath,
        pad_left: 32,
        pad_top: 16,
        pad_right: 32,
        pad_bottom: 16,
        output_dir: path.join(tmpDir, 'outpaint')
      })
      expect(fs.existsSync(outpaint.canvasPath)).toBe(true)
      expect(fs.existsSync(outpaint.inpaintMaskPath)).toBe(true)
      expect(outpaint.width).toBeGreaterThan(64)

      // 4. F07: Animated WebP reassembly + Continuity check
      const webpOut = path.join(tmpDir, 'anim.webp')
      const reassembled = await rpc<{ outputPath: string; format: string; frameCount: number }>(
        'reassemble_gif',
        {
          frame_paths: [layerThumb.previewPath, outpaint.canvasPath],
          durations: [100, 100],
          output_path: webpOut,
          output_format: 'webp'
        }
      )
      expect(fs.existsSync(reassembled.outputPath)).toBe(true)
      expect(reassembled.format).toBe('webp')

      const continuity = await rpc<{ frameCount: number; averageDiff: number }>(
        'analyze_gif_continuity',
        { frame_paths: [layerThumb.previewPath, layerThumb.previewPath] }
      )
      expect(continuity.frameCount).toBe(2)
      expect(continuity.averageDiff).toBe(0)

      // 5. S15: AI Provenance PNG tEXt metadata + watermark
      const provOut = path.join(tmpDir, 'provenance.png')
      const provRes = await rpc<{ outputPath: string; metadataEmbedded: boolean }>(
        'apply_ai_provenance_png',
        {
          source_path: layerThumb.previewPath,
          output_path: provOut,
          model: 'gpt-image-1',
          prompt_summary: 'cyberpunk portrait',
          add_watermark: true
        }
      )
      expect(provRes.metadataEmbedded).toBe(true)
      const pngBytes = fs.readFileSync(provOut)
      expect(pngBytes.includes(Buffer.from('AI-Generated'))).toBe(true)
      expect(pngBytes.includes(Buffer.from('Aritsia'))).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('S12: rejects synthetic ZIP bomb passed as .docx office archive', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-zipbomb-test-'))
    try {
      const bombPath = path.join(tmpDir, 'bomb.docx')
      // Use bundled Python zipfile to craft a tiny 40KB zip that expands to >160MB of zeros (ratio > 1000x)
      const { execFileSync } = await import('child_process')
      execFileSync(pythonExe, [
        '-c',
        `import zipfile; z = zipfile.ZipFile(r"${bombPath}", "w", compression=zipfile.ZIP_DEFLATED); z.writestr("word/document.xml", b"0" * (160 * 1024 * 1024)); z.close()`
      ])
      await expect(
        rpc('inspect_office_doc', { file_path: bombPath, thumb_dir: tmpDir })
      ).rejects.toThrow(/Archive rejected|compression ratio|exceeds safety limit/i)
      const output = path.join(tmpDir, 'screens')
      await expect(
        rpc('render_office_screenshots', { file_path: bombPath, output_dir: output })
      ).rejects.toThrow(/Archive rejected|compression ratio|exceeds safety limit/i)
      expect(fs.existsSync(output)).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('preserves PSD recovery points during rapid overwrites, restoration and failed writes', async () => {
    const { execFileSync } = await import('node:child_process')
    execFileSync(pythonExe, ['-B', path.join(rootDir, 'tests', 'test_psd_backups.py')], {
      env: { ...process.env, PYTHONUTF8: '1' }, stdio: 'pipe', timeout: 20_000
    })
  })
})
