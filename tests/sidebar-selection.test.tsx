import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { Sidebar } from '../src/renderer/components/Sidebar/Sidebar'

const state = {
  settings: { locale: 'zh_CN' },
  workspaces: [{ id: 'project', name: 'Game art', primaryFolder: 'art' }],
  sessions: [
    { id: 'first', workspaceId: 'project', title: 'Landscapes' },
    { id: 'second', workspaceId: 'project', title: 'Characters' }
  ],
  activeWorkspaceId: 'project',
  activeSessionId: null as string | null,
  activeTextTasks: {},
  activeImageTasks: {},
  mainView: 'workspace'
}

vi.mock('../src/renderer/store/useAppStore', () => ({
  useAppStore: (selector: (data: typeof state) => unknown) => selector(state)
}))

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['win32', 'zh_CN', '新会话'],
  ['android', 'en_US', 'New Chat']
])('only marks an open conversation as current on %s', (platform, locale, newChat) => {
  vi.stubGlobal('window', { aritsia: { platform } })
  state.settings.locale = locale
  state.activeSessionId = null
  const draft = renderToStaticMarkup(<Sidebar />)
  expect(draft).toContain(`>${newChat}<`)
  expect(draft).not.toContain('aria-current')

  for (const session of state.sessions) {
    state.activeSessionId = session.id
    const html = renderToStaticMarkup(<Sidebar />)
    const current = html.match(/<button[^>]*aria-current="page"[^>]*>[^<]*/g)
    expect(current).toHaveLength(1)
    expect(current![0]).toContain(`>${session.title}`)
  }
})
