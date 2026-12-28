import type { AritsiaBridge } from '@shared/bridge-types'
import type {
  AttachmentItem, GifDisassembleResult, ImageInspectResult, OfficeDocInfo, OfficeRenderResult, PsdInspectResult
} from '@shared/types'
import { guessOfficeMimeType, isMarkdownFile, isOfficeDocFile } from '@shared/models'
import { checkMarkdownSize, makeMarkdownAttachment } from '../markdown-file'
import { renderPdfOfficeScreenshotsAndroid } from '../android-pdf-screenshots'
import { invokeNative } from '../native-protocol'
import { officeMaxPages } from '../office-tools'
import { basename, extname, guessImageMimeType, joinPath, sanitizeFsName } from '../path-utils'
import { callPython, type GetEnv } from './environment'

export function createArt(getEnv: GetEnv, loadSettings: AritsiaBridge['settings']['get']): AritsiaBridge['art'] {
  return {
    inspectFile: async (filePath: string): Promise<AttachmentItem> => {
      const settings = await loadSettings()
      const ext = extname(filePath).toLowerCase()
      const name = basename(filePath)
      const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

      if (isMarkdownFile(filePath)) {
        const source = { path: filePath }
        checkMarkdownSize(await invokeNative<number>('fs.fileSize', source), settings.locale)
        // readText would replace malformed bytes before the shared decoder can
        // validate them and cannot distinguish UTF-16 documents.
        const binary = atob(await invokeNative<string>('fs.readBase64', source))
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        return makeMarkdownAttachment(id, name, filePath, bytes, settings.locale)
      }

      const env = await getEnv()
      if (ext === '.psd' || ext === '.psb') {
        const psdInfo = await callPython<PsdInspectResult>('inspect_psd', {
          psd_path: filePath,
          thumb_dir: env.cacheDir,
          lazy_preview: ext === '.psb'
        })
        return {
          id,
          kind: 'psd',
          name,
          path: psdInfo.previewPath || filePath,
          sourcePath: filePath,
          mimeType: 'image/vnd.adobe.photoshop',
          width: psdInfo.width,
          height: psdInfo.height,
          psdInfo,
          selectedLayerIds: [],
          psdApplyStyles: settings.applyPsdStylesByDefault
        }
      }

      if (ext === '.pdf') {
        const officeInfo: OfficeDocInfo = {
          path: filePath,
          name,
          format: 'pdf',
          category: 'pdf',
          legacy: false,
          pageCount: 1,
          summaryText: `PDF Document (${name})`,
          previewPath: null
        }
        return {
          id,
          kind: 'office',
          name,
          path: filePath,
          sourcePath: filePath,
          mimeType: 'application/pdf',
          officeInfo
        }
      }

      if (isOfficeDocFile(filePath)) {
        const officeInfo = await callPython<OfficeDocInfo>('inspect_office_doc', {
          file_path: filePath,
          thumb_dir: env.cacheDir,
          render_preview: true
        })
        return {
          id,
          kind: 'office',
          name,
          path: officeInfo.previewPath || filePath,
          sourcePath: filePath,
          mimeType: guessOfficeMimeType(filePath),
          officeInfo
        }
      }

      const imgInfo = await callPython<ImageInspectResult>('inspect_image', {
        file_path: filePath
      })
      return {
        id,
        kind: 'image',
        name,
        path: filePath,
        sourcePath: filePath,
        mimeType: guessImageMimeType(filePath),
        width: imgInfo.width,
        height: imgInfo.height,
        hasAlpha: imgInfo.hasAlpha,
        hasTransparentPixels: imgInfo.hasTransparentPixels,
        is8BitPng: imgInfo.is8BitPng,
        isAnimatedGif: imgInfo.isAnimated,
        frameCount: imgInfo.frameCount
      }
    },

    exportPsdLayers: async (payload): Promise<AttachmentItem[]> => {
      const env = await getEnv()
      const outDir = joinPath(
        env.psdLayerCacheDir,
        sanitizeFsName(payload.sessionId || 'draft', 'draft')
      )
      const exported = await callPython<
        Array<{
          layerId: string
          layerName: string
          isGroup: boolean
          applyStyles: boolean
          outputPath: string
          width: number
          height: number
        }>
      >('export_psd_layers', {
        psd_path: payload.psdPath,
        layer_ids: payload.layerIds,
        output_dir: outDir,
        apply_styles: payload.applyStyles,
        keep_canvas_size: payload.keepCanvasSize
      })
      return exported.map((e) => ({
        id: `att_psd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'psd_layer',
        name: `${e.layerName}.png`,
        path: e.outputPath,
        sourcePath: e.outputPath,
        originPsdPath: payload.psdPath,
        mimeType: 'image/png',
        width: e.width,
        height: e.height,
        hasAlpha: true,
        psdLayerId: e.layerId,
        psdLayerName: e.layerName,
        psdApplyStyles: e.applyStyles
      }))
    },

    disassembleGif: async (payload): Promise<GifDisassembleResult> => {
      const env = await getEnv()
      const outDir = joinPath(env.cacheDir, `gif_${Date.now()}`)
      return callPython<GifDisassembleResult>('disassemble_gif', {
        gif_path: payload.gifPath,
        output_dir: outDir
      })
    },

    reassembleGif: async (payload) => {
      const env = await getEnv()
      const fmt = payload.outputFormat === 'webp' ? 'webp' : 'gif'
      const tmpOut = joinPath(env.cacheDir, `edited_${Date.now()}.${fmt}`)
      const res = await callPython<{ outputPath: string; frameCount: number; format?: string }>(
        'reassemble_gif',
        {
          frame_paths: payload.framePaths,
          durations: payload.durations,
          output_path: tmpOut,
          loop: payload.loop ?? 0,
          output_format: fmt,
          disposals: payload.disposals ?? null,
          replace_map: payload.replaceMap ?? null
        }
      )
      const saved = await invokeNative<{ canceled: boolean; outputPath?: string }>(
        'dialog.saveFile',
        {
          sourcePath: res.outputPath,
          suggestedName: basename(tmpOut),
          mimeType: fmt === 'webp' ? 'image/webp' : 'image/gif'
        }
      )
      if (saved.canceled) return null
      return {
        outputPath: saved.outputPath || res.outputPath,
        frameCount: res.frameCount,
        format: res.format || fmt
      }
    },

    analyzeGifContinuity: async (payload) => {
      return callPython('analyze_gif_continuity', {
        frame_paths: payload.framePaths
      })
    },

    extractSelection: async (payload) => {
      const env = await getEnv()
      const outDir = joinPath(env.cacheDir, 'selections', sanitizeFsName(payload.sessionId, 'draft'))
      return callPython('extract_selection', {
        source_image_path: payload.sourceImagePath,
        mask_png_base64: payload.maskPngBase64,
        output_dir: outDir,
        crop_to_selection: payload.cropToSelection,
        feather_px: payload.featherPx ?? 0,
        expand_px: payload.expandPx ?? 0
      })
    },

    prepareOutpaint: async (payload) => {
      const env = await getEnv()
      const outDir = joinPath(env.cacheDir, 'selections', sanitizeFsName(payload.sessionId, 'draft'))
      return callPython('prepare_outpaint_canvas', {
        source_image_path: payload.sourceImagePath,
        pad_left: payload.padLeft,
        pad_top: payload.padTop,
        pad_right: payload.padRight,
        pad_bottom: payload.padBottom,
        output_dir: outDir
      })
    },

    renderPsdLayerThumb: async (payload) => {
      const env = await getEnv()
      return callPython('render_psd_layer_thumb', {
        psd_path: payload.psdPath,
        layer_id: payload.layerId,
        thumb_dir: env.cacheDir,
        max_size: payload.maxSize ?? 320
      })
    },

    listPsdBackups: async (payload) => {
      const env = await getEnv()
      return callPython('list_psd_backups', {
        source_psd_path: payload.sourcePsdPath,
        backup_dir: joinPath(env.cacheDir, 'psd_backups')
      })
    },

    restorePsdBackup: async (payload) => {
      const env = await getEnv()
      return callPython('restore_psd_backup', {
        backup_path: payload.backupPath,
        target_psd_path: payload.targetPsdPath,
        backup_dir: joinPath(env.cacheDir, 'psd_backups')
      })
    },

    mergeToPsd: async (payload) => {
      const env = await getEnv()
      const stem = basename(payload.sourcePsdPath).replace(/\.ps[db]$/i, '') || 'merged'
      const tmpTarget = joinPath(env.cacheDir, `${stem}_aritsia_${crypto.randomUUID()}.psd`)
      const res = await callPython<{ outputPath: string; layerName: string; backupPath?: string | null; mtimeMs?: number }>(
        'merge_image_into_psd',
        {
          source_psd_path: payload.sourcePsdPath,
          image_path: payload.imagePath,
          target_psd_path: payload.mode === 'overwrite' ? payload.sourcePsdPath : tmpTarget,
          mode: payload.mode,
          layer_name: payload.layerName,
          placement: payload.placement,
          offset_x: payload.offsetX ?? 0,
          offset_y: payload.offsetY ?? 0,
          target_width: payload.targetWidth,
          target_height: payload.targetHeight,
          opacity: payload.opacity ?? 255,
          target_group_id: payload.targetGroupId || null,
          target_layer_id: payload.targetLayerId || null,
          insert_position: payload.insertPosition || 'top',
          blend_mode: payload.blendMode || 'normal',
          clipping: Boolean(payload.clipping),
          name_template: payload.nameTemplate || null,
          role_name: payload.roleName || null,
          part_name: payload.partName || null,
          expected_mtime_ms: payload.expectedMtimeMs ?? null,
          backup_dir: joinPath(env.cacheDir, 'psd_backups'),
          backup_retention: payload.backupRetention ?? 5
        }
      )
      if (payload.mode === 'save_as') {
        const saved = await invokeNative<{ canceled: boolean; outputPath?: string }>(
          'dialog.saveFile',
          {
            sourcePath: res.outputPath,
            suggestedName: `${stem}_aritsia.psd`,
            mimeType: 'image/vnd.adobe.photoshop'
          }
        )
        if (saved.canceled) return { canceled: true }
        return {
          canceled: false,
          outputPath: saved.outputPath || res.outputPath,
          layerName: res.layerName,
          backupPath: res.backupPath,
          mtimeMs: res.mtimeMs
        }
      }
      return {
        canceled: false,
        outputPath: res.outputPath,
        layerName: res.layerName,
        backupPath: res.backupPath,
        mtimeMs: res.mtimeMs
      }
    },

    exportLayeredSvg: async ({ workspaceId, svgPath }) => {
      const dir = joinPath((await getEnv()).generatedDir, sanitizeFsName(workspaceId, 'ws'))
      const name = basename(svgPath)
      if (!/^gen_[\w-]+\.svg$/.test(name) || svgPath !== joinPath(dir, name)) {
        throw new Error('Expected a generated SVG in this workspace')
      }
      return invokeNative<{ canceled: boolean; outputPath?: string }>('dialog.saveFile', {
        sourcePath: svgPath,
        suggestedName: name,
        mimeType: 'image/svg+xml'
      })
    },

    exportPng: async (payload) => {
      const settings = await loadSettings()
      const saveImage = (sourcePath: string) =>
        invokeNative<{ canceled: boolean; outputPath?: string }>('dialog.saveFile', {
          sourcePath,
          suggestedName: payload.suggestedName || basename(payload.imagePath) || 'aritsia.png',
          mimeType: 'image/png'
        })
      if (!settings.embedAiProvenanceMetadata && !settings.watermarkExportedImages) {
        return saveImage(payload.imagePath)
      }
      const stagedPath = joinPath((await getEnv()).cacheDir, `prov_${crypto.randomUUID()}.png`)
      try {
        await callPython('apply_ai_provenance_png', {
          source_path: payload.imagePath,
          output_path: stagedPath,
          embed_metadata: Boolean(settings.embedAiProvenanceMetadata),
          model: payload.model || 'AI',
          prompt_summary: (payload.prompt || '').slice(0, 240),
          add_watermark: Boolean(settings.watermarkExportedImages),
          watermark_text: 'AI Generated · Aritsia'
        })
        return await saveImage(stagedPath)
      } finally {
        await invokeNative('fs.delete', { path: stagedPath })
      }
    },

    renderOfficeScreenshots: async (payload): Promise<OfficeRenderResult> => {
      const env = await getEnv()
      const outDir = joinPath(
        env.cacheDir,
        'office_renders',
        sanitizeFsName(payload.sessionId || 'draft', 'draft')
      )
      if (payload.filePath.toLowerCase().endsWith('.pdf')) {
        return renderPdfOfficeScreenshotsAndroid(payload.filePath, {
          outputDir: outDir,
          pageIndexes: Array.from({ length: officeMaxPages(payload.maxPages, 30) }, (_, index) => index + 1),
          longScreenshot: payload.includeLongScreenshot ?? true
        })
      }
      return callPython<OfficeRenderResult>('render_office_screenshots', {
        file_path: payload.filePath,
        output_dir: outDir,
        max_pages: payload.maxPages ?? 30,
        include_long_screenshot: payload.includeLongScreenshot ?? true
      })
    },

    shareImage: async ({ path }) => {
      await invokeNative('shell.shareFile', { filePath: path, mimeType: guessImageMimeType(path) })
    },

    copyImageDataUrl: async ({ dataUrl }) => {
      const prefix = 'data:image/png;base64,'
      if (!dataUrl.startsWith(prefix)) throw new Error('Expected a PNG image')
      await invokeNative('shell.copyPng', { base64: dataUrl.slice(prefix.length) })
    },

    exportDataUrlPng: async (payload) => {
      const env = await getEnv()
      const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
      const suggested = payload.suggestedName || `aritsia_doc_${Date.now()}.png`
      const tmpPath = joinPath(env.cacheDir, 'office_captures', `tmp_${crypto.randomUUID()}.png`)
      await invokeNative('fs.writeBase64', { path: tmpPath, base64: rawB64 })
      const saved = await invokeNative<{ canceled: boolean; outputPath?: string }>(
        'dialog.saveFile',
        {
          sourcePath: tmpPath,
          suggestedName: suggested,
          mimeType: 'image/png'
        }
      )
      return saved
    },

    stageDataUrlPng: async (payload) => {
      const env = await getEnv()
      const rawB64 = String(payload.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '')
      const safeSession = sanitizeFsName(payload.sessionId || 'draft', 'draft')
      const safeStem = sanitizeFsName(
        (payload.suggestedName || 'office_capture').replace(/\.png$/i, ''),
        'office_capture'
      )
      const outPath = joinPath(
        env.cacheDir,
        'office_captures',
        safeSession,
        `${safeStem}_${crypto.randomUUID()}.png`
      )
      await invokeNative('fs.writeBase64', { path: outPath, base64: rawB64 })
      return { path: outPath }
    }
  }
}
