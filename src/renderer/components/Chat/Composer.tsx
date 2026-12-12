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

interface ImageOptionProps {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
}

function ImageOption({ label, options, value, onChange }: ImageOptionProps): React.JSX.Element {
  return (
    <label className="ag-toolbar-action relative cursor-pointer" title={label}>
      <span aria-hidden>{options.find((option) => option.value === value)?.label}</span>
      <ChevronDown aria-hidden className="size-3 text-ag-muted" />
      <select
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  )
}

function PromptField(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const field = ref.current!
    field.style.height = 'auto'
    field.style.height = `${field.scrollHeight}px`
  }, [props.value])
  return <textarea {...props} rows={1} ref={ref} />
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
  useAndroidBackHandler(Boolean(hoveredPsdId), () => {
    if (!extractingPsdId) setHoveredPsdId(null)
  })
  useAndroidBackHandler(customSizeOpen, () => setCustomSizeOpen(false))
  useAndroidBackHandler(attachMenuOpen, () => setAttachMenuOpen(false))
  useAndroidBackHandler(wsFilePickerOpen, () => setWsFilePickerOpen(false))
  useAndroidBackHandler(Boolean(gifModalAttachment), () => setGifModalAttachment(null))
  useAndroidBackHandler(Boolean(officeAttachment), () => setOfficeAttachment(null))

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

  const currentEffort = session?.selectedReasoningEffort ?? settings.reasoningEffort ?? ''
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

  const qualityOptions = [
    { value: 'auto', label: t(locale, 'qualityAuto') },
    { value: 'low', label: t(locale, 'qualityLow') },
    { value: 'medium', label: t(locale, 'qualityMedium') },
    { value: 'high', label: t(locale, 'qualityHigh') }
  ]

  const bgOptions = [
    { value: 'auto', label: t(locale, 'bgAuto') },
    { value: 'transparent', label: t(locale, 'bgTransparent') },
    { value: 'opaque', label: t(locale, 'bgOpaque') }
  ]

  const countOptions = Array.from({ length: 10 }, (_, idx) => {
    const n = idx + 1
    return {
      value: String(n),
      label: locale === 'zh_CN' ? `${n}${t(locale, 'countSuffix')}` : `×${n}`
    }
  })

  const sizeOptions: ImageOptionProps['options'] = PRESET_SIZES.map((size) => ({
    value: size,
    label: size === 'auto' ? t(locale, 'sizeAuto') : size.replace('x', '×')
  }))
  if (!sizeOptions.some((size) => size.value === imageSize)) {
    sizeOptions.push({ value: imageSize, label: imageSize.replace('x', '×') })
  }
  sizeOptions.push({ value: 'custom', label: t(locale, 'sizeCustom') })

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
      className="flex min-h-0 max-h-[68dvh] flex-col px-2.5 sm:px-4 pb-2.5 sm:pb-3.5 pt-1.5 relative"
    >

      {isInstantSubAgent && activeSubAgent ? (
        <div className="w-full max-w-[980px] mx-auto border-t border-ag-border px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-[12.5px] text-ag-secondary min-w-0">
            <Lock className="w-4 h-4 text-ag-muted shrink-0" />
            <span className="truncate">{t(locale, 'subAgentInstantLocked')}</span>
          </div>
          {session && activeSubAgent.status === 'running' && (
            <button
              type="button"
              onClick={() => void stopSubAgent(session.id, activeSubAgent.id)}
              className="size-9 rounded-full bg-ag-danger/15 hover:bg-ag-danger/25 text-ag-danger flex items-center justify-center shrink-0"
              title={t(locale, 'subAgentStopBtn')}
            >
              <Square className="w-3 h-3 fill-current" />
              <span className="sr-only">{t(locale, 'subAgentStopBtn')}</span>
            </button>
          )}
        </div>
      ) : (
        <div
          className={`relative flex min-h-0 flex-col w-full max-w-[980px] mx-auto rounded-xl bg-ag-surface border focus-within:border-ag-accent/60 ${
            dragOver ? 'border-ag-accent ring-1 ring-ag-accent' : 'border-ag-borderStrong'
          }`}
        >
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            {dragOver && (
              <div className="px-4 py-2 text-[12px] text-white/90 border-b border-ag-border flex items-center gap-2">
                <Upload className="w-3.5 h-3.5" />
                <span>{t(locale, 'dropFilesHint')}</span>
              </div>
            )}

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
                      className="group flex items-center gap-2.5 pl-2 pr-2.5 py-1.5 rounded-md hover:bg-ag-hover max-w-[min(300px,84vw)] transition"
                    >
                      <div className="w-10 h-10 rounded bg-checkerboard overflow-hidden flex items-center justify-center shrink-0">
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
                          className={isAndroid
                            ? 'fixed inset-0 z-50 flex items-center justify-center bg-black/50'
                            : 'absolute bottom-full left-0 z-50 pb-2'}
                          onClick={() => !extractingPsdId && setHoveredPsdId(null)}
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
                  <div className="px-3 py-2 text-[12px] text-ag-secondary flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-ag-accent animate-pulse" />
                    <span>{locale === 'zh_CN' ? '正在读取附件…' : 'Loading attachments…'}</span>
                  </div>
                )}
              </div>
            )}

            <div className="px-3.5 pt-2 pb-1">
              <PromptField
                value={composerPrompt}
                onChange={(e) => setComposerPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (!isBusyForCurrentMode) void handleSubmit()
                  }
                }}
                placeholder={
                  composerMode === 'text'
                    ? t(locale, 'composerPlaceholderText')
                    : t(locale, 'composerPlaceholderImage')
                }
                className="w-full resize-none bg-transparent text-[13.5px] leading-[1.55] text-ag-text placeholder:text-ag-muted focus:outline-none min-h-[24px] max-h-[min(152px,23dvh)]"
              />

              {composerMode === 'image' && showAdvancedImgOpts && (
                <div className="mt-2 pt-2 border-t border-white/[0.06] space-y-2">
                  <PromptField
                    value={imageNegativePrompt}
                    onChange={(e) => setImageOptions({ negativePrompt: e.target.value })}
                    placeholder={
                      locale === 'zh_CN'
                        ? '负向提示词（例如：低质量、多余手指、模糊、水印...）'
                        : 'Negative prompt (e.g. blurry, extra fingers, watermark...)'
                    }
                    className="w-full resize-none bg-transparent text-[13.5px] leading-[1.55] text-ag-text placeholder:text-ag-muted focus:outline-none min-h-[24px] max-h-[min(120px,19dvh)]"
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
                      className="w-44 min-w-0 px-2.5 py-1 rounded-md bg-ag-bg border border-ag-border text-[12px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/50"
                    />
                  </div>
                </div>
              )}
            </div>

            {composerMode === 'image' && (
              <div className="px-2 flex flex-wrap items-center gap-x-0.5 border-t border-ag-border">
                <ImageOption
                  label={t(locale, 'sizeLabel')}
                  value={imageSize}
                  options={sizeOptions}
                  onChange={(size) => size === 'custom' ? openCustomSizeModal() : setImageOptions({ size })}
                />
                <ImageOption
                  label={t(locale, 'qualityLabel')}
                  value={imageQuality}
                  options={qualityOptions}
                  onChange={(quality) => setImageOptions({ quality: quality as ImageGenerationParams['quality'] })}
                />
                <ImageOption
                  label={t(locale, 'backgroundLabel')}
                  value={imageBackground}
                  options={bgOptions}
                  onChange={(background) => setImageOptions({ background: background as ImageGenerationParams['background'] })}
                />
                <ImageOption
                  label={t(locale, 'countLabel')}
                  value={String(imageCount)}
                  options={countOptions}
                  onChange={(n) => setImageOptions({ n: Number(n) })}
                />
                <button
                  type="button"
                  className="ag-toolbar-action"
                  aria-expanded={showAdvancedImgOpts}
                  onClick={() => setShowAdvancedImgOpts((open) => !open)}
                >
                  {locale === 'zh_CN' ? '更多设置' : 'More settings'}
                  {(imageNegativePrompt || imageSeed !== undefined) && <span className="size-1.5 rounded-full bg-ag-accent" />}
                </button>
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-x-1 px-2 pb-2 pt-0.5">
            <div className="flex items-center">
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  aria-expanded={attachMenuOpen}
                  className="ag-toolbar-action"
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
                    <div className="absolute bottom-full left-0 mb-2 w-[min(240px,88vw)] max-h-[50dvh] overflow-y-auto bg-ag-elevated border border-ag-borderStrong rounded-xl shadow-panel py-1.5 z-50">
                      <button
                        type="button"
                        onClick={handlePickLocalFiles}
                        className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-ag-hover flex items-center gap-2"
                      >
                        <Upload className="w-3.5 h-3.5 text-ag-secondary" />
                        <span>{t(locale, 'attachFile')}</span>
                      </button>
                      {isAndroid && window.aritsia.dialog.pickImages && (
                        <button
                          type="button"
                          onClick={() => void handlePickPhotos()}
                          className="w-full min-h-11 px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-ag-hover flex items-center gap-2"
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
                        className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-ag-hover flex items-center gap-2"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-ag-secondary" />
                        <span>{t(locale, 'browseWorkspaceFiles')}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setAttachMenuOpen(false)
                          setWorkflowModalOpen(true)
                        }}
                        className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-ag-hover flex items-center gap-2 border-t border-white/[0.06] mt-1 pt-2"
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
                          className="w-full px-3 py-2 text-left text-[12.5px] text-ag-text hover:bg-ag-hover flex items-center gap-2"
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

              <button
                type="button"
                aria-pressed={composerMode === 'text'}
                onClick={() => setComposerMode('text')}
                className="ag-toolbar-action"
                title={t(locale, 'modeText')}
              >
                <MessageSquare className="size-4" />
                <span className="sr-only min-[440px]:not-sr-only">{t(locale, 'modeText')}</span>
              </button>
              <button
                type="button"
                aria-pressed={composerMode === 'image'}
                onClick={() => setComposerMode('image')}
                className="ag-toolbar-action"
                title={t(locale, 'modeImage')}
              >
                <Sparkles className="size-4" />
                <span className="sr-only min-[440px]:not-sr-only">{t(locale, 'modeImage')}</span>
              </button>
            </div>
            <div className="order-first min-w-0 basis-full sm:order-none sm:flex-1">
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
            <div className="ml-auto flex items-center gap-1">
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
                  className="size-9 rounded-full bg-ag-danger/15 text-ag-danger hover:bg-ag-danger/25 flex items-center justify-center"
                  title={t(locale, 'stopBtn')}
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span className="sr-only">{t(locale, 'stopBtn')}</span>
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

      {customSizeOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-[360px] max-h-[85dvh] overflow-y-auto rounded-xl bg-ag-elevated border border-ag-border shadow-panel p-5 animate-ag-fade-up">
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
