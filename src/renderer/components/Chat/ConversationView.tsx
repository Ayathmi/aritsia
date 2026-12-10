import React, { useEffect, useRef, useState } from 'react'
import {
  Sparkles,
  Copy,
  Wand2,
  Gauge,
  Database,
  RefreshCw,
  Clock,
  Target,
  Square,
  ArrowRight,
  Crop,
  Image as ImageIcon,
  X,
  Activity,
  Archive,
  ChevronRight,
  Loader2,
  Unlock,
  History,
  Layers,
  Workflow,
  FileDiff,
  Check
} from 'lucide-react'
import type { AttachmentItem, GeneratedImageItem, Session, TimelineItem, Workspace } from '@shared/types'
import { getModelContextLimit } from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { MessageItem } from './MessageItem'
import { GeneratedImageCard } from './GeneratedImageCard'
import { Composer } from './Composer'
import { SubAgentTreePopover } from './SubAgentTreePopover'
import { ImageAnnotateModal } from './ImageAnnotateModal'
import { GenerationHistoryModal } from './GenerationHistoryModal'
import { BatchArtModal } from './BatchArtModal'
import { WorkflowTemplatesModal } from './WorkflowTemplatesModal'
import { MergeModal } from '../Merge/MergeModal'
import { SelectionEditorModal } from '../Selection/SelectionEditorModal'
import { DocumentStudioModal } from '../Document/DocumentStudioModal'

interface ConversationViewProps {
  workspace: Workspace
  session: Session
}

export const ConversationView: React.FC<ConversationViewProps> = ({ workspace, session }) => {
  const settings = useAppStore((s) => s.settings)!
  const activeTextTasks = useAppStore((s) => s.activeTextTasks)
  const activeImageTasks = useAppStore((s) => s.activeImageTasks)
  const timelineQueues = useAppStore((s) => s.timelineQueues)
  const activeAgentBySession = useAppStore((s) => s.activeAgentBySession)
  const compactingSessions = useAppStore((s) => s.compactingSessions)
  const setActiveSubAgent = useAppStore((s) => s.setActiveSubAgent)
  const setControlMode = useAppStore((s) => s.setControlMode)
  const stopSubAgent = useAppStore((s) => s.stopSubAgent)
  const openTraceView = useAppStore((s) => s.openTraceView)
  const compactSessionContext = useAppStore((s) => s.compactSessionContext)
  const extractPromptToComposer = useAppStore((s) => s.extractPromptToComposer)
  const endIterationGoal = useAppStore((s) => s.endIterationGoal)
  const referenceOriginalImages = useAppStore((s) => s.referenceOriginalImages)
  const sendTextMessage = useAppStore((s) => s.sendTextMessage)
  const addAttachments = useAppStore((s) => s.addAttachments)
  const setComposerMode = useAppStore((s) => s.setComposerMode)
  const setComposerPrompt = useAppStore((s) => s.setComposerPrompt)
  const setImageOptions = useAppStore((s) => s.setImageOptions)
  const togglePinMessage = useAppStore((s) => s.togglePinMessage)
  const imageSize = useAppStore((s) => s.imageSize)
  const imageQuality = useAppStore((s) => s.imageQuality)
  const imageBackground = useAppStore((s) => s.imageBackground)
  const showToast = useAppStore((s) => s.showToast)

  const locale = settings.locale
  const isMac = window.aritsia.platform === 'darwin'
  const isAndroid = window.aritsia.platform === 'android'
  const activeSubAgentId = activeAgentBySession[session.id] || null
  const activeSubAgent = activeSubAgentId
    ? (session.subAgents || []).find((sub) => sub.id === activeSubAgentId) || null
    : null
  const visibleItems = activeSubAgent ? activeSubAgent.items : session.items
  const activeTextTask = activeTextTasks[activeSubAgent ? activeSubAgent.id : session.id]
  const activeImageTask = activeSubAgent ? undefined : activeImageTasks[session.id]
  const pendingQueuedCount = activeSubAgent
    ? 0
    : timelineQueues[session.id]?.pendingImages.length || 0
  const isCompacting = Boolean(compactingSessions[session.id])

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; text: string } | null>(null)
  const [touchSelectionText, setTouchSelectionText] = useState<string>('')
  const [lightboxPath, setLightboxPath] = useState<string | null>(null)
  const [mergeTarget, setMergeTarget] = useState<{
    item: TimelineItem
    image: GeneratedImageItem
  } | null>(null)
  const [maskTargetAttachment, setMaskTargetAttachment] = useState<AttachmentItem | null>(null)
  const [officeTargetAttachment, setOfficeTargetAttachment] = useState<AttachmentItem | null>(null)
  const [annotateTarget, setAnnotateTarget] = useState<GeneratedImageItem | null>(null)
  const [historyModalOpen, setHistoryModalOpen] = useState(false)
  const [batchModalOpen, setBatchModalOpen] = useState(false)
  const [workflowModalOpen, setWorkflowModalOpen] = useState(false)
  const [stagedItems, setStagedItems] = useState<
    Array<{
      id: string
      targetPath: string
      action: 'create' | 'modify'
      summary: string
      previewDiff?: string
    }>
  >([])

  useEffect(() => {
    if (!window.aritsia.staging) return
    const loadStaging = () => {
      window.aritsia.staging
        ?.list(session.id)
        .then((list) => setStagedItems(list || []))
        .catch(() => {})
    }
    loadStaging()
    const timer = setInterval(loadStaging, 6000)
    return () => clearInterval(timer)
  }, [session.id])

  const timelineEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [visibleItems.length, activeSubAgent?.id, activeImageTask?.partialImagePath])

  // Global keyboard shortcut Ctrl/Cmd+Shift+C for "Extract as Image Prompt"
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
        const sel = window.getSelection()?.toString() || ''
        if (sel.trim().length > 0) {
          e.preventDefault()
          extractPromptToComposer(sel)
          showToast(t(locale, 'extractedPromptToast'))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [extractPromptToComposer, locale, showToast])

  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [ctxMenu])

  // Android / touch text selection watcher -> floating "Extract as Image Prompt" pill
  useEffect(() => {
    if (!isAndroid) return
    const onSelectionChange = () => {
      const sel = window.getSelection()?.toString().trim() || ''
      setTouchSelectionText(sel.length >= 2 ? sel : '')
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [isAndroid])

  const activeTextModel =
    activeSubAgent?.selectedTextModel || session.selectedTextModel || settings.defaultTextModel
  const contextLimit = getModelContextLimit(activeTextModel, settings.modelProfiles)
  const contextUsed = activeSubAgent
    ? activeSubAgent.contextUsedTokens || 0
    : session.contextUsedTokens || 0
  const contextPct = Math.min(100, Math.round((contextUsed / Math.max(1, contextLimit)) * 100))

  const handleCopyText = async () => {
    if (!ctxMenu) return
    await navigator.clipboard.writeText(ctxMenu.text)
    setCtxMenu(null)
  }

  const handleExtractPrompt = () => {
    if (!ctxMenu) return
    extractPromptToComposer(ctxMenu.text)
    showToast(t(locale, 'extractedPromptToast'))
    setCtxMenu(null)
  }

  const handleEditGenerated = (img: GeneratedImageItem) => {
    addAttachments([
      {
        id: `att_gen_${Date.now()}`,
        kind: 'image',
        name: img.path.split(/[\\/]/).pop() || 'generated.png',
        path: img.path,
        sourcePath: img.path,
        mimeType: 'image/png',
        width: img.width,
        height: img.height,
        hasAlpha: true
      }
    ])
    const activeMode = session.controlMode || settings.controlMode
    if (activeMode !== 'accelerate' && activeMode !== 'unrestricted') {
      setComposerMode('image')
    }
  }

  const openMaskEditorForImage = (img: GeneratedImageItem) => {
    setMaskTargetAttachment({
      id: `att_mask_${Date.now()}`,
      kind: 'image',
      name: img.path.split(/[\\/]/).pop() || 'round_image.png',
      path: img.path,
      sourcePath: img.path,
      mimeType: 'image/png',
      width: img.width,
      height: img.height,
      hasAlpha: true
    })
  }

  const openMaskEditorForLatestRound = () => {
    // Prefer latest generated image in timeline, falling back to latest user image or original source
    for (let i = session.items.length - 1; i >= 0; i--) {
      const it = session.items[i]
      if (it.role === 'image_result' && it.images && it.images.length > 0) {
        openMaskEditorForImage(it.images[0])
        return
      }
    }
    const orig = session.originalSourceAttachments?.[0]
    if (orig) {
      setMaskTargetAttachment({
        ...orig,
        id: `att_mask_${Date.now()}`
      })
      return
    }
    for (let i = session.items.length - 1; i >= 0; i--) {
      const att = session.items[i].attachments?.[0]
      if (att) {
        setMaskTargetAttachment({ ...att, id: `att_mask_${Date.now()}` })
        return
      }
    }
    showToast(t(locale, 'noOriginalImageToast'))
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-ag-bg relative">
      {/* Clean Top Session Telemetry Bar with SubAgent Tree Switcher, Trace Button, Context Label & Compaction */}
      <div className="px-3 sm:px-5 py-1.5 sm:py-2 border-b border-white/[0.06] bg-ag-bg flex items-center justify-between gap-2 sm:gap-3 shrink-0 flex-wrap">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
          {/* Root Session Title (click returns to Root when inspecting a SubAgent) */}
          <button
            type="button"
            onClick={() => activeSubAgent && setActiveSubAgent(session.id, null)}
            className={`text-[12px] sm:text-[12.5px] font-medium truncate max-w-[140px] sm:max-w-[260px] transition ${
              activeSubAgent
                ? 'text-ag-muted hover:text-white cursor-pointer'
                : 'text-ag-secondary cursor-default'
            }`}
            title={session.title}
          >
            {session.title}
          </button>

          {/* Active SubAgent Breadcrumb + Stop button */}
          {activeSubAgent && (
            <div className="flex items-center gap-1.5 min-w-0">
              <ChevronRight className="w-3.5 h-3.5 text-ag-muted shrink-0" />
              <span className="text-[12.5px] font-medium text-white truncate max-w-[200px]">
                {activeSubAgent.title}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
                  activeSubAgent.mode === 'continuable'
                    ? 'bg-sky-500/15 text-sky-300 border border-sky-400/20'
                    : 'bg-purple-500/15 text-purple-300 border border-purple-400/20'
                }`}
              >
                {activeSubAgent.mode === 'continuable'
                  ? t(locale, 'subAgentModeContinuable')
                  : t(locale, 'subAgentModeInstant')}
              </span>
              {activeSubAgent.status !== 'stopped' && (
                <button
                  type="button"
                  onClick={() => void stopSubAgent(session.id, activeSubAgent.id)}
                  className="h-6 px-2 rounded-md bg-red-500/15 hover:bg-red-500/30 border border-red-400/30 text-red-200 text-[11px] flex items-center gap-1 transition shrink-0"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>{t(locale, 'subAgentStopBtn')}</span>
                </button>
              )}
            </div>
          )}

          {/* Item #8: SubAgent Tree Popover button right next to title */}
          <SubAgentTreePopover
            session={session}
            activeSubAgentId={activeSubAgent?.id ?? null}
          />

          {/* Item #9: Fullscreen Trajectory Trace Page button */}
          <button
            type="button"
            onClick={openTraceView}
            className="h-7 px-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1.5 transition shrink-0"
          >
            <Activity className="w-3.5 h-3.5" />
            <span>{t(locale, 'traceViewBtn')}</span>
          </button>

          {/* F05: Generation History & Prompt Templates */}
          <button
            type="button"
            onClick={() => setHistoryModalOpen(true)}
            className="h-7 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1 transition shrink-0"
            title={locale === 'zh_CN' ? '生图历史与模板库' : 'Generation History & Templates'}
          >
            <History className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{locale === 'zh_CN' ? '历史' : 'History'}</span>
          </button>

          {/* F06: Batch Art Pipeline */}
          {!isAndroid && (
            <button
              type="button"
              onClick={() => setBatchModalOpen(true)}
              className="h-7 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1 transition shrink-0"
              title={locale === 'zh_CN' ? '批处理出图与归档' : 'Batch Art Pipeline'}
            >
              <Layers className="w-3.5 h-3.5" />
              <span className="hidden md:inline">{locale === 'zh_CN' ? '批处理' : 'Batch'}</span>
            </button>
          )}

          {/* F17: Workflow & SubAgent Templates */}
          <button
            type="button"
            onClick={() => setWorkflowModalOpen(true)}
            className="h-7 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1 transition shrink-0"
            title={locale === 'zh_CN' ? '工作流模板' : 'Workflow Templates'}
          >
            <Workflow className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">{locale === 'zh_CN' ? '工作流' : 'Workflows'}</span>
          </button>

          {/* S03: Persistent top-bar warning badge whenever Unrestricted mode is active */}
          {(session.controlMode || settings.controlMode) === 'unrestricted' && (
            <button
              type="button"
              onClick={() => void setControlMode('read_only')}
              title={
                locale === 'zh_CN'
                  ? '当前处于「解除限制」模式（可访问工作区外文件），点击立刻降回只读'
                  : 'Unrestricted mode active (external file access enabled). Click to reset to Read-Only.'
              }
              className="h-7 px-2.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-[11px] font-medium text-rose-300 flex items-center gap-1.5 transition shrink-0"
            >
              <Unlock className="w-3.5 h-3.5 shrink-0" />
              <span>{locale === 'zh_CN' ? '解除限制 · 点击降级' : 'Unrestricted · Reset'}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-3 text-[11px] sm:text-[11.5px] flex-wrap">
          {activeTextTask && activeTextTask.liveTokensPerSecond > 0 && (
            <div className="flex items-center gap-1.5 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full bg-ag-accent/12 border border-ag-accent/25 text-ag-accent">
              <Gauge className="w-3.5 h-3.5" />
              <span>
                {activeTextTask.liveTokensPerSecond} {t(locale, 'tokensPerSec')}
              </span>
            </div>
          )}

          {/* Item #18: Context Occupancy Monitor with explicit "上下文占用" text */}
          <div
            className="flex items-center gap-1.5 sm:gap-2 text-ag-secondary"
            title={t(locale, 'contextOccupancyLabel')}
          >
            <Database className="w-3.5 h-3.5 text-ag-muted shrink-0" />
            <span className="hidden sm:inline text-ag-muted">{t(locale, 'contextOccupancyLabel')}</span>
            <span className="tabular-nums text-white/90">
              {contextUsed.toLocaleString()} / {contextLimit.toLocaleString()}
            </span>
            <div className="w-10 sm:w-14 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  contextPct >= (settings.compactionThresholdPercent || 90)
                    ? 'bg-red-400'
                    : contextPct > 65
                      ? 'bg-amber-300'
                      : 'bg-ag-accent'
                }`}
                style={{ width: `${Math.max(2, contextPct)}%` }}
              />
            </div>
          </div>

          {/* Item #19: Manual Context Compaction Trigger (Root or Continuable SubAgent) */}
          {(!activeSubAgent || activeSubAgent.mode === 'continuable') && (
            <button
              type="button"
              disabled={isCompacting || visibleItems.length < 4}
              onClick={() => void compactSessionContext(session.id)}
              title={t(locale, 'compactNowBtn')}
              className="h-7 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[11px] text-ag-secondary hover:text-white disabled:opacity-35 flex items-center gap-1.5 transition shrink-0"
            >
              {isCompacting ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Archive className="w-3 h-3" />
              )}
              <span>
                {isCompacting ? t(locale, 'compactingStatus') : t(locale, 'compactNowBtn')}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* F15: Two-Phase Staging Commit Review Bar (shown when workspace writes are staged) */}
      {stagedItems.length > 0 && (
        <div className="px-4 pt-2 shrink-0">
          <div className="w-full max-w-[980px] mx-auto rounded-xl bg-amber-500/10 border border-amber-400/30 px-3.5 py-2 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[12px] text-amber-200">
              <span className="flex items-center gap-1.5 font-medium">
                <FileDiff className="w-3.5 h-3.5" />
                <span>
                  {locale === 'zh_CN'
                    ? `待确认暂存写入 (${stagedItems.length})`
                    : `Pending Staged Workspace Writes (${stagedItems.length})`}
                </span>
              </span>
              <button
                type="button"
                onClick={async () => {
                  await window.aritsia.staging?.discardAll(session.id)
                  setStagedItems([])
                }}
                className="text-[11px] text-amber-200/80 hover:text-white"
              >
                {locale === 'zh_CN' ? '全部放弃' : 'Discard All'}
              </button>
            </div>
            <div className="space-y-1">
              {stagedItems.map((st) => (
                <div
                  key={st.id}
                  className="flex items-center justify-between gap-2 text-[11.5px] bg-black/25 rounded-lg px-2.5 py-1.5"
                >
                  <span className="text-white truncate">{st.summary}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await window.aritsia.staging?.commit(st.id)
                        if (res?.ok) {
                          setStagedItems((prev) => prev.filter((x) => x.id !== st.id))
                          showToast(
                            locale === 'zh_CN'
                              ? `已原子提交写入：${res.targetPath}`
                              : `Committed write: ${res.targetPath}`
                          )
                        }
                      }}
                      className="px-2 py-0.5 rounded bg-emerald-500/25 hover:bg-emerald-500/35 text-emerald-200 flex items-center gap-1"
                    >
                      <Check className="w-3 h-3" />
                      <span>{locale === 'zh_CN' ? '提交' : 'Commit'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await window.aritsia.staging?.discard(st.id)
                        setStagedItems((prev) => prev.filter((x) => x.id !== st.id))
                      }}
                      className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-red-500/25 text-ag-secondary hover:text-red-200"
                    >
                      {locale === 'zh_CN' ? '放弃' : 'Discard'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Accelerate Mode (Tier 3) Iteration Goal Banner (Root Session) */}
      {!activeSubAgent && session.iterationGoal && (
        <div className="px-4 pt-2.5 shrink-0">
          <div className="w-full max-w-[980px] mx-auto rounded-2xl bg-[#111216] border border-white/[0.09] px-4 py-3 flex items-start justify-between gap-4 flex-wrap">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-400/15 border border-amber-400/30 text-amber-200 text-[11px] font-medium">
                  <Target className="w-3 h-3" />
                  <span>{t(locale, 'goalBadge')}</span>
                </span>
                <span className="text-[13.5px] font-medium text-white truncate">
                  {session.iterationGoal.title}
                </span>
                {session.iterationGoal.currentRound > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-white/[0.07] text-[11px] text-ag-text">
                    {t(locale, 'goalRoundLabel', { round: session.iterationGoal.currentRound })}
                  </span>
                )}
                <span
                  className={`text-[11.5px] ${
                    session.iterationGoal.status === 'ended'
                      ? 'text-emerald-300'
                      : session.iterationGoal.status === 'awaiting_review'
                        ? 'text-amber-200'
                        : 'text-ag-accent'
                  }`}
                >
                  {session.iterationGoal.status === 'ended'
                    ? t(locale, 'goalStatusEnded')
                    : session.iterationGoal.status === 'awaiting_review'
                      ? t(locale, 'goalStatusReview')
                      : t(locale, 'goalStatusActive')}
                </span>
              </div>

              {session.iterationGoal.criteria.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                  {session.iterationGoal.criteria.map((c, idx) => (
                    <span
                      key={idx}
                      className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] text-[11px] text-ag-secondary"
                    >
                      {c}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {session.iterationGoal.status !== 'ended' && (
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <button
                  type="button"
                  onClick={openMaskEditorForLatestRound}
                  className="px-2.5 py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[11.5px] text-white flex items-center gap-1.5 transition"
                >
                  <Crop className="w-3.5 h-3.5 text-ag-accent" />
                  <span>{t(locale, 'drawMaskScopeBtn')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => referenceOriginalImages(session.id)}
                  className="px-2.5 py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[11.5px] text-white flex items-center gap-1.5 transition"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-ag-secondary" />
                  <span>{t(locale, 'referenceOriginalBtn')}</span>
                </button>

                {session.iterationGoal.status === 'awaiting_review' && !activeTextTask && (
                  <button
                    type="button"
                    onClick={() =>
                      void sendTextMessage(
                        locale === 'zh_CN'
                          ? '请基于上一轮生成的图像进行自我审阅，按照目标标准进一步优化提示词并生成下一轮结果。'
                          : 'Please review the previous round result against the Goal criteria, refine the prompt, and generate the next round.'
                      )
                    }
                    className="px-3 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/12 text-[11.5px] text-white flex items-center gap-1.5 transition"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>{t(locale, 'continueNextRoundBtn')}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void endIterationGoal(session.id)}
                  className="px-3.5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[11.5px] hover:bg-white/90 flex items-center gap-1.5 transition"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>{t(locale, 'endIterationBtn')}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Unified Timeline Stream */}
      <div className="flex-1 overflow-y-auto px-2.5 sm:px-4 py-3.5 sm:py-5">
        <div className="w-full max-w-[980px] mx-auto space-y-5 sm:space-y-6">
          {visibleItems.length === 0 && !activeImageTask && (
            <div className="py-12 sm:py-16 text-center space-y-3 animate-ag-fade-up">
              <div className="w-11 h-11 mx-auto rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center text-white/85">
                <Sparkles className="w-5 h-5" />
              </div>
              <h3 className="text-[17px] sm:text-[18px] font-medium text-white">
                {activeSubAgent ? activeSubAgent.title : session.title}
              </h3>
              <p className="text-[12.5px] sm:text-[13px] text-ag-secondary max-w-[460px] mx-auto leading-relaxed px-2">
                {activeSubAgent?.role || t(locale, 'sessionEmptyHero')}
              </p>
            </div>
          )}

          {visibleItems.map((item) =>
            item.role === 'image_result' ? (
              item.isStreaming && activeImageTask?.itemId === item.id ? null : (
                <GeneratedImageCard
                  key={item.id}
                  workspaceId={workspace.id}
                  item={item}
                  onOpenMerge={(it, img) => setMergeTarget({ item: it, image: img })}
                  onOpenLightbox={setLightboxPath}
                  onEditGenerated={handleEditGenerated}
                  onMaskGenerated={openMaskEditorForImage}
                  onAnnotateGenerated={setAnnotateTarget}
                />
              )
            ) : (
              <MessageItem
                key={item.id}
                item={item}
                onContextMenuText={(e, selectedText) =>
                  setCtxMenu({ x: e.clientX, y: e.clientY, text: selectedText })
                }
                onOpenImageLightbox={setLightboxPath}
                onOpenOfficeDoc={setOfficeTargetAttachment}
                onTogglePin={(itemId) => void togglePinMessage(session.id, itemId)}
              />
            )
          )}

          {/* Active Image Generation Progress Card */}
          {activeImageTask && (
            <div className="rounded-2xl bg-[#111216] border border-ag-accent/35 p-4 space-y-3 animate-ag-fade-up">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] text-white">
                  <Sparkles className="w-4 h-4 text-ag-accent animate-pulse" />
                  <span>{activeImageTask.params.model}</span>
                </div>
                <span className="text-[11.5px] text-ag-accent">
                  {activeImageTask.retryAttempt
                    ? t(locale, 'retryingStatus', {
                        attempt: activeImageTask.retryAttempt,
                        delay:
                          activeImageTask.retryDelayMs === 0
                            ? t(locale, 'retryImmediate')
                            : t(locale, 'retrySeconds', {
                                sec: Math.round((activeImageTask.retryDelayMs || 0) / 1000)
                              })
                      })
                    : activeImageTask.partialImagePath
                      ? locale === 'zh_CN'
                        ? `正在渲染中间预览 #${activeImageTask.partialImageIndex || 1}...`
                        : `Streaming partial preview #${activeImageTask.partialImageIndex || 1}...`
                      : locale === 'zh_CN'
                        ? '正在生成图像...'
                        : 'Generating image...'}
                </span>
              </div>

              {activeImageTask.retryAttempt && (
                <div className="flex items-center gap-2 text-[12px] text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-1.5">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Auto-retry {activeImageTask.retryAttempt}/5</span>
                </div>
              )}

              {activeImageTask.partialImagePath ? (
                <div className="relative rounded-xl overflow-hidden bg-checkerboard border border-white/[0.08] flex justify-center">
                  <img
                    src={window.aritsia.toFileUrl(activeImageTask.partialImagePath)}
                    alt="Partial preview"
                    className="max-h-[340px] object-contain transition-opacity duration-300"
                  />
                  <span className="absolute bottom-2.5 right-2.5 px-2.5 py-0.5 rounded-full bg-black/60 text-white text-[11px] backdrop-blur-sm">
                    {locale === 'zh_CN'
                      ? `中间预览 #${activeImageTask.partialImageIndex || 1}`
                      : `Partial #${activeImageTask.partialImageIndex || 1}`}
                  </span>
                </div>
              ) : (
                <div className="h-[180px] rounded-xl bg-ag-bg/80 border border-white/[0.07] flex flex-col items-center justify-center gap-2 text-ag-muted">
                  <div className="w-8 h-8 rounded-full border-2 border-ag-accent/30 border-t-ag-accent animate-spin" />
                  <span className="text-[12px] max-w-[460px] truncate px-4">
                    {activeImageTask.params.prompt}
                  </span>
                </div>
              )}
            </div>
          )}

          {pendingQueuedCount > 0 && (
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-ag-accent/10 border border-ag-accent/30 text-[12px] text-ag-accent">
              <Clock className="w-3.5 h-3.5 animate-pulse" />
              <span>{t(locale, 'queuedImageHint')}</span>
            </div>
          )}

          <div ref={timelineEndRef} />
        </div>
      </div>

      {/* Bottom Floating Composer */}
      <Composer
        session={session}
        workspaceId={workspace.id}
        primaryFolder={workspace.primaryFolder}
        activeSubAgent={activeSubAgent}
      />

      {/* Touch-friendly floating "Extract as Image Prompt" pill on Android */}
      {isAndroid && touchSelectionText && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 animate-ag-fade-up">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              extractPromptToComposer(touchSelectionText)
              showToast(t(locale, 'extractedPromptToast'))
              window.getSelection()?.removeAllRanges()
              setTouchSelectionText('')
            }}
            className="px-4 py-2 rounded-full bg-white text-[#09090b] font-medium text-[12.5px] shadow-panel flex items-center gap-1.5"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>{t(locale, 'ctxExtractPrompt')}</span>
          </button>
        </div>
      )}

      {/* Clean Single-Layer Selection Context Menu (Item #2 + macOS shortcut hints) */}
      {ctxMenu && (
        <div
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 260),
            top: Math.min(ctxMenu.y, window.innerHeight - 120)
          }}
          className="fixed z-50 w-[244px] bg-[#16161b] border border-white/[0.11] rounded-xl shadow-panel p-1 space-y-0.5 animate-ag-fade-up"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={handleCopyText}
            className="w-full px-3 py-2 text-left text-[12.5px] rounded-lg text-ag-text hover:bg-white/[0.08] flex items-center justify-between transition"
          >
            <span className="flex items-center gap-2">
              <Copy className="w-3.5 h-3.5 text-ag-secondary" />
              <span>{t(locale, 'ctxCopy')}</span>
            </span>
            <span className="text-[11px] text-ag-muted">{isMac ? '⌘C' : 'Ctrl+C'}</span>
          </button>

          <button
            type="button"
            onClick={handleExtractPrompt}
            className="w-full px-3 py-2 text-left text-[12.5px] rounded-lg text-ag-accent hover:bg-ag-accent/12 flex items-center justify-between transition"
          >
            <span className="flex items-center gap-2">
              <Wand2 className="w-3.5 h-3.5" />
              <span>{t(locale, 'ctxExtractPrompt')}</span>
            </span>
            <span className="text-[11px] text-ag-accent/70">
              {isMac ? '⌘⇧C' : 'Ctrl+Shift+C'}
            </span>
          </button>
        </div>
      )}

      {/* Fullscreen Lightbox */}
      {lightboxPath && (
        <div
          onClick={() => setLightboxPath(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-8 cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setLightboxPath(null)}
            className="absolute top-4 right-4 sm:top-12 sm:right-6 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={window.aritsia.toFileUrl(lightboxPath)}
            alt="Preview"
            className="max-w-full max-h-full object-contain rounded-xl bg-checkerboard shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* Mid-Step Mask / Selection Editor Modal (Item #11) */}
      <SelectionEditorModal
        open={Boolean(maskTargetAttachment)}
        attachment={maskTargetAttachment}
        workspaceId={workspace.id}
        sessionId={session.id}
        onClose={() => setMaskTargetAttachment(null)}
        onSaveMaskDraft={(_attachmentId, maskDataUrl, draftOptions) => {
          if (maskTargetAttachment) {
            setMaskTargetAttachment({
              ...maskTargetAttachment,
              selectionMaskDataUrl: maskDataUrl,
              selectionDraftOptions: draftOptions
            })
          }
        }}
        onApplied={(_attachmentId, selectionInfo, maskDataUrl, draftOptions) => {
          if (maskTargetAttachment) {
            addAttachments([
              {
                ...maskTargetAttachment,
                id: `att_masked_${Date.now()}`,
                selection: selectionInfo,
                selectionMaskDataUrl: maskDataUrl,
                selectionDraftOptions: draftOptions
              }
            ])
            showToast(t(locale, 'maskAttachedToast'))
          }
          setMaskTargetAttachment(null)
        }}
      />

      {/* Office Document Studio Modal (for docs clicked in conversation history) */}
      <DocumentStudioModal
        open={Boolean(officeTargetAttachment)}
        attachment={officeTargetAttachment}
        workspaceId={workspace.id}
        sessionId={session.id}
        onClose={() => setOfficeTargetAttachment(null)}
        onAttachScreenshot={async (imgPath) => {
          try {
            const inspected = await window.aritsia.art.inspectFile(imgPath)
            addAttachments([inspected])
            setOfficeTargetAttachment(null)
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err))
          }
        }}
      />

      {/* F04: Visual Issue Annotation Modal */}
      <ImageAnnotateModal
        open={Boolean(annotateTarget)}
        image={annotateTarget}
        workspaceId={workspace.id}
        sessionId={session.id}
        onClose={() => setAnnotateTarget(null)}
        onSubmitFeedback={({ feedbackText, annotatedAttachment, maskedAttachment }) => {
          addAttachments(
            maskedAttachment ? [annotatedAttachment, maskedAttachment] : [annotatedAttachment]
          )
          setComposerPrompt(feedbackText)
          showToast(
            locale === 'zh_CN'
              ? '已将圈注反馈、标注图与蒙版填入输入框'
              : 'Annotation feedback & mask loaded into Composer'
          )
        }}
      />

      {/* F05: Generation History, A/B Compare & Prompt Template Library */}
      <GenerationHistoryModal
        open={historyModalOpen}
        workspaceId={workspace.id}
        onClose={() => setHistoryModalOpen(false)}
        onReuseParams={(p) => {
          setComposerMode('image')
          setComposerPrompt(p.prompt)
          setImageOptions({
            size: p.size,
            quality: p.quality,
            background: p.background,
            negativePrompt: p.negativePrompt ?? '',
            seed: p.seed
          })
          showToast(locale === 'zh_CN' ? '已复现历史生图参数' : 'Generation parameters restored')
        }}
      />

      {/* F06: Batch Art Pipeline & Structured Archiver */}
      <BatchArtModal
        open={batchModalOpen}
        workspaceId={workspace.id}
        sessionId={session.id}
        imageProviderId={session.selectedImageProviderId || settings.defaultImageProviderId}
        imageModel={session.selectedImageModel || settings.defaultImageModel}
        imageSize={imageSize}
        imageQuality={imageQuality}
        imageBackground={imageBackground}
        onClose={() => setBatchModalOpen(false)}
      />

      {/* F17: Workflow & SubAgent Recipe Templates Modal */}
      <WorkflowTemplatesModal
        open={workflowModalOpen}
        onClose={() => setWorkflowModalOpen(false)}
        onLaunchWorkflow={(tpl) => {
          setComposerMode('text')
          const stepsText = tpl.steps
            .map((s, idx) => `${idx + 1}. [${s.role}] ${s.title}: ${s.promptTemplate}`)
            .join('\n')
          setComposerPrompt(`[Workflow: ${tpl.name}]\n${tpl.systemPrompt}\n\nSteps:\n${stepsText}`)
          if (tpl.controlMode !== 'unrestricted') {
            void setControlMode(tpl.controlMode)
          }
          showToast(
            locale === 'zh_CN'
              ? `已加载工作流模板：${tpl.name}`
              : `Loaded workflow template: ${tpl.name}`
          )
        }}
      />

      {/* Merge / Export Modal (Desktop only — Android saves directly via SAF) */}
      {!isAndroid && (
        <MergeModal
          open={Boolean(mergeTarget)}
          workspaceId={workspace.id}
          sessionId={session.id}
          primaryFolder={workspace.primaryFolder}
          item={mergeTarget?.item ?? null}
          image={mergeTarget?.image ?? null}
          defaultPsdPath={session.primaryPsdPath}
          onClose={() => setMergeTarget(null)}
        />
      )}
    </div>
  )
}
