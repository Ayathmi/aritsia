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
      <div className="flex-1 flex flex-col items-center justify-center p-5 sm:p-8 text-center animate-ag-fade-up">
        <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center mb-5 text-white/85">
          <FolderPlus className="w-5 h-5" />
        </div>
        <h2 className="text-[19px] sm:text-[22px] font-medium text-white mb-6">
          {t(locale, 'workspaceEmptyTitle')}
        </h2>
        <button
          onClick={() => openWorkspaceModal(null)}
          className="px-6 py-2.5 rounded-full bg-white text-[#09090b] font-medium text-[13.5px] hover:bg-white/90 transition flex items-center gap-2"
        >
          <FolderPlus className="w-4 h-4" />
          <span>{t(locale, 'navNewWorkspace')}</span>
        </button>
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 flex flex-col items-center justify-center p-5 sm:p-8 text-center animate-ag-fade-up">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] text-[12px] text-ag-secondary mb-5 max-w-[90%]">
          <FolderOpen className="w-3.5 h-3.5 text-ag-secondary shrink-0" />
          <span className="text-ag-text shrink-0">{activeWs.name}</span>
          <span className="text-ag-muted shrink-0">·</span>
          <span className="text-ag-muted truncate max-w-[160px] sm:max-w-[260px]">{activeWs.primaryFolder}</span>
        </div>

        <h2 className="text-[21px] sm:text-[26px] font-medium text-white mb-7 tracking-tight">
          {t(locale, 'workspaceReadyTitle')}
        </h2>

        <div className="flex items-center justify-center">
          <button
            onClick={() => createSession('chat', activeWs.id)}
            className="px-6 py-2.5 rounded-full bg-white text-[#09090b] font-medium text-[13.5px] hover:bg-white/90 transition flex items-center gap-2"
          >
            <MessageSquarePlus className="w-4 h-4" />
            <span>{t(locale, 'startNewSessionBtn')}</span>
          </button>
        </div>
      </div>

      {/* Composer ready immediately */}
      <Composer
        session={null}
        workspaceId={activeWs.id}
        primaryFolder={activeWs.primaryFolder}
      />
    </div>
  )
}
