import type { AritsiaBridge } from '@shared/bridge-types'
import type { Session } from '@shared/types'
import { invokeNative } from '../native-protocol'
import { joinPath, sanitizeFsName } from '../path-utils'
import type { GetEnv } from './environment'

export function createSessions(getEnv: GetEnv, loadSettings: AritsiaBridge['settings']['get']) {
  let sessionsCache: Map<string, Session> | null = null

  const loadSessions = async (): Promise<Map<string, Session>> => {
    if (sessionsCache) return sessionsCache
    const env = await getEnv()
    const raw = await invokeNative<string | null>('fs.readText', {
      path: joinPath(env.storageRoot, 'sessions-index.json')
    })
    const map = new Map<string, Session>()
    if (raw) {
      try {
        const ids = JSON.parse(raw) as string[]
        if (Array.isArray(ids)) {
          for (const id of ids) {
            const sRaw = await invokeNative<string | null>('fs.readText', {
              path: joinPath(env.storageRoot, 'sessions', `${id}.json`)
            })
            if (sRaw) {
              try {
                const sess = JSON.parse(sRaw) as Session
                if (sess?.id) map.set(sess.id, sess)
              } catch {
                // skip corrupted
              }
            }
          }
        }
      } catch {
        // ignore
      }
    }
    sessionsCache = map
    return map
  }

  const persistSession = async (session: Session): Promise<Session> => {
    const map = await loadSessions()
    const env = await getEnv()
    const next: Session = { ...session, updatedAt: Date.now() }
    map.set(next.id, next)
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'sessions', `${next.id}.json`),
      content: JSON.stringify(next)
    })
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'sessions-index.json'),
      content: JSON.stringify(Array.from(map.keys()))
    })
    return structuredClone(next)
  }

  const session: AritsiaBridge['session'] = {
    list: async () => {
      const map = await loadSessions()
      return Array.from(map.values())
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => structuredClone(s))
    },
    create: async (input) => {
      const settings = await loadSettings()
      const now = Date.now()
      const id = `sess_${now}_${Math.random().toString(36).slice(2, 6)}`
      const title =
        input.title ||
        (settings.locale === 'zh_CN' ? '新建对话' : 'New Chat')
      const sess: Session = {
        id,
        workspaceId: input.workspaceId,
        kind: input.kind,
        title,
        folderName: sanitizeFsName(title, id),
        status: 'active',
        stage: 'b',
        started: false,
        unreadDone: false,
        hasError: false,
        selectedTextProviderId: settings.defaultTextProviderId,
        selectedTextModel: settings.defaultTextModel,
        selectedImageProviderId: settings.defaultImageProviderId,
        selectedImageModel: settings.defaultImageModel,
        selectedReasoningEffort: settings.reasoningEffort ?? '',
        controlMode: settings.controlMode || 'read_only',
        subAgents: [],
        traceEvents: [],
        contextUsedTokens: 0,
        createdAt: now,
        updatedAt: now,
        items: []
      }
      return persistSession(sess)
    },
    save: persistSession,
    delete: async (id) => {
      const map = await loadSessions()
      const env = await getEnv()
      map.delete(id)
      await invokeNative('fs.delete', {
        path: joinPath(env.storageRoot, 'sessions', `${id}.json`)
      })
      await invokeNative('fs.writeText', {
        path: joinPath(env.storageRoot, 'sessions-index.json'),
        content: JSON.stringify(Array.from(map.keys()))
      })
      return true
    }
  }

  return { session, loadSessions, persistSession }
}

export type SessionStore = ReturnType<typeof createSessions>
