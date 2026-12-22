import { dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import { getMainWindow } from './windows'

export async function saveOfficeDocumentToDevice(source: string, name: string): Promise<boolean> {
  const options = {
    defaultPath: name,
    filters: [{ name: 'Office', extensions: [path.extname(name).slice(1)] }]
  }
  const window = getMainWindow()
  const result = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return false
  if (path.extname(result.filePath).toLowerCase() !== path.extname(name).toLowerCase()) {
    throw new Error('Choose the same file extension as the Office working copy.')
  }
  try {
    fs.copyFileSync(source, result.filePath, fs.constants.COPYFILE_EXCL)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Choose a new filename. The workspace export was kept.')
    }
    throw error
  }
  return true
}
