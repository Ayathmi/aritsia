import { dialog, ipcMain, shell } from 'electron'
import { SUPPORTED_MARKDOWN_EXTENSIONS } from '@shared/models'
import fs from 'fs'
import { getMainWindow } from './windows'

export function registerDesktopHandlers(): void {
  ipcMain.handle('window:minimize', () => {
    getMainWindow()?.minimize()
  })
  ipcMain.handle('window:maximizeToggle', () => {
    const win = getMainWindow()
    if (!win) return false
    if (win.isMaximized()) {
      win.unmaximize()
      return false
    }
    win.maximize()
    return true
  })
  ipcMain.handle('window:isMaximized', () => {
    return getMainWindow()?.isMaximized() ?? false
  })
  ipcMain.handle('window:close', () => {
    getMainWindow()?.close()
  })

  ipcMain.handle('dialog:pickFolders', async (_ev, multi = true) => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: multi ? ['openDirectory', 'multiSelections'] : ['openDirectory']
    })
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('dialog:pickArtFiles', async (_ev, defaultPath?: string) => {
    const win = getMainWindow()
    const markdown = SUPPORTED_MARKDOWN_EXTENSIONS.map(ext => ext.slice(1))
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      defaultPath,
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Supported Art, Office & Markdown Files',
          extensions: [
            'psd',
            'psb',
            'png',
            'jpg',
            'jpeg',
            'bmp',
            'webp',
            'gif',
            'doc',
            'docx',
            'xls',
            'xlsx',
            'ppt',
            'pptx',
            'pdf',
            ...markdown
          ]
        },
        { name: 'Photoshop Document (*.psd, *.psb)', extensions: ['psd', 'psb'] },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif'] },
        { name: 'Office & PDF Documents', extensions: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf'] },
        { name: 'Markdown', extensions: markdown }
      ]
    })
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('dialog:pickPsdFile', async (_ev, defaultPath?: string) => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: 'Photoshop Document (*.psd, *.psb)', extensions: ['psd', 'psb'] }]
    })
    return res.canceled ? null : res.filePaths[0] || null
  })

  ipcMain.handle('dialog:pickMcpbFile', async () => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ['openFile'],
      filters: [
        { name: 'MCP Bundle (*.mcpb, *.dxt, *.zip)', extensions: ['mcpb', 'dxt', 'zip'] }
      ]
    })
    return res.canceled ? null : res.filePaths[0] || null
  })

  ipcMain.handle('shell:revealPath', (_ev, targetPath: string) => {
    if (targetPath && fs.existsSync(targetPath)) {
      shell.showItemInFolder(targetPath)
    }
  })
}
