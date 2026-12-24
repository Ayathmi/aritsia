import type { AritsiaBridge } from '@shared/bridge-types'
import type { Session } from '@shared/types'
import { mergeSessionActivity } from '@shared/session-activity'
import { invokeNative } from '../native-protocol'
import { joinPath, sanitizeFsName } from '../path-utils'
import type { GetEnv } from './environment'

export function createSessions(getEnv: GetEnv, loadSettings: AritsiaBridge['settings']['get']) {
  let sessionsCache: Promise<Map<string, Session>> | undefined
  const loadSessions = () => sessionsCache ??= readSessions()
  async function readSessions(): Promise<Map<string, Session>> {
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
    return map
  }

  let writes: Promise<unknown> = Promise.resolve()
  function serialize<T>(write: () => Promise<T>) {
    const result = writes.then(write)
    writes = result.catch(() => {})
    return result
  }
  const write = async (map: Map<string, Session>, session: Session) => {
    const env = await getEnv()
    const next: Session = { ...session, updatedAt: Date.now() }
    await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'sessions', `${next.id}.json`),
      content: JSON.stringify(next)
    })
    if (!map.has(next.id)) await invokeNative('fs.writeText', {
      path: joinPath(env.storageRoot, 'sessions-index.json'),
      content: JSON.stringify([...map.keys(), next.id])
    })
    map.set(next.id, next)
    return structuredClone(next)
  }

  // The read and mutation belong in the same queue entry as the file write.
  const mutateSession = (id: string, change: (current: Session) => Session) => serialize(async () => {
    const map = await loadSessions()
    const current = map.get(id)
    if (current) return write(map, change(current))
  })
  const persistSession = (session: Session) => serialize(async () => {
    const map = await loadSessions()
    return write(map, mergeSessionActivity(map.get(session.id), session))
  })

  const session: AritsiaBridge['session'] = {
    list: async () => {
      await writes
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
    delete: (id) => serialize(async () => {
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
    })
  }

  return { session, loadSessions, mutateSession }
}

export type SessionStore = ReturnType<typeof createSessions>
