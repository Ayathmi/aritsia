import React from 'react'
import { FolderPlus, MessageSquarePlus, FolderOpen } from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { Composer } from '../Chat/Composer'

export const WorkspaceEmpty: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const workspaces = useAppStore((s) => s.workspaces)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const openWorkspaceModal = useAppStore((s) => s.openWorkspaceModal)
  const createSession = useAppStore((s) => s.createSession)

  const locale = settings?.locale ?? 'zh_CN'
  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId)

  if (!activeWs) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center p-5 sm:p-8 text-center animate-ag-fade-up">
        <h2 className="text-[19px] sm:text-[22px] font-medium text-ag-text mb-6">
          {t(locale, 'workspaceEmptyTitle')}
        </h2>
        <button
          onClick={() => openWorkspaceModal(null)}
          className="ag-primary-button px-5 py-2.5 rounded-lg font-medium text-sm flex items-center gap-2"
        >
          <FolderPlus className="w-4 h-4" />
          <span>{t(locale, 'navNewWorkspace')}</span>
        </button>
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center p-5 sm:p-8 text-center animate-ag-fade-up">
        <div className="mb-4 max-w-lg text-sm [overflow-wrap:anywhere]">
          <div className="flex items-center justify-center gap-2 text-ag-text">
            <FolderOpen className="size-4 shrink-0 text-ag-muted" />
            <span>{activeWs.name}</span>
          </div>
          <div className="mt-1 text-xs text-ag-secondary select-text">{activeWs.primaryFolder}</div>
        </div>

        <h2 className="text-[21px] sm:text-[26px] font-medium text-ag-text mb-7 tracking-tight">
          {t(locale, 'workspaceReadyTitle')}
        </h2>

        <div className="flex items-center justify-center">
          <button
            onClick={() => createSession('chat', activeWs.id)}
            className="ag-primary-button px-5 py-2.5 rounded-lg font-medium text-sm flex items-center gap-2"
          >
            <MessageSquarePlus className="w-4 h-4" />
            <span>{t(locale, 'startNewSessionBtn')}</span>
          </button>
        </div>
      </div>

      <Composer
        session={null}
        workspaceId={activeWs.id}
        primaryFolder={activeWs.primaryFolder}
      />
    </div>
  )
}
