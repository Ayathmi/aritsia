import React, { useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  RotateCcw,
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
  X
} from 'lucide-react'
import type { FlowStage, GeneratedImageItem, Session, TimelineItem, Workspace } from '@shared/types'
import { getModelContextLimit } from '@shared/models'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { MessageItem } from './MessageItem'
import { GeneratedImageCard } from './GeneratedImageCard'
import { Composer } from './Composer'
import { MergeModal } from '../Merge/MergeModal'

interface ConversationViewProps {
  workspace: Workspace
  session: Session
}

const FLOW_STAGES: FlowStage[] = ['b', 'c', 'd', 'e', 'f', 'g', 'h']

export const ConversationView: React.FC<ConversationViewProps> = ({ workspace, session }) => {
  const settings = useAppStore((s) => s.settings)!
  const activeTextTasks = useAppStore((s) => s.activeTextTasks)
  const activeImageTasks = useAppStore((s) => s.activeImageTasks)
  const timelineQueues = useAppStore((s) => s.timelineQueues)
  const extractPromptToComposer = useAppStore((s) => s.extractPromptToComposer)
  const setSessionStatus = useAppStore((s) => s.setSessionStatus)
  const endIterationGoal = useAppStore((s) => s.endIterationGoal)
  const sendTextMessage = useAppStore((s) => s.sendTextMessage)
  const addAttachments = useAppStore((s) => s.addAttachments)
  const setComposerMode = useAppStore((s) => s.setComposerMode)
  const showToast = useAppStore((s) => s.showToast)

  const locale = settings.locale
  const activeTextTask = activeTextTasks[session.id]
  const activeImageTask = activeImageTasks[session.id]
  const pendingQueuedCount = timelineQueues[session.id]?.pendingImages.length || 0

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; text: string } | null>(null)
  const [lightboxPath, setLightboxPath] = useState<string | null>(null)
  const [mergeTarget, setMergeTarget] = useState<{
    item: TimelineItem
    image: GeneratedImageItem
  } | null>(null)

  const timelineEndRef = useRef<HTMLDivElement | null>(null)

  // Auto-scroll smoothly when new items stream in
  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [session.items.length, activeImageTask?.partialImagePath])

  // Global keyboard shortcut Ctrl+Shift+C for "Extract as Image Prompt" (划词)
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

  // Close custom right-click menu on click elsewhere
  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [ctxMenu])

  const activeTextModel = session.selectedTextModel || settings.defaultTextModel
  const contextLimit = getModelContextLimit(activeTextModel, settings.modelProfiles)
  const contextUsed = session.contextUsedTokens || 0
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
    setComposerMode('image')
  }

  const stageIndex = FLOW_STAGES.indexOf(session.stage)

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-ag-bg relative">
      {/* Top Session Telemetry & Workflow Bar */}
      <div className="px-5 py-2 border-b border-white/[0.06] bg-ag-bg flex items-center justify-between gap-3 shrink-0 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
              session.kind === 'flow'
                ? 'bg-ag-accent/12 border-ag-accent/30 text-ag-accent'
                : 'bg-white/[0.06] border-white/10 text-ag-secondary'
            }`}
          >
            {session.kind === 'flow' ? t(locale, 'sectionFlows') : t(locale, 'sectionChats')}
          </span>

          {/* Flow Stage Stepper (b -> h) */}
          {session.kind === 'flow' && (
            <div className="hidden xl:flex items-center gap-1 text-[11px]">
              {FLOW_STAGES.map((st, idx) => {
                const reached = idx <= stageIndex
                const current = idx === stageIndex
                return (
                  <React.Fragment key={st}>
                    <span
                      className={`px-1.5 py-0.5 rounded ${
                        current
                          ? 'bg-white/[0.12] text-white font-medium'
                          : reached
                            ? 'text-ag-secondary'
                            : 'text-ag-muted/60'
                      }`}
                    >
                      {t(locale, `stage_${st}` as const)}
                    </span>
                    {idx < FLOW_STAGES.length - 1 && (
                      <span className="text-ag-muted/40">›</span>
                    )}
                  </React.Fragment>
                )
              })}
            </div>
          )}
        </div>

        {/* Right: Context Occupancy (used / total ONLY!), Live Output Speed, Flow Status Toggle */}
        <div className="flex items-center gap-3.5 text-[11.5px]">
          {activeTextTask && activeTextTask.liveTokensPerSecond > 0 && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-ag-accent/12 border border-ag-accent/25 text-ag-accent">
              <Gauge className="w-3.5 h-3.5" />
              <span>
                {activeTextTask.liveTokensPerSecond} {t(locale, 'tokensPerSec')}
              </span>
            </div>
          )}

          {/* Context Occupancy Monitor: strictly displays used/total per spec */}
          <div className="flex items-center gap-2 text-ag-secondary" title={t(locale, 'contextOccupancy')}>
            <Database className="w-3.5 h-3.5 text-ag-muted" />
            <span className="tabular-nums">
              {contextUsed.toLocaleString()} / {contextLimit.toLocaleString()}
            </span>
            <div className="w-14 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  contextPct > 85 ? 'bg-red-400' : contextPct > 65 ? 'bg-amber-300' : 'bg-ag-accent'
                }`}
                style={{ width: `${Math.max(2, contextPct)}%` }}
              />
            </div>
          </div>

          {session.kind === 'flow' && (
            <button
              type="button"
              onClick={() =>
                setSessionStatus(
                  session.id,
                  session.status === 'completed' ? 'active' : 'completed'
                )
              }
              className={`px-2.5 py-1 rounded-full text-[11.5px] border flex items-center gap-1.5 transition ${
                session.status === 'completed'
                  ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                  : 'bg-white/[0.04] border-ag-border text-ag-secondary hover:text-white hover:bg-white/[0.08]'
              }`}
            >
              {session.status === 'completed' ? (
                <>
                  <RotateCcw className="w-3 h-3" />
                  <span>{t(locale, 'reopenFlow')}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{t(locale, 'markFlowComplete')}</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Accelerate Mode (Tier 3) Iteration Goal Banner */}
      {session.iterationGoal && (
        <div className="px-4 pt-2.5 shrink-0">
          <div className="w-full max-w-[980px] mx-auto p-1.5 rounded-[18px] bg-[#141418] border border-white/[0.09]">
            <div className="rounded-[12px] bg-[#0e0e12] border border-white/[0.06] px-4 py-3 flex items-start justify-between gap-4 flex-wrap">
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
                        className="px-2 py-0.5 rounded-[7px] bg-white/[0.04] border border-white/[0.06] text-[11px] text-ag-secondary"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {session.iterationGoal.status !== 'ended' && (
                <div className="flex items-center gap-2 shrink-0">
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
                      className="px-3 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/10 text-[12px] text-white flex items-center gap-1.5 transition"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                      <span>{t(locale, 'continueNextRoundBtn')}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void endIterationGoal(session.id)}
                    className="px-3.5 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12px] hover:bg-white/90 flex items-center gap-1.5 transition"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>{t(locale, 'endIterationBtn')}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Unified Timeline Stream (Text Chat + Reasoning + Generated Image Results) */}
      <div className="flex-1 overflow-y-auto px-4 py-5">
        <div className="w-full max-w-[980px] mx-auto space-y-6">
          {session.items.length === 0 && !activeImageTask && (
            <div className="py-16 text-center space-y-3 animate-ag-fade-up">
              <div className="w-11 h-11 mx-auto rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center text-white/85">
                <Sparkles className="w-5 h-5" />
              </div>
              <h3 className="text-[18px] font-medium text-white">{session.title}</h3>
              <p className="text-[13px] text-ag-secondary max-w-[460px] mx-auto leading-relaxed">
                {session.kind === 'flow'
                  ? t(locale, 'flowEmptyHero')
                  : t(locale, 'chatEmptyHero')}
              </p>
            </div>
          )}

          {session.items.map((item) =>
            item.role === 'image_result' ? (
              <GeneratedImageCard
                key={item.id}
                item={item}
                onOpenMerge={(it, img) => setMergeTarget({ item: it, image: img })}
                onOpenLightbox={setLightboxPath}
                onEditGenerated={handleEditGenerated}
              />
            ) : (
              <MessageItem
                key={item.id}
                item={item}
                onContextMenuText={(e, selectedText) =>
                  setCtxMenu({ x: e.clientX, y: e.clientY, text: selectedText })
                }
                onOpenImageLightbox={setLightboxPath}
              />
            )
          )}

          {/* Active Image Generation Progress Card */}
          {activeImageTask && (
            <div className="rounded-2xl bg-ag-surface border border-ag-accent/35 p-4 space-y-3 animate-ag-fade-up">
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
                <div className="rounded-xl overflow-hidden bg-checkerboard border border-ag-border flex justify-center">
                  <img
                    src={window.aritsia.toFileUrl(activeImageTask.partialImagePath)}
                    alt="Partial preview"
                    className="max-h-[340px] object-contain opacity-90"
                  />
                </div>
              ) : (
                <div className="h-[180px] rounded-xl bg-ag-bg/80 border border-ag-border flex flex-col items-center justify-center gap-2 text-ag-muted">
                  <div className="w-8 h-8 rounded-full border-2 border-ag-accent/30 border-t-ag-accent animate-spin" />
                  <span className="text-[12px] max-w-[400px] truncate px-4">
                    {activeImageTask.params.prompt}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Queued Image Insertion Notice (waiting for text stream or reasoning step to finish) */}
          {pendingQueuedCount > 0 && (
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-ag-accent/10 border border-ag-accent/30 text-[12px] text-ag-accent">
              <Clock className="w-3.5 h-3.5 animate-pulse" />
              <span>{t(locale, 'queuedImageHint')}</span>
            </div>
          )}

          <div ref={timelineEndRef} />
        </div>
      </div>

      {/* Bottom Floating Antigravity Composer */}
      <Composer
        session={session}
        workspaceId={workspace.id}
        primaryFolder={workspace.primaryFolder}
      />

      {/* Custom Right-Click Selection Context Menu (Concentric nested rounded popover) */}
      {ctxMenu && (
        <div
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 260),
            top: Math.min(ctxMenu.y, window.innerHeight - 120)
          }}
          className="fixed z-50 w-[244px] bg-[#16161b] border border-white/[0.11] rounded-[16px] shadow-panel p-1.5 animate-ag-fade-up"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="rounded-[11px] bg-[#0e0e12] border border-white/[0.05] p-1 space-y-0.5">
            <button
              type="button"
              onClick={handleCopyText}
              className="w-full px-3 py-2 text-left text-[12.5px] rounded-[8px] text-ag-text hover:bg-white/[0.08] flex items-center justify-between transition"
            >
              <span className="flex items-center gap-2">
                <Copy className="w-3.5 h-3.5 text-ag-secondary" />
                <span>{t(locale, 'ctxCopy')}</span>
              </span>
              <span className="text-[11px] text-ag-muted">Ctrl+C</span>
            </button>

            <button
              type="button"
              onClick={handleExtractPrompt}
              className="w-full px-3 py-2 text-left text-[12.5px] rounded-[8px] text-ag-accent hover:bg-ag-accent/12 flex items-center justify-between transition"
            >
              <span className="flex items-center gap-2">
                <Wand2 className="w-3.5 h-3.5" />
                <span>{t(locale, 'ctxExtractPrompt')}</span>
              </span>
              <span className="text-[11px] text-ag-accent/70">Ctrl+Shift+C</span>
            </button>
          </div>
        </div>
      )}

      {/* Fullscreen Lightbox */}
      {lightboxPath && (
        <div
          onClick={() => setLightboxPath(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-8 cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setLightboxPath(null)}
            className="absolute top-12 right-6 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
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

      {/* Merge / Export Modal */}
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
    </div>
  )
}
