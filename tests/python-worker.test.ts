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
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
