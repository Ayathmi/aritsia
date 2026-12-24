import { app, Notification, type Tray } from 'electron'
import path from 'node:path'
import type { NotifyTask, TaskNotice } from '../core/task-notices'

/** Windows balloons have one click target per tray, unlike native Notification. */
export function createTaskNotifier(
  getTray: () => Tray | null,
  enabled: () => boolean,
  isFocused: () => boolean,
  navigate: (notice: TaskNotice) => void,
  useBalloons = process.platform === 'win32'
): NotifyTask {
  const waiting = new Map<string, TaskNotice>()
  let active: TaskNotice | undefined
  let target: Tray | undefined
  let timeout: NodeJS.Timeout | undefined
  const visible = (notice: TaskNotice) => enabled() && (!notice.onlyWhenBackground || !isFocused())
  const advance = () => {
    if (!active) return
    clearTimeout(timeout)
    active = undefined
    setTimeout(showNext, 180).unref()
  }
  const showNext = () => {
    const tray = getTray()
    if (!tray || tray.isDestroyed() || active) return
    for (const [key, next] of waiting) {
      waiting.delete(key)
      if (!visible(next)) continue
      active = next
      timeout = setTimeout(() => {
        if (!tray.isDestroyed()) tray.removeBalloon()
        advance()
      }, 15_000)
      timeout.unref()
      tray.displayBalloon({
        title: next.title,
        content: next.body,
        iconType: next.kind === 'failed' ? 'error' : next.kind === 'approval' ? 'warning' : 'info',
        noSound: next.kind === 'progress',
        respectQuietTime: true
      })
      break
    }
  }

  return (notice) => {
    if (!visible(notice)) return
    const tray = getTray()
    if (useBalloons && tray && !tray.isDestroyed()) {
      if (tray !== target) {
        target = tray
        target.on('balloon-click', () => {
          if (active) navigate(active)
          advance()
        })
        target.on('balloon-closed', advance)
      }
      const key = JSON.stringify([notice.sessionId, notice.agentId])
      // A terminal result replaces queued progress. Never let progress displace an approval.
      if (notice.kind !== 'progress' || !waiting.has(key)) waiting.set(key, notice)
      showNext()
    } else if (Notification.isSupported()) {
      const n = new Notification({
        title: notice.title, body: notice.body, silent: notice.kind === 'progress',
        icon: path.join(app.getAppPath(), 'build', 'icon.png')
      })
      n.on('click', () => navigate(notice))
      n.show()
    }
  }
}
