import { dialog, ipcMain } from 'electron'
import path from 'path'
import type { GifDisassembleResult } from '@shared/types'
import type { IpcServices } from './services'
import { getMainWindow } from './windows'

export function registerGifHandlers(
  { storage, python }: Pick<IpcServices, 'storage' | 'python'>
): void {
  ipcMain.handle(
    'art:disassembleGif',
    async (
      _ev,
      payload: { workspaceId: string; sessionId: string; gifPath: string }
    ): Promise<GifDisassembleResult> => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const sess = storage.getSession(payload.sessionId)
      const baseDir =
        ws && sess ? storage.getSessionAssetsDir(ws, sess) : storage.getCacheDir()
      const outDir = path.join(baseDir, `gif_${Date.now()}`)
      return await python.call<GifDisassembleResult>('disassemble_gif', {
        gif_path: payload.gifPath,
        output_dir: outDir
      })
    }
  )

  ipcMain.handle(
    'art:reassembleGif',
    async (
      _ev,
      payload: {
        workspaceId: string
        framePaths: string[]
        durations: number[]
        loop?: number
        outputFormat?: 'gif' | 'webp'
        disposals?: number[]
        replaceMap?: Record<number, string>
      }
    ) => {
      const ws = storage.getWorkspace(payload.workspaceId)
      const win = getMainWindow()
      const fmt = payload.outputFormat === 'webp' ? 'webp' : 'gif'
      const res = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: path.join(
          ws?.primaryFolder || storage.getStorageRoot(),
          `edited_${Date.now()}.${fmt}`
        ),
        filters:
          fmt === 'webp'
            ? [{ name: 'Animated WebP (*.webp)', extensions: ['webp'] }]
            : [{ name: 'Animated GIF (*.gif)', extensions: ['gif'] }]
      })
      if (res.canceled || !res.filePath) return null
      return await python.call('reassemble_gif', {
        frame_paths: payload.framePaths,
        durations: payload.durations,
        output_path: res.filePath,
        loop: payload.loop ?? 0,
        output_format: fmt,
        disposals: payload.disposals ?? null,
        replace_map: payload.replaceMap ?? null
      })
    }
  )

  ipcMain.handle(
    'art:analyzeGifContinuity',
    async (_ev, payload: { framePaths: string[] }) => {
      return await python.call('analyze_gif_continuity', {
        frame_paths: payload.framePaths
      })
    }
  )
}
