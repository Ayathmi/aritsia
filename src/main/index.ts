import { app, BrowserWindow, net, protocol, shell } from 'electron'
import path from 'path'
import { pathToFileURL } from 'url'
import { StorageManager } from './storage'
import { UsageStore } from './usage-store'
import { PythonRuntimeManager } from './python-runtime'
import { McpClientManager } from './mcp-manager'
import { registerIpcHandlers } from './ipc'

// Register custom scheme for rendering local art assets (PNG/PSD previews/generated images) securely
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'aritsia-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

let mainWindow: BrowserWindow | null = null
let pythonRuntime: PythonRuntimeManager | null = null
let mcpManager: McpClientManager | null = null

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 12, y: 10 } } : {}),
    backgroundColor: '#09090b',
    show: false,
    icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.once('ready-to-show', () => {
    win.show()
  })

  win.on('maximize', () => {
    win.webContents.send('window:maximizedChanged', true)
  })
  win.on('unmaximize', () => {
    win.webContents.send('window:maximizedChanged', false)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  return win
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    // aritsia-file://local?path=<encodedAbsolutePath>
    protocol.handle('aritsia-file', (request) => {
      const urlObj = new URL(request.url)
      const filePath = urlObj.searchParams.get('path')
      if (!filePath) {
        return new Response('Missing path', { status: 400 })
      }
      const fileUrl = pathToFileURL(path.resolve(filePath)).toString()
      return net.fetch(fileUrl)
    })

    const storage = new StorageManager()
    const usageStore = new UsageStore(() => storage.getUsageFilePath())
    pythonRuntime = new PythonRuntimeManager()
    mcpManager = new McpClientManager()

    // Warm up offline Python worker asynchronously so app window opens instantaneously
    pythonRuntime.start().catch((err) => {
      console.error('[Aritsia] Python worker warmup warning:', err)
    })

    // Connect any enabled MCP servers asynchronously
    const initialSettings = storage.getSettings()
    if (initialSettings.mcpServers && initialSettings.mcpServers.length > 0) {
      mcpManager.syncServers(initialSettings.mcpServers).catch((err) => {
        console.error('[Aritsia] MCP startup sync warning:', err)
      })
    }

    registerIpcHandlers(storage, usageStore, pythonRuntime, mcpManager)
    mainWindow = createMainWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('before-quit', () => {
    mcpManager?.stopAll()
    pythonRuntime?.stop()
  })
}
