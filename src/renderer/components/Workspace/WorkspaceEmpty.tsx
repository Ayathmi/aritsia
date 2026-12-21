import React from 'react'
import { FolderPlus, FolderOpen } from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { Composer } from '../Chat/Composer'

export const WorkspaceEmpty: React.FC = () => {
  const settings = useAppStore((s) => s.settings)
  const workspaces = useAppStore((s) => s.workspaces)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const openWorkspaceModal = useAppStore((s) => s.openWorkspaceModal)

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
    <div className="ag-draft flex-1 flex flex-col min-h-0">
      <div className="ag-draft-heading">
        <button
          type="button"
          className="ag-toolbar-action max-w-full"
          onClick={() => openWorkspaceModal(activeWs)}
          title={activeWs.primaryFolder}
        >
          <FolderOpen size={16} className="shrink-0" />
          <span className="truncate">{activeWs.name}</span>
        </button>
        <h1>{t(locale, 'newIdea')}</h1>
      </div>
      <Composer
        session={null}
        workspaceId={activeWs.id}
        primaryFolder={activeWs.primaryFolder}
      />
    </div>
  )
}
