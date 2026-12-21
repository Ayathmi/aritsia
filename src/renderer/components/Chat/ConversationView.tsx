import React, { useEffect, useRef, useState } from 'react'
import {
  Sparkles,
  Copy,
  Wand2,
  Gauge,
  Database,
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
  History,
  FileDiff,
  Check
} from 'lucide-react'
import type { AttachmentItem, GeneratedImageItem, Session, TimelineItem, Workspace } from '@shared/types'
import { getModelContextLimit } from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidPhoneLayout } from '../../utils/android-layout'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { MessageItem } from './MessageItem'
import { GeneratedImageCard } from './GeneratedImageCard'
import { Composer } from './Composer'
import { AnchoredPopover } from '../ui/AnchoredPopover'
import { SubAgentTreePopover } from './SubAgentTreePopover'
import { ImageAnnotateModal } from './ImageAnnotateModal'
import { GenerationHistoryModal } from './GenerationHistoryModal'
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
  const forkSessionAtItem = useAppStore((s) => s.forkSessionAtItem)
  const showToast = useAppStore((s) => s.showToast)

  const locale = settings.locale
  const isMac = window.aritsia.platform === 'darwin'
  const isAndroid = window.aritsia.platform === 'android'
  const isAndroidPhone = useAndroidPhoneLayout()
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

  const contextPoint = useRef<HTMLSpanElement>(null)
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

  useAndroidBackHandler(Boolean(lightboxPath), () => setLightboxPath(null))
  useAndroidBackHandler(historyModalOpen, () => setHistoryModalOpen(false))
  useAndroidBackHandler(Boolean(annotateTarget), () => setAnnotateTarget(null))
  useAndroidBackHandler(Boolean(officeTargetAttachment), () => setOfficeTargetAttachment(null))
  useAndroidBackHandler(Boolean(mergeTarget), () => setMergeTarget(null))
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
      <div className="ag-context-bar flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 sm:px-4 py-1.5 shrink-0">
        <div className="flex items-center min-w-0 flex-wrap gap-x-0.5">
          {activeSubAgent && (
            <button
              type="button"
              onClick={() => setActiveSubAgent(session.id, null)}
              className="ag-toolbar-action min-w-0 max-w-[min(260px,50vw)]"
              title={session.title}
            >
              <span className="truncate">{session.title}</span>
            </button>
          )}
          {/* Active SubAgent Breadcrumb + Stop button */}
          {activeSubAgent && (
            <div className="flex items-center gap-1.5 min-w-0">
              <ChevronRight className="w-3.5 h-3.5 text-ag-muted shrink-0" />
              <span className="text-[13px] font-medium text-ag-text truncate max-w-[200px]">
                {activeSubAgent.title}
              </span>
              <span
                className="text-xs text-ag-secondary shrink-0"
              >
                {activeSubAgent.mode === 'continuable'
                  ? t(locale, 'subAgentModeContinuable')
                  : t(locale, 'subAgentModeInstant')}
              </span>
              {activeSubAgent.status !== 'stopped' && (
                <button
                  type="button"
                  onClick={() => void stopSubAgent(session.id, activeSubAgent.id)}
                  className="ag-toolbar-action shrink-0"
                  title={t(locale, 'subAgentStopBtn')}
                >
                  <Square className="size-3 fill-current text-ag-danger" />
                  <span className="sr-only sm:not-sr-only">{t(locale, 'subAgentStopBtn')}</span>
                </button>
              )}
            </div>
          )}

          <SubAgentTreePopover
            session={session}
            activeSubAgentId={activeSubAgent?.id ?? null}
          />

          <button
            type="button"
            onClick={openTraceView}
            title={t(locale, 'traceViewBtn')}
            className="ag-toolbar-action"
          >
            <Activity className="w-3.5 h-3.5" />
            <span className="sr-only sm:not-sr-only">{t(locale, 'traceViewBtn')}</span>
          </button>

          <button
            type="button"
            onClick={() => setHistoryModalOpen(true)}
            className="ag-toolbar-action"
            title={locale === 'zh_CN' ? '生图历史与模板库' : 'Generation History & Templates'}
          >
            <History className="w-3.5 h-3.5" />
            <span className="sr-only sm:not-sr-only">{locale === 'zh_CN' ? '历史' : 'History'}</span>
          </button>

        </div>

        <div className="flex items-center gap-1 sm:gap-3 text-xs flex-wrap">
          {activeTextTask && activeTextTask.liveTokensPerSecond > 0 && (
            <div className="flex items-center gap-1.5 text-ag-secondary tabular-nums">
              <Gauge className="w-3.5 h-3.5" />
              <span>
                {activeTextTask.liveTokensPerSecond} {t(locale, 'tokensPerSec')}
              </span>
            </div>
          )}

          <div
            className="flex items-center gap-1.5 sm:gap-2 text-ag-secondary"
            title={`${t(locale, 'contextOccupancyLabel')} ${contextUsed.toLocaleString()} / ${contextLimit.toLocaleString()}`}
          >
            <Database className="w-3.5 h-3.5 text-ag-muted shrink-0" />
            <span className="hidden sm:inline text-ag-muted">{t(locale, 'contextOccupancyLabel')}</span>
            <span className="sr-only sm:not-sr-only tabular-nums text-ag-text">
              {contextUsed.toLocaleString()} / {contextLimit.toLocaleString()}
            </span>
            <span className="sm:hidden tabular-nums text-ag-text" aria-hidden="true">{contextPct}%</span>
            <div className="hidden sm:block w-14 h-1.5 rounded-full bg-ag-hover overflow-hidden">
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

          {(!activeSubAgent || activeSubAgent.mode === 'continuable') && (
            <button
              type="button"
              disabled={isCompacting || visibleItems.length < 4}
              onClick={() => void compactSessionContext(session.id)}
              title={t(locale, 'compactNowBtn')}
              className="ag-toolbar-action"
            >
              {isCompacting ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Archive className="w-3 h-3" />
              )}
              <span className="sr-only sm:not-sr-only">
                {isCompacting ? t(locale, 'compactingStatus') : t(locale, 'compactNowBtn')}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* F15: Two-Phase Staging Commit Review Bar (shown when workspace writes are staged) */}
      {stagedItems.length > 0 && (
        <div className="px-4 pt-2 shrink-0">
          <div className="w-full max-w-[896px] mx-auto border-l-2 border-ag-warn pl-3 py-1 space-y-2 max-h-[30dvh] overflow-y-auto">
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
                  className="flex items-start flex-wrap justify-between gap-2 text-xs py-1.5"
                >
                  <span className="min-w-0 text-ag-text whitespace-pre-wrap [overflow-wrap:anywhere]">{st.summary}</span>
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
          <div className="w-full max-w-[896px] mx-auto border-b border-ag-border pb-2.5 flex items-center justify-between gap-2 flex-wrap max-h-[30dvh] overflow-y-auto">
            <div className="min-w-0 flex-auto space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1 text-ag-secondary text-xs font-medium">
                  <Target className="w-3 h-3" />
                  <span>{t(locale, 'goalBadge')}</span>
                </span>
                <span className="text-sm font-medium text-ag-text [overflow-wrap:anywhere]">
                  {session.iterationGoal.title}
                </span>
                {session.iterationGoal.currentRound > 0 && (
                  <span className="text-xs text-ag-secondary">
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
                <p className="text-xs text-ag-secondary [overflow-wrap:anywhere]">
                  {session.iterationGoal.criteria.join(' · ')}
                </p>
              )}
            </div>

            {session.iterationGoal.status !== 'ended' && (
              <div className="flex items-center gap-1 flex-wrap">
                <button
                  type="button"
                  onClick={openMaskEditorForLatestRound}
                  className="ag-toolbar-action"
                >
                  <Crop className="w-3.5 h-3.5 text-ag-accent" />
                  <span>{t(locale, 'drawMaskScopeBtn')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => referenceOriginalImages(session.id)}
                  className="ag-toolbar-action"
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
                    className="ag-toolbar-action"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>{t(locale, 'continueNextRoundBtn')}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void endIterationGoal(session.id)}
                  className="ag-toolbar-action"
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
      <div className="flex-1 min-w-0 overflow-y-auto px-4 sm:px-6 py-4 sm:py-6">
        <div className="ag-transcript w-full max-w-[896px] mx-auto space-y-6 sm:space-y-8">
          {visibleItems.length === 0 && !activeImageTask && (
            <div className="py-12 sm:py-16 text-center space-y-3 animate-ag-fade-up">
              <Sparkles className="size-6 mx-auto text-ag-secondary" aria-hidden="true" />
              <h3 className="text-lg sm:text-xl font-medium text-ag-text [overflow-wrap:anywhere]">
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
                compactFooter={isAndroidPhone}
                onContextMenuText={(e, selectedText) =>
                  setCtxMenu({ x: e.clientX, y: e.clientY, text: selectedText })
                }
                onOpenImageLightbox={setLightboxPath}
                onOpenOfficeDoc={setOfficeTargetAttachment}
                onTogglePin={(itemId) => void togglePinMessage(session.id, itemId)}
                onForkMessage={(itemId) => void forkSessionAtItem(session.id, itemId, activeSubAgent?.id)}
              />
            )
          )}

          {/* Active Image Generation Progress Card */}
          {activeImageTask && (
            <div className="space-y-3 py-2 [overflow-wrap:anywhere]">
              <div role="status" className="flex flex-wrap gap-2 items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] text-ag-text">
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

              {activeImageTask.partialImagePath ? (
                <div className="relative rounded-md overflow-hidden bg-checkerboard flex justify-center">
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
                <div className="flex items-center gap-2 text-ag-secondary">
                  <div className="size-4 shrink-0 rounded-full border-2 border-ag-accent/30 border-t-ag-accent animate-spin" />
                  <span className="text-[13px] line-clamp-3">
                    {activeImageTask.params.prompt}
                  </span>
                </div>
              )}
            </div>
          )}

          {pendingQueuedCount > 0 && (
            <div className="flex items-center gap-2 py-2 text-xs text-ag-accent">
              <Clock className="w-3.5 h-3.5 animate-pulse" />
              <span>{t(locale, 'queuedImageHint')}</span>
            </div>
          )}

          <div ref={timelineEndRef} />
        </div>
      </div>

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

      {ctxMenu && (
        <>
          <span
            ref={contextPoint}
            aria-hidden
            className="fixed size-px pointer-events-none"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
          />
          <AnchoredPopover
            anchorRef={contextPoint}
            role="menu"
            label={locale === 'zh_CN' ? '所选文本' : 'Selected text'}
            onClose={() => setCtxMenu(null)}
            width={260}
            className="ag-menu-frame overflow-y-auto"
          >
            <button
              type="button"
              onClick={handleCopyText}
              role="menuitem"
              data-menu-row
              className="ag-menu-item justify-between"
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
              role="menuitem"
              data-menu-row
              className="ag-menu-item justify-between"
            >
              <span className="flex items-center gap-2">
                <Wand2 className="w-3.5 h-3.5" />
                <span>{t(locale, 'ctxExtractPrompt')}</span>
              </span>
              <span className="text-[11px] text-ag-muted">
                {isMac ? '⌘⇧C' : 'Ctrl+Shift+C'}
              </span>
            </button>
          </AnchoredPopover>
        </>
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
