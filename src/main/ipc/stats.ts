import { ipcMain } from 'electron'
import type { StatsRange } from '@shared/types'
import type { IpcServices } from './services'

export function registerStatsHandlers({ usageStore }: Pick<IpcServices, 'usageStore'>): void {
  ipcMain.handle('stats:getOverview', (_ev, range: StatsRange) => {
    return usageStore.getOverview(range)
  })
}
