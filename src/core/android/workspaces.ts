import type { AritsiaBridge } from '@shared/bridge-types'
import type { Workspace, WorkspaceFileEntry } from '@shared/types'
import { invokeNative } from '../native-protocol'
import { basename, joinPath } from '../path-utils'
import type { GetEnv } from './environment'

export const ensureWorkspaceDirectories = async (folders: string[]): Promise<void> => {
  await Promise.all([...new Set(folders)].map((path) => invokeNative('workspace.ensureDirectory', { path })))
}

export function createWorkspaces(getEnv: GetEnv): AritsiaBridge['workspace'] {
  let workspacesCache: Workspace[] | null = null
  let initialWorkspaces: Promise<Workspace[]> | null = null

  const readWorkspaces = async (): Promise<Workspace[]> => {
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'workspaces.json')
    })
    if (raw) {
      try {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) return arr
      } catch {
        // ignore
      }
    }
    // Create a clean default local Art Studio workspace on first launch on Android
    const defaultDir = joinPath(env.storageRoot, 'workspaces', 'default')
    await ensureWorkspaceDirectories([defaultDir])
    const now = Date.now()
    const initial: Workspace = {
      id: `ws_default_${now}`,
      name: 'Android Art Studio',
      folders: [defaultDir],
      primaryFolder: defaultDir,
      createdAt: now,
      updatedAt: now
    }
    const workspaces = [initial]
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'workspaces.json'),
      content: JSON.stringify(workspaces, null, 2)
    })
    return workspaces
  }

  const loadWorkspaces = async (): Promise<Workspace[]> => {
    if (workspacesCache) return structuredClone(workspacesCache)
    initialWorkspaces ??= readWorkspaces()
      .then((workspaces) => {
        workspacesCache = workspaces
        return workspaces
      })
      .finally(() => { initialWorkspaces = null })
    return structuredClone(await initialWorkspaces)
  }

  const persistWorkspaces = async () => {
    const env = await getEnv()
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'workspaces.json'),
      content: JSON.stringify(workspacesCache || [], null, 2)
    })
  }

  return {
    list: loadWorkspaces,
    create: async (input) => {
      const list = await loadWorkspaces()
      const env = await getEnv()
      const now = Date.now()
      const id = `ws_${now}_${Math.random().toString(36).slice(2, 6)}`
      const fallbackDir = joinPath(env.storageRoot, 'workspaces', id)
      const primary = input.primaryFolder || input.folders?.[0] || fallbackDir
      const folders = input.folders && input.folders.length > 0 ? input.folders : [primary]
      await ensureWorkspaceDirectories([primary, ...folders])
      const ws: Workspace = {
        id,
        name: (input.name || basename(primary) || 'Workspace').trim(),
        folders,
        primaryFolder: primary,
        createdAt: now,
        updatedAt: now
      }
      workspacesCache = [ws, ...list]
      await persistWorkspaces()
      return structuredClone(ws)
    },
    update: async (id, patch) => {
      const list = await loadWorkspaces()
      const idx = list.findIndex((w) => w.id === id)
      if (idx < 0) throw new Error(`Workspace not found: ${id}`)
      const updated: Workspace = { ...list[idx], ...patch, updatedAt: Date.now() }
      if (patch.primaryFolder !== undefined || patch.folders !== undefined) {
        await ensureWorkspaceDirectories([updated.primaryFolder, ...updated.folders])
      }
      list[idx] = updated
      workspacesCache = list
      await persistWorkspaces()
      return structuredClone(updated)
    },
    delete: async (id) => {
      const list = await loadWorkspaces()
      workspacesCache = list.filter((w) => w.id !== id)
      await persistWorkspaces()
      return true
    },
    scanFiles: async (workspaceId) => {
      const list = await loadWorkspaces()
      const ws = list.find((w) => w.id === workspaceId)
      if (!ws) return []
      const out: WorkspaceFileEntry[] = []
      for (const folder of ws.folders) {
        const entries = await invokeNative<WorkspaceFileEntry[]>('fs.listArtFiles', {
          rootDir: folder,
          maxFiles: 300
        })
        out.push(...(entries || []))
      }
      return out
    }
  }
}
