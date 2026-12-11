import React, { useEffect, useRef, useState } from 'react'
import {
  Plus,
  ArrowUp,
  Sparkles,
  MessageSquare,
  Square,
  X,
  Layers,
  Film,
  Crop,
  FolderOpen,
  Upload,
  ChevronDown,
  Check,
  Image as ImageIcon,
  Lock,
  FileText,
  FileSpreadsheet,
  Presentation,
  Workflow
} from 'lucide-react'
import type {
  AttachmentItem,
  ImageGenerationParams,
  Session,
  SubAgentSession
} from '@shared/types'
import { isSupportedArtFile } from '@shared/models'
import { compileWorkflowToPrompt } from '@shared/workflow-engine'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { PsdLayerPopover } from './PsdLayerPopover'
import { GifFrameModal } from './GifFrameModal'
import { BatchArtModal } from './BatchArtModal'
import { WorkflowTemplatesModal } from './WorkflowTemplatesModal'
import { SelectionEditorModal } from '../Selection/SelectionEditorModal'
import { DocumentStudioModal } from '../Document/DocumentStudioModal'
import { WorkspaceFilePicker } from '../Workspace/WorkspaceFilePicker'
import { ModelSelectorPopover } from './ModelSelectorPopover'
import { ControlModeSelector } from './ControlModeSelector'
import { NumberInput } from '../ui/NumberInput'

interface ComposerProps {
  session: Session | null
  workspaceId: string
  primaryFolder?: string
  activeSubAgent?: SubAgentSession | null
}

const PRESET_SIZES = ['auto', '1024x1024', '1536x1024', '1024x1536'] as const

interface OptionPillProps {
  label: string
  options: Array<{ value: string; label: string }>
  value: string
  onChange: (val: string) => void
  onCustomClick?: () => void
  customOptionLabel?: string
}

/** Compact Antigravity option pill matching the exact size & style of ModelSelectorPopover */
const OptionPill: React.FC<OptionPillProps> = ({
  label,
  options,
  value,
  onChange,
  onCustomClick,
  customOptionLabel
}) => {
  const [open, setOpen] = useState(false)
  const isPreset = options.some((o) => o.value === value)

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="h-7 px-2 rounded-lg bg-transparent hover:bg-white/[0.07] text-[11.5px] text-ag-secondary hover:text-white flex items-center gap-1 transition whitespace-nowrap"
      >
        <span>{label}</span>
        <ChevronDown className="w-3 h-3 text-ag-muted" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute bottom-full left-0 mb-2 min-w-[148px] bg-[#16161b] border border-white/[0.11] rounded-xl shadow-panel p-1 z-50 animate-ag-fade-up space-y-0.5 max-h-[240px] overflow-y-auto no-scrollbar">
            {options.map((opt) => {
              const active = opt.value === value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value)
                    setOpen(false)
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left transition ${
                    active
                      ? 'bg-white/[0.1] text-white font-medium'
                      : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <span className="whitespace-nowrap">{opt.label}</span>
                  {active && <Check className="w-3 h-3 text-white shrink-0" />}
                </button>
              )
            })}

            {onCustomClick && customOptionLabel && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onCustomClick()
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left transition ${
                  !isPreset
                    ? 'bg-white/[0.1] text-white font-medium'
                    : 'text-ag-secondary hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span>{customOptionLabel}</span>
                {!isPreset && <Check className="w-3 h-3 text-white shrink-0" />}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export const Composer: React.FC<ComposerProps> = ({
  session,
  workspaceId,
  primaryFolder,
  activeSubAgent = null
}) => {
  const settings = useAppStore((s) => s.settings)!
  const composerMode = useAppStore((s) => s.composerMode)
  const composerPrompt = useAppStore((s) => s.composerPrompt)
  const composerAttachments = useAppStore((s) => s.composerAttachments)
  const imageSize = useAppStore((s) => s.imageSize)
  const imageQuality = useAppStore((s) => s.imageQuality)
  const imageBackground = useAppStore((s) => s.imageBackground)
  const imageCount = useAppStore((s) => s.imageCount)
  const imageNegativePrompt = useAppStore((s) => s.imageNegativePrompt)
  const imageSeed = useAppStore((s) => s.imageSeed)
  const activeTextTasks = useAppStore((s) => s.activeTextTasks)
  const activeImageTasks = useAppStore((s) => s.activeImageTasks)

  const setComposerMode = useAppStore((s) => s.setComposerMode)
  const setControlMode = useAppStore((s) => s.setControlMode)
  const setComposerPrompt = useAppStore((s) => s.setComposerPrompt)
  const addAttachments = useAppStore((s) => s.addAttachments)
  const updateAttachment = useAppStore((s) => s.updateAttachment)
  const removeAttachment = useAppStore((s) => s.removeAttachment)
  const setImageOptions = useAppStore((s) => s.setImageOptions)
  const setSessionModels = useAppStore((s) => s.setSessionModels)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const sendTextMessage = useAppStore((s) => s.sendTextMessage)
  const sendImageGeneration = useAppStore((s) => s.sendImageGeneration)
  const abortSessionTasks = useAppStore((s) => s.abortSessionTasks)
  const stopSubAgent = useAppStore((s) => s.stopSubAgent)
  const referenceOriginalImages = useAppStore((s) => s.referenceOriginalImages)
  const showToast = useAppStore((s) => s.showToast)

  const locale = settings.locale
  const isAndroid = window.aritsia.platform === 'android'

  const [attachMenuOpen, setAttachMenuOpen] = useState(false)
  const [wsFilePickerOpen, setWsFilePickerOpen] = useState(false)
  const [hoveredPsdId, setHoveredPsdId] = useState<string | null>(null)
  const [extractingPsdId, setExtractingPsdId] = useState<string | null>(null)
  const [gifModalAttachment, setGifModalAttachment] = useState<AttachmentItem | null>(null)
  const [selectionAttachment, setSelectionAttachment] = useState<AttachmentItem | null>(null)
  const [officeAttachment, setOfficeAttachment] = useState<AttachmentItem | null>(null)
  const [customSizeOpen, setCustomSizeOpen] = useState(false)
  const [customW, setCustomW] = useState(1024)
  const [customH, setCustomH] = useState(1024)
  const [showAdvancedImgOpts, setShowAdvancedImgOpts] = useState(false)
  const [batchModalOpen, setBatchModalOpen] = useState(false)
  const [workflowModalOpen, setWorkflowModalOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [importing, setImporting] = useState(false)

  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const negTextareaRef = useRef<HTMLTextAreaElement | null>(null)

  useAndroidBackHandler(customSizeOpen, () => setCustomSizeOpen(false))
  useAndroidBackHandler(attachMenuOpen, () => setAttachMenuOpen(false))
  useAndroidBackHandler(wsFilePickerOpen, () => setWsFilePickerOpen(false))
  useAndroidBackHandler(Boolean(gifModalAttachment), () => setGifModalAttachment(null))
  useAndroidBackHandler(Boolean(officeAttachment), () => setOfficeAttachment(null))

  // Compact auto-expanding textarea height with smooth vertical scroll above max height
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxH = 152
    const nextH = Math.min(el.scrollHeight, maxH)
    el.style.height = `${Math.max(24, nextH)}px`
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden'
  }, [composerPrompt, composerMode])

  // Auto-expanding Negative Prompt textarea matching the positive prompt box (Item #38)
  useEffect(() => {
    const el = negTextareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxH = 120
    const nextH = Math.min(el.scrollHeight, maxH)
    el.style.height = `${Math.max(24, nextH)}px`
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden'
  }, [imageNegativePrompt, showAdvancedImgOpts, composerMode])

  const isInstantSubAgent = activeSubAgent?.mode === 'instant'
  const effectiveAgentTaskKey = activeSubAgent ? activeSubAgent.id : session?.id || ''
  const isStreamingText = session
    ? Boolean(activeTextTasks[effectiveAgentTaskKey]) || activeSubAgent?.status === 'running'
    : false
  const isGeneratingImg = session ? Boolean(activeImageTasks[session.id]) : false
  const isBusyForCurrentMode = composerMode === 'text' ? isStreamingText : isGeneratingImg

  const providers = settings.providers || []
  const currentProviderId =
    composerMode === 'text'
      ? activeSubAgent?.selectedTextProviderId ||
        session?.selectedTextProviderId ||
        settings.defaultTextProviderId ||
        providers[0]?.id ||
        ''
      : activeSubAgent?.selectedImageProviderId ||
        session?.selectedImageProviderId ||
        settings.defaultImageProviderId ||
        providers[0]?.id ||
        ''

  const currentModel =
    composerMode === 'text'
      ? activeSubAgent?.selectedTextModel || session?.selectedTextModel || settings.defaultTextModel
      : activeSubAgent?.selectedImageModel || session?.selectedImageModel || settings.defaultImageModel

  // Item #8: Default reasoning effort is unselected (''), never forced to 'medium'
  const currentEffort =
    session?.selectedReasoningEffort !== undefined
      ? session.selectedReasoningEffort
      : (settings.reasoningEffort ?? '')
  const currentControlMode = session?.controlMode || settings.controlMode || 'read_only'

  const importFilePaths = async (paths: string[]) => {
    const valid = paths.filter((p) => p && isSupportedArtFile(p))
    if (valid.length === 0) return
    setImporting(true)
    try {
      const inspected: AttachmentItem[] = []
      for (const p of valid) {
        const item = await window.aritsia.art.inspectFile(p)
        inspected.push(item)
      }
      addAttachments(inspected)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const handlePickLocalFiles = async () => {
    setAttachMenuOpen(false)
    const files = await window.aritsia.dialog.pickArtFiles(primaryFolder)
    if (files.length > 0) {
      await importFilePaths(files)
    }
  }

  const handlePickPhotos = async () => {
    setAttachMenuOpen(false)
    try {
      const paths = await window.aritsia.dialog.pickImages?.()
      if (paths?.length) await importFilePaths(paths)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const dropped = Array.from(e.dataTransfer.files || [])
    const paths = dropped.map((f) => window.aritsia.getPathForFile(f)).filter(Boolean)
    if (paths.length > 0) {
      await importFilePaths(paths)
    }
  }

  const handleModelSelect = async (
    model: string,
    reasoningEffort?: string,
    providerId?: string
  ) => {
    if (session) {
      await setSessionModels(
        session.id,
        composerMode === 'text'
          ? {
              selectedTextModel: model,
              ...(providerId ? { selectedTextProviderId: providerId } : {}),
              ...(reasoningEffort !== undefined ? { selectedReasoningEffort: reasoningEffort } : {})
            }
          : {
              selectedImageModel: model,
              ...(providerId ? { selectedImageProviderId: providerId } : {})
            }
      )
      showToast(t(locale, 'modelNextTurnHint'))
    } else {
      await updateSettings(
        composerMode === 'text'
          ? {
              defaultTextModel: model,
              ...(providerId ? { defaultTextProviderId: providerId } : {}),
              ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
            }
          : {
              defaultImageModel: model,
              ...(providerId ? { defaultImageProviderId: providerId } : {})
            }
      )
    }
  }

  const handleSubmit = async () => {
    if (isInstantSubAgent) return
    if (composerMode === 'text') {
      await sendTextMessage()
    } else {
      await sendImageGeneration()
    }
  }

  const openPsdHover = (id: string) => {
    if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current)
    setHoveredPsdId(id)
  }

  const scheduleClosePsdHover = (id: string) => {
    // Item #37: Cannot close PSD popover while extracting layers!
    if (extractingPsdId === id) return
    if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current)
    hoverCloseTimer.current = setTimeout(() => {
      setHoveredPsdId((curr) => (extractingPsdId === curr ? curr : null))
    }, 260)
  }

  const openCustomSizeModal = () => {
    const match = /^(\d+)x(\d+)$/i.exec(imageSize)
    if (match) {
      setCustomW(Number(match[1]) || 1024)
      setCustomH(Number(match[2]) || 1024)
    } else {
      setCustomW(1024)
      setCustomH(1024)
    }
    setCustomSizeOpen(true)
  }

  const applyCustomSize = () => {
    const w = Math.max(256, Math.min(4096, Math.round(customW || 1024)))
    const h = Math.max(256, Math.min(4096, Math.round(customH || 1024)))
    setImageOptions({ size: `${w}x${h}` })
    setCustomSizeOpen(false)
  }

  const sizeLabel =
    imageSize === 'auto'
      ? t(locale, 'sizeAuto')
      : imageSize.replace('x', '×')

  const qualityOptions = [
    { value: 'auto', label: t(locale, 'qualityAuto') },
    { value: 'low', label: t(locale, 'qualityLow') },
    { value: 'medium', label: t(locale, 'qualityMedium') },
    { value: 'high', label: t(locale, 'qualityHigh') }
  ]
  const qualityLabel =
    qualityOptions.find((o) => o.value === imageQuality)?.label || t(locale, 'qualityAuto')

  const bgOptions = [
    { value: 'auto', label: t(locale, 'bgAuto') },
    { value: 'transparent', label: t(locale, 'bgTransparent') },
    { value: 'opaque', label: t(locale, 'bgOpaque') }
  ]
  const bgLabel = bgOptions.find((o) => o.value === imageBackground)?.label || t(locale, 'bgAuto')

  // Item #29: Up to 10 images; Chinese uses "1张".."10张", English uses "×1".."×10"
  const countOptions = Array.from({ length: 10 }, (_, idx) => {
    const n = idx + 1
    return {
      value: String(n),
      label: locale === 'zh_CN' ? `${n}${t(locale, 'countSuffix')}` : `×${n}`
    }
  })
  const countLabel =
    locale === 'zh_CN' ? `${imageCount}${t(locale, 'countSuffix')}` : `×${imageCount}`

  const sizeOptions = PRESET_SIZES.map((s) => ({
    value: s,
    label: s === 'auto' ? t(locale, 'sizeAuto') : s.replace('x', '×')
  }))

  // Resolve latest version of the active selection / office attachment from composerAttachments
  const liveSelectionAttachment = selectionAttachment
    ? composerAttachments.find((a) => a.id === selectionAttachment.id) || selectionAttachment
    : null
  const liveOfficeAttachment = officeAttachment
    ? composerAttachments.find((a) => a.id === officeAttachment.id) || officeAttachment
    : null

  return (
    <div
      data-no-sidebar-swipe="true"
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return
        setDragOver(false)
      }}
      onDrop={handleDrop}
      className="px-2.5 sm:px-4 pb-2.5 sm:pb-3.5 pt-1.5 shrink-0 relative"
    >
      {/* Clean single-layer Antigravity Composer */}
      {isInstantSubAgent && activeSubAgent ? (
        <div className="w-full max-w-[980px] mx-auto rounded-2xl bg-[#141419] border border-white/[0.08] px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-[12.5px] text-ag-secondary min-w-0">
            <Lock className="w-4 h-4 text-ag-muted shrink-0" />
            <span className="truncate">{t(locale, 'subAgentInstantLocked')}</span>
          </div>
          {session && activeSubAgent.status === 'running' && (
            <button
              type="button"
              onClick={() => void stopSubAgent(session.id, activeSubAgent.id)}
              className="h-8 px-3 rounded-full bg-red-500/20 hover:bg-red-500/30 border border-red-400/35 text-red-200 text-[12px] flex items-center gap-1.5 transition shrink-0"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{t(locale, 'subAgentStopBtn')}</span>
            </button>
          )}
        </div>
      ) : (
      <div
        className={`w-full max-w-[980px] mx-auto rounded-2xl bg-[#16161b] border transition-all shadow-composer ${
          dragOver ? 'border-white/40 ring-1 ring-white/25' : 'border-white/[0.09]'
        }`}
      >
        {dragOver && (
          <div className="px-4 py-2 text-[12px] text-white/90 border-b border-ag-border flex items-center gap-2">
            <Upload className="w-3.5 h-3.5" />
            <span>{t(locale, 'dropFilesHint')}</span>
          </div>
        )}

        {/* Attachment Chips Strip */}
        {(composerAttachments.length > 0 || importing) && (
          <div className="px-3.5 pt-3 pb-1 flex flex-wrap gap-2">
            {composerAttachments.map((att) => {
              const isPsd = att.kind === 'psd'
              const isOffice = att.kind === 'office'
              const isAnimatedGif = att.kind === 'image' && att.isAnimatedGif
              const hasRenderableImg = isOffice
                ? Boolean(att.officeInfo?.previewPath)
                : Boolean(att.selection?.extractedPath || att.path)
              const previewSrc = hasRenderableImg
                ? window.aritsia.toFileUrl(
                    isOffice
                      ? att.officeInfo?.previewPath || ''
                      : att.selection?.extractedPath || att.path
                  )
                : ''
              const OfficeIcon =
                att.officeInfo?.category === 'excel'
                  ? FileSpreadsheet
                  : att.officeInfo?.category === 'powerpoint'
                    ? Presentation
                    : FileText

              return (
                <div
                  key={att.id}
                  onMouseEnter={() => !isAndroid && isPsd && openPsdHover(att.id)}
                  onMouseLeave={() => !isAndroid && isPsd && scheduleClosePsdHover(att.id)}
                  className="relative group flex items-center gap-2.5 pl-2 pr-2.5 py-1.5 rounded-xl bg-ag-elevated border border-ag-border hover:border-ag-borderStrong max-w-[min(300px,84vw)] transition"
                >
                  <div className="w-10 h-10 rounded-lg bg-checkerboard border border-white/10 overflow-hidden flex items-center justify-center shrink-0">
                    {previewSrc ? (
                      <img
                        src={previewSrc}
                        alt={att.name}
                        className="w-full h-full object-contain"
                      />
                    ) : isOffice ? (
                      <OfficeIcon className="w-5 h-5 text-sky-400" />
                    ) : (
                      <Layers className="w-4 h-4 text-ag-secondary" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] text-white font-medium truncate" title={att.name}>
                      {att.name}
                    </div>
                    <div className="flex items-center flex-wrap gap-1 mt-0.5">
                      {isOffice && att.officeInfo && (
                        <>
                          <span
                            className={`px-1 py-0.2 rounded text-[9.5px] font-semibold uppercase ${
                              att.officeInfo.category === 'excel'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : att.officeInfo.category === 'powerpoint'
                                  ? 'bg-orange-500/15 text-orange-300'
                                  : 'bg-sky-500/15 text-sky-300'
                            }`}
                          >
                            {att.officeInfo.format}
                          </span>
                          <span className="text-[10px] text-ag-muted">
                            {att.officeInfo.category === 'excel'
                              ? t(locale, 'officeUnitSheets', { count: att.officeInfo.pageCount })
                              : att.officeInfo.category === 'powerpoint'
                                ? t(locale, 'officeUnitSlides', { count: att.officeInfo.pageCount })
                                : t(locale, 'officeUnitPages', { count: att.officeInfo.pageCount })}
                          </span>
                        </>
                      )}
                      {att.width && att.height && (
                        <span className="text-[10px] text-ag-muted">
                          {att.width}×{att.height}
                        </span>
                      )}
                      {att.is8BitPng && (
                        <span className="px-1 py-0.2 rounded bg-amber-400/15 text-amber-300 text-[9.5px]">
                          {t(locale, 'badge8BitPng')}
                        </span>
                      )}
                      {att.hasAlpha && !att.is8BitPng && (
                        <span className="px-1 py-0.2 rounded bg-emerald-400/15 text-emerald-300 text-[9.5px]">
                          {t(locale, 'badgeAlpha')}
                        </span>
                      )}
                      {isAnimatedGif && (
                        <span className="px-1 py-0.2 rounded bg-purple-400/15 text-purple-300 text-[9.5px]">
                          {t(locale, 'badgeAnimatedGif', { count: att.frameCount || 1 })}
                        </span>
                      )}
                      {att.kind === 'psd_layer' && (
                        <span className="px-1 py-0.2 rounded bg-white/10 text-ag-text text-[9.5px]">
                          {att.psdApplyStyles ? 'PSD·FX' : 'PSD·Raw'}
                        </span>
                      )}
                      {(att.selection || att.selectionMaskDataUrl) && (
                        <span className="px-1 py-0.2 rounded bg-ag-accent/20 text-ag-accent text-[9.5px]">
                          {att.selection?.submissionMode === 'inpaint_mask'
                            ? t(locale, 'selectionInpaintBadge')
                            : t(locale, 'selectionReadyBadge')}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 mt-1">
                      {isPsd && (
                        <button
                          type="button"
                          onClick={() =>
                            setHoveredPsdId((curr) =>
                              curr === att.id && extractingPsdId !== att.id ? null : att.id
                            )
                          }
                          className="text-[10.5px] text-ag-accent hover:underline flex items-center gap-0.5"
                        >
                          <Layers className="w-3 h-3" />
                          <span>{t(locale, 'psdHoverHint')}</span>
                        </button>
                      )}
                      {isOffice && (
                        <button
                          type="button"
                          onClick={() => setOfficeAttachment(att)}
                          className="text-[10.5px] text-ag-accent hover:underline flex items-center gap-0.5 whitespace-nowrap"
                        >
                          <OfficeIcon className="w-3 h-3" />
                          <span>{t(locale, 'officePreviewEditBtn')}</span>
                        </button>
                      )}
                      {isAnimatedGif && (
                        <button
                          type="button"
                          onClick={() => setGifModalAttachment(att)}
                          className="text-[10.5px] text-purple-300 hover:underline flex items-center gap-0.5"
                        >
                          <Film className="w-3 h-3" />
                          <span>{t(locale, 'gifDisassembleBtn')}</span>
                        </button>
                      )}
                      {!isPsd && !isOffice && (
                        <button
                          type="button"
                          onClick={() => setSelectionAttachment(att)}
                          className="text-[10.5px] text-ag-secondary hover:text-white flex items-center gap-0.5"
                        >
                          <Crop className="w-3 h-3" />
                          <span>{t(locale, 'editSelectionBtn')}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={extractingPsdId === att.id}
                    onClick={() => removeAttachment(att.id)}
                    className="self-start p-0.5 rounded text-ag-muted hover:text-white hover:bg-white/10 disabled:opacity-30"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>

                  {isPsd && hoveredPsdId === att.id && (
                    <div
                      onMouseEnter={() => openPsdHover(att.id)}
                      onMouseLeave={() => scheduleClosePsdHover(att.id)}
                      className="absolute bottom-full left-0 pb-2 z-50"
                    >
                      <PsdLayerPopover
                        attachment={att}
                        workspaceId={workspaceId}
                        sessionId={session?.id || 'draft'}
                        onExtractingChange={(busy) =>
                          setExtractingPsdId(busy ? att.id : null)
                        }
                        onExtracted={(extractedLayers) => {
                          addAttachments(extractedLayers)
                        }}
                        onClose={() => {
                          if (extractingPsdId !== att.id) setHoveredPsdId(null)
                        }}
                      />
                    </div>
                  )}
                </div>
              )
            })}

            {importing && (
              <div className="px-3 py-2 rounded-xl bg-ag-elevated border border-ag-border text-[12px] text-ag-secondary flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                <span>Parsing...</span>
              </div>
            )}
          </div>
        )}

        {/* Compact Auto-Expanding Scrollable Textarea */}
        <div className="px-3.5 pt-2 pb-1">
          <textarea
            ref={textareaRef}
            rows={1}
            value={composerPrompt}
            onChange={(e) => setComposerPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (!isBusyForCurrentMode) void handleSubmit()
              }
            }}
            placeholder={
              composerMode === 'text'
                ? t(locale, 'composerPlaceholderText')
                : t(locale, 'composerPlaceholderImage')
            }
            className="w-full resize-none bg-transparent text-[13.5px] leading-[1.55] text-white placeholder:text-ag-muted focus:outline-none min-h-[24px] max-h-[152px]"
          />

          {/* Item #38: "更多设置" — Negative Prompt styled identically to Positive Prompt, plus Random Seed on its own line */}
          {composerMode === 'image' && (showAdvancedImgOpts || imageNegativePrompt || imageSeed !== undefined) && (
            <div className="mt-2 pt-2 border-t border-white/[0.06] space-y-2">
              <textarea
                ref={negTextareaRef}
                rows={1}
                value={imageNegativePrompt}
                onChange={(e) => setImageOptions({ negativePrompt: e.target.value })}
                placeholder={
                  locale === 'zh_CN'
                    ? '负向提示词（例如：低质量、多余手指、模糊、水印...）'
                    : 'Negative prompt (e.g. blurry, extra fingers, watermark...)'
                }
                className="w-full resize-none bg-transparent text-[13.5px] leading-[1.55] text-white placeholder:text-ag-muted focus:outline-none min-h-[24px] max-h-[120px]"
              />
              <div className="pt-1.5 border-t border-white/[0.05] flex items-center gap-2.5">
                <span className="text-[12px] text-ag-secondary shrink-0">
                  {locale === 'zh_CN' ? '随机种子' : 'Random Seed'}
                </span>
                <input
                  type="number"
                  value={imageSeed ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim()
                    setImageOptions({ seed: raw === '' ? undefined : Number(raw) })
                  }}
                  placeholder={locale === 'zh_CN' ? '留空为随机' : 'Leave blank for random'}
                  className="w-44 px-2.5 py-1 rounded-lg bg-ag-bg border border-white/[0.08] text-[12px] text-white placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/50"
                />
              </div>
            </div>
          )}
        </div>

        {/* Android Image Mode: Dedicated row for Image Model & Generation Settings (tablet & phone) */}
        {isAndroid && composerMode === 'image' && (
          <div className="px-2.5 pt-1 pb-1 border-t border-white/[0.06] flex items-center gap-1 flex-wrap">
            <ModelSelectorPopover
              mode={composerMode}
              providers={providers}
              currentProviderId={currentProviderId}
              selectedModel={currentModel}
              selectedReasoningEffort={currentEffort}
              modelProfiles={settings.modelProfiles || {}}
              onSelect={handleModelSelect}
            />
            <div className="flex items-center gap-0.5 flex-wrap">
              <OptionPill
                label={sizeLabel}
                value={imageSize}
                options={sizeOptions}
                onChange={(val) => setImageOptions({ size: val })}
                onCustomClick={openCustomSizeModal}
                customOptionLabel={t(locale, 'sizeCustom')}
              />
              <OptionPill
                label={qualityLabel}
                value={imageQuality}
                options={qualityOptions}
                onChange={(val) =>
                  setImageOptions({ quality: val as ImageGenerationParams['quality'] })
                }
              />
              <OptionPill
                label={bgLabel}
                value={imageBackground}
                options={bgOptions}
                onChange={(val) =>
                  setImageOptions({ background: val as ImageGenerationParams['background'] })
                }
              />
              <OptionPill
                label={countLabel}
                value={String(imageCount)}
                options={countOptions}
                onChange={(val) => setImageOptions({ n: Number(val) })}
              />
              <button
                type="button"
                onClick={() => setShowAdvancedImgOpts((v) => !v)}
                className={`h-7 px-2 rounded-lg text-[11px] transition whitespace-nowrap ${
                  showAdvancedImgOpts || imageNegativePrompt || imageSeed !== undefined
                    ? 'bg-ag-accent/15 text-ag-accent'
                    : 'text-ag-muted hover:text-white hover:bg-white/[0.07]'
                }`}
              >
                {locale === 'zh_CN' ? '更多设置' : 'More Settings'}
              </button>
            </div>
          </div>
        )}

        {/* Narrow Phone (<640px) Text Mode: Dedicated compact model selector row so bottom action bar stays on 1 clean row */}
        {isAndroid && composerMode === 'text' && (
          <div className="sm:hidden px-2.5 pt-1 pb-0.5 border-t border-white/[0.06] flex items-center">
            <ModelSelectorPopover
              mode={composerMode}
              providers={providers}
              currentProviderId={currentProviderId}
              selectedModel={currentModel}
              selectedReasoningEffort={currentEffort}
              modelProfiles={settings.modelProfiles || {}}
              onSelect={handleModelSelect}
            />
          </div>
        )}

        {/* Bottom Action Row: [+][文本|生图] ... [权限设置][发送/生成] always stays on one tidy row */}
        <div
          className={`px-2.5 pb-2 pt-0.5 flex items-center justify-between gap-1.5 sm:gap-2 ${
            isAndroid ? 'flex-nowrap' : 'flex-wrap md:flex-nowrap'
          }`}
        >
          {/* Left Controls */}
          <div className="flex items-center gap-1 min-w-0 flex-1 flex-nowrap">
            {/* + Attach Button */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setAttachMenuOpen((v) => !v)}
                className="w-7 h-7 rounded-lg hover:bg-white/[0.07] text-ag-secondary hover:text-white flex items-center justify-center transition"
                title={t(locale, 'attachFile')}
              >
                <Plus className="w-4 h-4" />
              </button>

              {attachMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setAttachMenuOpen(false)}
                  />
                  <div className="absolute bottom-full left-0 mb-2 w-[200px] bg-ag-elevated border border-ag-borderStrong rounded-xl shadow-panel py-1.5 z-50">
                    <button
                      type="button"
                      onClick={handlePickLocalFiles}
                      className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-white/[0.06] flex items-center gap-2"
                    >
                      <Upload className="w-3.5 h-3.5 text-ag-secondary" />
                      <span>{t(locale, 'attachFile')}</span>
                    </button>
                    {isAndroid && window.aritsia.dialog.pickImages && (
                      <button
                        type="button"
                        onClick={() => void handlePickPhotos()}
                        className="w-full min-h-11 px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-white/[0.06] flex items-center gap-2"
                      >
                        <ImageIcon className="w-3.5 h-3.5 text-ag-secondary" />
                        <span>{locale === 'zh_CN' ? '从相册添加' : 'Add from Photos'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false)
                        setWsFilePickerOpen(true)
                      }}
                      className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-white/[0.06] flex items-center gap-2"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-ag-secondary" />
                      <span>{t(locale, 'browseWorkspaceFiles')}</span>
                    </button>
                    {/* Item #3: Batch Art & Workflow tucked cleanly into the + menu */}
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false)
                        setWorkflowModalOpen(true)
                      }}
                      className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-white/[0.06] flex items-center gap-2 border-t border-white/[0.06] mt-1 pt-2"
                    >
                      <Workflow className="w-3.5 h-3.5 text-ag-accent" />
                      <span>{locale === 'zh_CN' ? '工作流' : 'Workflows'}</span>
                    </button>
                    {!isAndroid && (
                      <button
                        type="button"
                        onClick={() => {
                          setAttachMenuOpen(false)
                          setBatchModalOpen(true)
                        }}
                        className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-white/[0.06] flex items-center gap-2"
                      >
                        <Layers className="w-3.5 h-3.5 text-ag-secondary" />
                        <span>{locale === 'zh_CN' ? '批处理' : 'Batch Art'}</span>
                      </button>
                    )}
                    {session && (
                      <button
                        type="button"
                        onClick={() => {
                          setAttachMenuOpen(false)
                          referenceOriginalImages(session.id)
                        }}
                        className="w-full px-3 py-2 text-left text-[12.5px] text-ag-accent hover:bg-white/[0.06] flex items-center gap-2 border-t border-white/[0.06] mt-1 pt-2"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>{t(locale, 'referenceOriginalBtn')}</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Text / Image Mode Compact Switch */}
            <div className="h-7 flex items-center p-0.5 rounded-lg bg-ag-bg border border-white/[0.07] shrink-0">
              <button
                type="button"
                onClick={() => setComposerMode('text')}
                className={`h-6 px-2 rounded-md text-[12px] flex items-center gap-1 transition whitespace-nowrap ${
                  composerMode === 'text'
                    ? 'bg-white/[0.12] text-white font-medium'
                    : 'text-ag-muted hover:text-ag-text'
                }`}
              >
                <MessageSquare className="w-3 h-3" />
                <span>{t(locale, 'modeText')}</span>
              </button>
              <button
                type="button"
                onClick={() => setComposerMode('image')}
                className={`h-6 px-2 rounded-md text-[12px] flex items-center gap-1 transition whitespace-nowrap ${
                  composerMode === 'image'
                    ? 'bg-white/[0.12] text-white font-medium'
                    : 'text-ag-muted hover:text-ag-text'
                }`}
              >
                <Sparkles className="w-3 h-3" />
                <span>{t(locale, 'modeImage')}</span>
              </button>
            </div>

            {/* Inline Model Selector (Desktop all modes; Android tablet >=640px text mode only) */}
            {(!isAndroid || composerMode === 'text') && (
              <div className={isAndroid ? 'hidden sm:flex items-center min-w-0' : 'flex items-center min-w-0'}>
                <ModelSelectorPopover
                  mode={composerMode}
                  providers={providers}
                  currentProviderId={currentProviderId}
                  selectedModel={currentModel}
                  selectedReasoningEffort={currentEffort}
                  modelProfiles={settings.modelProfiles || {}}
                  onSelect={handleModelSelect}
                />
              </div>
            )}

            {/* Desktop Image Generation Controls (Android renders these on their own dedicated row above) */}
            {!isAndroid && composerMode === 'image' && (
              <div className="flex items-center gap-0.5 shrink-0">
                <OptionPill
                  label={sizeLabel}
                  value={imageSize}
                  options={sizeOptions}
                  onChange={(val) => setImageOptions({ size: val })}
                  onCustomClick={openCustomSizeModal}
                  customOptionLabel={t(locale, 'sizeCustom')}
                />

                <OptionPill
                  label={qualityLabel}
                  value={imageQuality}
                  options={qualityOptions}
                  onChange={(val) =>
                    setImageOptions({ quality: val as ImageGenerationParams['quality'] })
                  }
                />

                <OptionPill
                  label={bgLabel}
                  value={imageBackground}
                  options={bgOptions}
                  onChange={(val) =>
                    setImageOptions({ background: val as ImageGenerationParams['background'] })
                  }
                />

                <OptionPill
                  label={countLabel}
                  value={String(imageCount)}
                  options={countOptions}
                  onChange={(val) => setImageOptions({ n: Number(val) })}
                />

                <button
                  type="button"
                  onClick={() => setShowAdvancedImgOpts((v) => !v)}
                  className={`h-7 px-2 rounded-lg text-[11px] transition whitespace-nowrap ${
                    showAdvancedImgOpts || imageNegativePrompt || imageSeed !== undefined
                      ? 'bg-ag-accent/15 text-ag-accent'
                      : 'text-ag-muted hover:text-white hover:bg-white/[0.07]'
                  }`}
                  title={locale === 'zh_CN' ? '更多设置（负向提示词、随机种子）' : 'More settings (negative prompt, seed)'}
                >
                  {locale === 'zh_CN' ? '更多设置' : 'More Settings'}
                </button>
              </div>
            )}
          </div>

          {/* Right Side: Control Mode Pill + Send/Generate button strictly separated & never overlapping */}
          <div className="shrink-0 flex items-center gap-1.5 pl-0 md:pl-2 ml-auto bg-[#16161b] relative z-10">
            <ControlModeSelector
              value={currentControlMode}
              onChange={(mode) => void setControlMode(mode)}
            />

            {isBusyForCurrentMode && session ? (
              <button
                type="button"
                onClick={() => {
                  if (activeSubAgent) {
                    void stopSubAgent(session.id, activeSubAgent.id)
                  } else {
                    void abortSessionTasks(session.id)
                  }
                }}
                className="h-8 px-3 rounded-full bg-red-500/20 hover:bg-red-500/30 border border-red-400/35 text-red-200 text-[12px] flex items-center gap-1.5 transition whitespace-nowrap"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{t(locale, 'stopBtn')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!composerPrompt.trim() && composerAttachments.length === 0}
                aria-label={t(locale, composerMode === 'image' ? 'generateBtn' : 'sendBtn')}
                title={t(locale, composerMode === 'image' ? 'generateBtn' : 'sendBtn')}
                className="ag-primary-button size-9 rounded-full disabled:opacity-40 flex items-center justify-center transition shrink-0"
              >
                <ArrowUp className="w-4 h-4 stroke-[2.2]" />
              </button>
            )}
          </div>
        </div>
      </div>
      )}

      {/* Custom Size Dialog — Single rounded card + Custom NumberInput (Items #2 & #6) */}
      {customSizeOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-[360px] rounded-2xl bg-[#15151a] border border-white/[0.11] shadow-panel p-5 animate-ag-fade-up">
            <div className="flex items-center justify-between mb-4">
              <h4 className="text-[15px] font-medium text-white">
                {t(locale, 'customSizeTitle')}
              </h4>
              <button
                type="button"
                onClick={() => setCustomSizeOpen(false)}
                className="p-1 rounded-lg text-ag-muted hover:text-white hover:bg-white/[0.06]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 mb-5">
              <div>
                <label className="block text-[12px] text-ag-secondary mb-1.5">
                  {t(locale, 'customWidthLabel')}
                </label>
                <NumberInput
                  min={256}
                  max={4096}
                  step={64}
                  value={customW}
                  onChange={(v) => setCustomW(v ?? 1024)}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[12px] text-ag-secondary mb-1.5">
                  {t(locale, 'customHeightLabel')}
                </label>
                <NumberInput
                  min={256}
                  max={4096}
                  step={64}
                  value={customH}
                  onChange={(v) => setCustomH(v ?? 1024)}
                  className="w-full"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCustomSizeOpen(false)}
                className="px-3.5 py-1.5 rounded-lg text-[12.5px] text-ag-secondary hover:text-white hover:bg-white/[0.06]"
              >
                {t(locale, 'cancel')}
              </button>
              <button
                type="button"
                onClick={applyCustomSize}
                className="px-4 py-1.5 rounded-full bg-white text-[#09090b] font-medium text-[12.5px] hover:bg-white/90"
              >
                {t(locale, 'confirm')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sub-modals */}
      <WorkspaceFilePicker
        open={wsFilePickerOpen}
        workspaceId={workspaceId}
        onClose={() => setWsFilePickerOpen(false)}
        onSelectPaths={importFilePaths}
      />

      <GifFrameModal
        open={Boolean(gifModalAttachment)}
        attachment={gifModalAttachment}
        workspaceId={workspaceId}
        sessionId={session?.id || 'draft'}
        onClose={() => setGifModalAttachment(null)}
        onAttachFrames={(frames) => addAttachments(frames)}
      />

      <SelectionEditorModal
        open={Boolean(liveSelectionAttachment)}
        attachment={liveSelectionAttachment}
        workspaceId={workspaceId}
        sessionId={session?.id || 'draft'}
        onClose={() => setSelectionAttachment(null)}
        onSaveMaskDraft={(attId, maskDataUrl, draftOptions) => {
          updateAttachment(attId, {
            selectionMaskDataUrl: maskDataUrl,
            selectionDraftOptions: draftOptions
          })
        }}
        onApplied={(attId, selInfo, maskDataUrl, draftOptions) => {
          updateAttachment(attId, {
            selection: selInfo,
            selectionMaskDataUrl: maskDataUrl,
            selectionDraftOptions: draftOptions
          })
        }}
      />

      <DocumentStudioModal
        open={Boolean(liveOfficeAttachment)}
        attachment={liveOfficeAttachment}
        workspaceId={workspaceId}
        sessionId={session?.id || 'draft'}
        onClose={() => setOfficeAttachment(null)}
        onAttachScreenshot={async (imgPath) => {
          await importFilePaths([imgPath])
          setOfficeAttachment(null)
        }}
      />

      {/* Item #3: Batch Art Pipeline & Workflow Modals launched from the + menu */}
      <BatchArtModal
        key={`${workspaceId}:${session?.id || 'draft'}`}
        open={batchModalOpen}
        workspaceId={workspaceId}
        sessionId={session?.id || 'draft'}
        imageProviderId={session?.selectedImageProviderId || settings.defaultImageProviderId}
        imageModel={session?.selectedImageModel || settings.defaultImageModel}
        imageSize={imageSize}
        imageQuality={imageQuality}
        imageBackground={imageBackground}
        onClose={() => setBatchModalOpen(false)}
      />

      <WorkflowTemplatesModal
        open={workflowModalOpen}
        onClose={() => setWorkflowModalOpen(false)}
        onLaunchWorkflow={(tpl) => {
          setComposerMode('text')
          setComposerPrompt(compileWorkflowToPrompt(tpl))
          if (tpl.controlMode !== 'unrestricted') {
            void setControlMode(tpl.controlMode)
          }
          showToast(
            locale === 'zh_CN'
              ? `已加载工作流：${tpl.name}`
              : `Loaded workflow: ${tpl.name}`
          )
        }}
      />
    </div>
  )
}
