import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'

/**
 * S11: Electron IPC Security Guard
 * Verifies every IPC invocation originates from an authorized Aritsia BrowserWindow
 * (file:// local bundle or Vite dev localhost) and validates input argument shapes.
 */
export function isAuthorizedIpcSender(event: IpcMainInvokeEvent): boolean {
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return false

    const frameUrl = event.senderFrame?.url || event.sender.getURL() || ''
    if (!frameUrl) return false

    if (frameUrl.startsWith('file://')) return true
    if (process.env.ELECTRON_RENDERER_URL && frameUrl.startsWith(process.env.ELECTRON_RENDERER_URL)) {
      return true
    }
    try {
      const parsed = new URL(frameUrl)
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      ) {
        return true
      }
    } catch {
      return false
    }
    return false
  } catch {
    return false
  }
}

export function assertAuthorizedSender(event: IpcMainInvokeEvent): void {
  if (!isAuthorizedIpcSender(event)) {
    throw new Error('Unauthorized IPC sender frame rejected.')
  }
}

export function assertNonEmptyString(val: unknown, field: string, maxLen = 65536): string {
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Invalid IPC argument: "${field}" must be a non-empty string.`)
  }
  if (val.length > maxLen) {
    throw new Error(`Invalid IPC argument: "${field}" exceeds maximum length (${maxLen}).`)
  }
  if (val.includes('\0')) {
    throw new Error(`Invalid IPC argument: "${field}" contains forbidden null byte.`)
  }
  return val
}

export function assertOptionalString(val: unknown, field: string, maxLen = 65536): string | undefined {
  if (val === undefined || val === null) return undefined
  if (typeof val !== 'string') {
    throw new Error(`Invalid IPC argument: "${field}" must be a string.`)
  }
  if (val.length > maxLen) {
    throw new Error(`Invalid IPC argument: "${field}" exceeds maximum length (${maxLen}).`)
  }
  if (val.includes('\0')) {
    throw new Error(`Invalid IPC argument: "${field}" contains forbidden null byte.`)
  }
  return val
}

export function assertPlainObject(val: unknown, field: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new Error(`Invalid IPC argument: "${field}" must be a plain object.`)
  }
  return val as Record<string, unknown>
}
