import type { NetworkRecorder } from '@shared/request-audit'
import { NetworkTrace } from '../network-trace'
import type { AritsiaBridge } from '@shared/bridge-types'
import type { PythonRuntimeStatus } from '@shared/types'
import { guessOfficeMimeType, isOfficeDocFile, type ModelVendor } from '@shared/models'
import { guessImageMimeType, joinPath } from '../path-utils'
import { invokeNative, onNativeEvent } from '../native-protocol'
import type { GetEnv } from './environment'

const VENDOR_LOGO_URLS: Partial<Record<ModelVendor, string>> = {
  deepseek: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/deepseek-color.svg',
  glm: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/zhipu-color.svg',
  kimi: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/kimi-color.svg',
  minimax: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/minimax-color.svg',
  qwen: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/qwen-color.svg',
  chatgpt: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/openai.svg',
  anthropic: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/claude-color.svg',
  gemini: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/gemini-color.svg',
  step: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/stepfun-color.svg',
  doubao: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/doubao-color.svg',
  bailian: 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/alibabacloud-color.svg'
}

type AndroidHost = Pick<AritsiaBridge,
  'platform' | 'getPathForFile' | 'toFileUrl' | 'window' | 'python' | 'dialog' | 'logo' | 'mcp' | 'shell'>

export function createHost(getEnv: GetEnv, audit?: NetworkRecorder): AndroidHost {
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
    toFileUrl: (absPath: string): string => {
      if (!absPath) return ''
      if (absPath.startsWith('http://') || absPath.startsWith('https://') || absPath.startsWith('data:')) {
        return absPath
      }
      return `https://appassets.androidplatform.net/local-file?path=${encodeURIComponent(absPath)}`
    },

    window: {
      minimize: async () => {},
      maximizeToggle: async () => true,
      isMaximized: async () => true,
      close: async () => {},
      onMaximizedChanged: () => () => {},
      onTrayNavigate: (cb) =>
        onNativeEvent<
          { kind: 'settings' } | { kind: 'agent'; sessionId: string; agentId: string | null }
        >('native:navigate', cb),
      onSharedFiles: (cb) => onNativeEvent<string[]>('native:sharedFiles', cb),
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

    logo: {
      getVendorUrl: async (vendor: ModelVendor): Promise<string | null> => {
        const url = VENDOR_LOGO_URLS[vendor]
        if (!url) return null
        try {
          const env = await getEnv()
          const target = joinPath(env.cacheDir, 'logos', `${vendor}.svg`)
          const exists = await invokeNative<boolean>('fs.exists', { path: target })
          if (exists) return target
          const trace = new NetworkTrace(audit, { kind: 'download', providerName: vendor, model: '' })
          const dl = await trace.download(url, () => invokeNative<{ path: string }>('http.downloadFile', {
            requestId: `logo_${vendor}`,
            url,
            destPath: target
          }))
          return dl.path || null
        } catch {
          return null
        }
      }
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
          mimeType: isOfficeDocFile(targetPath)
            ? guessOfficeMimeType(targetPath)
            : guessImageMimeType(targetPath)
        })
      }
    }
  }
}
