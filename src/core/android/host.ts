import type { AritsiaBridge } from '@shared/bridge-types'
import type { PythonRuntimeStatus } from '@shared/types'
import { guessOfficeMimeType, isMarkdownFile, isOfficeDocFile } from '@shared/models'
import { guessImageMimeType } from '../path-utils'
import { invokeNative, onNativeEvent } from '../native-protocol'

type AndroidHost = Pick<AritsiaBridge,
  'platform' | 'getPathForFile' | 'toFileUrl' | 'window' | 'python' | 'dialog' | 'mcp' | 'shell'>

export function createHost(): AndroidHost {
  // The WebView can finish loading before React mounts the notification listener.
  type Navigate = Parameters<AndroidHost['window']['onTrayNavigate']>[0]
  const navigationListeners = new Set<Navigate>()
  let pendingNavigation: Parameters<Navigate>[0] | undefined
  onNativeEvent<Parameters<Navigate>[0]>('native:navigate', (target) => {
    if (!navigationListeners.size) pendingNavigation = target
    else for (const listener of navigationListeners) listener(target)
  })
  const sharedFileListeners = new Set<(paths: string[]) => void>()
  const pendingSharedFiles: string[] = []
  onNativeEvent<string[]>('native:sharedFiles', paths => {
    if (!sharedFileListeners.size) pendingSharedFiles.push(...paths)
    else for (const listener of sharedFileListeners) listener(paths)
  })
  const openedJsonListeners = new Set<(paths: string[]) => void>()
  let pendingOpenedJson: string[] = []
  const receiveOpenedJson = async () => {
    const paths = await invokeNative<string[]>('intent.takeOpenedJson').catch(() => [])
    pendingOpenedJson.push(...paths)
    if (pendingOpenedJson.length > 0 && openedJsonListeners.size > 0) {
      const batch = pendingOpenedJson
      pendingOpenedJson = []
      for (const listener of openedJsonListeners) listener(batch)
    }
  }
  onNativeEvent('native:openedJsonReady', () => void receiveOpenedJson())

  return {
    platform: 'android',
    getPathForFile: (_file: File): string => '',
    toFileUrl: (absPath, variant) => {
      if (!absPath) return ''
      if (absPath.startsWith('http://') || absPath.startsWith('https://') || absPath.startsWith('data:')) {
        return absPath
      }
      return `https://appassets.androidplatform.net/local-file?path=${encodeURIComponent(absPath)}${variant === 'thumbnail' ? '&thumbnail=1' : ''}`
    },

    window: {
      minimize: async () => {},
      maximizeToggle: async () => true,
      isMaximized: async () => true,
      close: async () => {},
      onMaximizedChanged: () => () => {},
      onTrayNavigate: (cb) => {
        navigationListeners.add(cb)
        if (pendingNavigation) {
          const target = pendingNavigation
          pendingNavigation = undefined
          cb(target)
        }
        return () => navigationListeners.delete(cb)
      },
      onSharedFiles: (cb) => {
        sharedFileListeners.add(cb)
        if (pendingSharedFiles.length) cb(pendingSharedFiles.splice(0))
        return () => sharedFileListeners.delete(cb)
      },
      onOpenJson: (cb) => {
        openedJsonListeners.add(cb)
        void receiveOpenedJson()
        return () => openedJsonListeners.delete(cb)
      }
    },

    python: {
      status: async (): Promise<PythonRuntimeStatus> => {
        try {
          return await invokeNative<PythonRuntimeStatus>('python.status')
        } catch (err) {
          return {
            ready: false,
            pythonPath: 'Chaquopy (Android)',
            error: err instanceof Error ? err.message : String(err)
          }
        }
      }
    },

    dialog: {
      pickImages: () => invokeNative<string[]>('dialog.pickImages'),
      pickFolders: async () => {
        const res = await invokeNative<string[]>('dialog.pickFolder')
        return Array.isArray(res) ? res : []
      },
      pickArtFiles: async () => {
        const res = await invokeNative<string[]>('dialog.pickFiles', {
          multi: true,
          mimeTypes: [
            'image/*',
            'text/markdown',
            'text/x-markdown',
            'application/markdown',
            'application/x-markdown',
            'text/plain',
            'application/octet-stream',
            'image/vnd.adobe.photoshop',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation'
          ]
        })
        return Array.isArray(res) ? res : []
      },
      pickPsdFile: async () => {
        const res = await invokeNative<string[]>('dialog.pickFiles', {
          multi: false,
          mimeTypes: ['application/octet-stream', 'image/vnd.adobe.photoshop', '*/*']
        })
        return Array.isArray(res) && res[0] ? res[0] : null
      },
      pickMcpbFile: async () => null
    },

    mcp: {
      importMcpb: async () => {
        throw new Error('Local .mcpb stdio packages are desktop-only')
      },
      listStates: async () => [],
      testServer: async (cfg) => ({
        serverId: cfg.id,
        connected: false,
        tools: [],
        error: 'Local stdio MCP is desktop-only'
      }),
      syncServers: async () => [],
      detectShells: async () => ['sh']
    },

    shell: {
      revealPath: async (targetPath: string) => {
        if (!targetPath) return
        await invokeNative('shell.shareFile', {
          filePath: targetPath,
          mimeType: isMarkdownFile(targetPath) ? 'text/markdown' : isOfficeDocFile(targetPath)
            ? guessOfficeMimeType(targetPath)
            : guessImageMimeType(targetPath)
        })
      }
    }
  }
}
