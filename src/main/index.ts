import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  protocol,
  shell,
  Tray
} from 'electron'
import path from 'path'
import { pathToFileURL } from 'url'
import { StorageManager } from './storage'
import { UsageStore } from './usage-store'
import { PythonRuntimeManager } from './python-runtime'
import { McpClientManager } from './mcp-manager'
import { SubAgentManager, buildRunningAgentTreeItems } from './subagent-manager'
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
let tray: Tray | null = null
let isQuitting = false
let pythonRuntime: PythonRuntimeManager | null = null
let mcpManager: McpClientManager | null = null

function sendToAllWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }
}

function showAndFocusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createAppTray(storage: StorageManager, subAgentManager: SubAgentManager): () => void {
  const buildMenu = () => {
    const locale = storage.getSettings().locale || 'zh_CN'
    const isZh = locale === 'zh_CN'
    const runningTree = buildRunningAgentTreeItems(
      storage.listSessions(),
      subAgentManager.getRunningAgentIds(),
      locale
    )

    const template: Electron.MenuItemConstructorOptions[] = []

    // 1. Running Agent Tree (each Agent is its own item; child SubAgents expanded as a tree)
    if (runningTree.length > 0) {
      for (const entry of runningTree) {
        template.push({
          label: entry.label,
          click: () => {
            showAndFocusMainWindow()
            sendToAllWindows('tray:navigate', {
              kind: 'agent',
              sessionId: entry.sessionId,
              agentId: entry.agentId
            })
          }
        })
      }
    } else {
      template.push({
        label: isZh ? '暂无运行中的 Agent' : 'No running agents',
        enabled: false
      })
    }

    template.push({ type: 'separator' })

    // On Linux AppIndicator (GNOME/Ubuntu/KDE), clicking the tray opens the menu rather than firing 'click',
    // so include a Show Window item exclusively on Linux to ensure the window can always be restored.
    if (process.platform === 'linux') {
      template.push({
        label: isZh ? '显示窗口' : 'Show Window',
        click: () => {
          showAndFocusMainWindow()
        }
      })
    }

    // 2. Settings
    template.push({
      label: isZh ? '设置' : 'Settings',
      click: () => {
        showAndFocusMainWindow()
        sendToAllWindows('tray:navigate', { kind: 'settings' })
      }
    })

    // 3. Quit (no "Open/Show" item in context menu on Win/Mac — single-clicking tray icon opens window)
    template.push({
      label: isZh ? '退出' : 'Quit',
      click: () => {
        isQuitting = true
        app.quit()
      }
    })

    return Menu.buildFromTemplate(template)
  }

  const refreshMenu = () => {
    // On Windows/macOS the menu is built dynamically on right-click via popUpContextMenu(buildMenu()).
    // On Linux AppIndicator, the attached context menu must be refreshed via setContextMenu().
    if (process.platform === 'linux' && tray) {
      tray.setContextMenu(buildMenu())
    }
  }

  if (!tray) {
    const iconPath = path.join(app.getAppPath(), 'build', 'icon.png')
    let img = nativeImage.createFromPath(iconPath)
    if (!img.isEmpty()) {
      img = img.resize(
        process.platform === 'darwin' ? { width: 18, height: 18 } : { width: 16, height: 16 }
      )
    }
    tray = new Tray(img)
    tray.setToolTip('Aritsia')

    if (process.platform === 'linux') {
      tray.setContextMenu(buildMenu())
    }

    // Single-click tray icon opens/focuses the window on all platforms (no "Open" item in context menu)
    tray.on('click', () => {
      showAndFocusMainWindow()
    })
    tray.on('double-click', () => {
      showAndFocusMainWindow()
    })
    tray.on('right-click', () => {
      tray?.popUpContextMenu(buildMenu())
    })
  }

  return refreshMenu
}

function createMainWindow(storage: StorageManager): BrowserWindow {
  const isMac = process.platform === 'darwin'
  nativeTheme.themeSource = 'system'
  const getThemeBg = () => (nativeTheme.shouldUseDarkColors ? '#09090b' : '#f3f4f7')
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 12, y: 10 } } : {}),
    backgroundColor: getThemeBg(),
    show: false,
    icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  nativeTheme.on('updated', () => {
    if (!win.isDestroyed()) {
      win.setBackgroundColor(getThemeBg())
    }
  })

  win.once('ready-to-show', () => {
    win.show()
  })

  // Item #16: Hide to system tray when closing window unless quitting or disabled
  win.on('close', (e) => {
    if (!isQuitting && storage.getSettings().minimizeToTray !== false) {
      e.preventDefault()
      win.hide()
    }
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
    showAndFocusMainWindow()
  })

  app.whenReady().then(() => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.aritsia.client')
    }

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
    let refreshTrayMenu: (() => void) | null = null
    const subAgentManager = new SubAgentManager(
      storage,
      (ev) => sendToAllWindows('openai:textEvent', ev),
      () => refreshTrayMenu?.()
    )

    // Item #17: Native OS bubble notifications
    const notifyUser = (title: string, body: string, onlyWhenUnfocused = false) => {
      try {
        if (storage.getSettings().enableSystemNotifications === false) return
        if (!Notification.isSupported()) return
        if (onlyWhenUnfocused && mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) {
          return
        }
        const n = new Notification({
          title,
          body,
          icon: path.join(app.getAppPath(), 'build', 'icon.png')
        })
        n.on('click', () => showAndFocusMainWindow())
        n.show()
      } catch {
        // non-fatal on platforms without notification daemon
      }
    }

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

    registerIpcHandlers(storage, usageStore, pythonRuntime, mcpManager, subAgentManager, notifyUser)
    mainWindow = createMainWindow(storage)
    refreshTrayMenu = createAppTray(storage, subAgentManager)

    app.on('activate', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        showAndFocusMainWindow()
      } else {
        mainWindow = createMainWindow(storage)
      }
    })
  })

  app.on('window-all-closed', () => {
    // Keep alive in system tray when minimizeToTray is active
    if (isQuitting && process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('before-quit', () => {
    isQuitting = true
    tray?.destroy()
    tray = null
    mcpManager?.stopAll()
    pythonRuntime?.stop()
  })
}
