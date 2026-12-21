import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Plus,
  ArrowUp,
  Sparkles,
  MessageSquare,
  Brain,
  Square,
  X,
  Layers,
  Film,
  Crop,
  FolderOpen,
  Upload,
  Scaling,
  RectangleHorizontal,
  RectangleVertical,
  SignalLow,
  SignalMedium,
  SignalHigh,
  Gem,
  Blend,
  SquareDashed,
  SlidersHorizontal,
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
import { isSupportedArtFile, resolveModelProfile } from '@shared/models'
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
import { AnchoredPopover } from '../ui/AnchoredPopover'
import { MenuSelect, type MenuOption } from '../ui/MenuSelect'
import { NumberInput } from '../ui/NumberInput'

interface ComposerProps {
  session: Session | null
  workspaceId: string
  primaryFolder?: string
  activeSubAgent?: SubAgentSession | null
}

const PRESET_SIZES = ['auto', '1024x1024', '1536x1024', '1024x1536'] as const

function PromptField(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  function resize() {
    const field = ref.current!
    field.style.height = 'auto'
    field.style.height = `${field.scrollHeight}px`
  }
  useLayoutEffect(resize, [props.value])
  useEffect(() => {
    const field = ref.current!
    let width = field.offsetWidth
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (field.offsetWidth === width) return
      width = field.offsetWidth
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(resize)
    })
    observer.observe(field)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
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
  const draftModels = useAppStore((s) => s.draftModels)
  const draftControlMode = useAppStore((s) => s.draftControlMode)
  const workspaceMode = useAppStore((s) => s.workspaces.find((ws) => ws.id === workspaceId)?.defaultControlMode)
  const sendTextMessage = useAppStore((s) => s.sendTextMessage)
  const sendImageGeneration = useAppStore((s) => s.sendImageGeneration)
  const abortSessionTasks = useAppStore((s) => s.abortSessionTasks)
  const stopSubAgent = useAppStore((s) => s.stopSubAgent)
  const referenceOriginalImages = useAppStore((s) => s.referenceOriginalImages)
  const showToast = useAppStore((s) => s.showToast)

  const locale = settings.locale
  const isAndroid = window.aritsia.platform === 'android'

  const attachTrigger = useRef<HTMLButtonElement>(null)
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
  const showAdvancedImgOpts = useAppStore((s) => s.advancedImageOptions)
  const setShowAdvancedImgOpts = useAppStore((s) => s.setAdvancedImageOptions)
  const [batchModalOpen, setBatchModalOpen] = useState(false)
  const [workflowModalOpen, setWorkflowModalOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [importing, setImporting] = useState(false)

  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useAndroidBackHandler(Boolean(hoveredPsdId), () => {
    if (!extractingPsdId) setHoveredPsdId(null)
  })
  useAndroidBackHandler(customSizeOpen, () => setCustomSizeOpen(false))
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

  const selection = session ?? draftModels
  const providers = settings.providers || []
  const currentProviderId =
    composerMode === 'text'
      ? activeSubAgent?.selectedTextProviderId ||
        selection.selectedTextProviderId ||
        settings.defaultTextProviderId ||
        providers[0]?.id ||
        ''
      : activeSubAgent?.selectedImageProviderId ||
        selection.selectedImageProviderId ||
        settings.defaultImageProviderId ||
        providers[0]?.id ||
        ''

  const currentModel =
    composerMode === 'text'
      ? activeSubAgent?.selectedTextModel || selection.selectedTextModel || settings.defaultTextModel
      : activeSubAgent?.selectedImageModel || selection.selectedImageModel || settings.defaultImageModel

  const currentEffort = activeSubAgent?.selectedReasoningEffort ?? selection.selectedReasoningEffort ?? settings.reasoningEffort ?? ''
  const reasoning = composerMode === 'text' ? resolveModelProfile(currentModel, settings.modelProfiles) : null
  const currentControlMode = (session ? session.controlMode : draftControlMode ?? workspaceMode) || settings.controlMode || 'read_only'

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
    const files = await window.aritsia.dialog.pickArtFiles(primaryFolder)
    if (files.length > 0) {
      await importFilePaths(files)
    }
  }

  const handlePickPhotos = async () => {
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

  const handleModelSelect = async (model: string, providerId: string) => {
    if (composerMode === 'text') {
      const profile = resolveModelProfile(model, settings.modelProfiles)
      const compatible = profile.supportsReasoning && profile.reasoningLevels.some((level) => level.apiValue === currentEffort)
      await setSessionModels(session?.id ?? null, {
        selectedTextModel: model,
        selectedTextProviderId: providerId,
        selectedReasoningEffort: compatible ? currentEffort : ''
      })
    } else {
      await setSessionModels(session?.id ?? null, { selectedImageModel: model, selectedImageProviderId: providerId })
    }
    if (session) showToast(t(locale, 'modelNextTurnHint'))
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

  const zh = locale === 'zh_CN'
  const shortQuality = { auto: zh ? '自动' : 'Auto', low: zh ? '低' : 'Low', medium: zh ? '中' : 'Med', high: zh ? '高' : 'High' }
  const shortBackground = { auto: zh ? '自动' : 'Auto', transparent: zh ? '透明' : 'Clear', opaque: zh ? '不透明' : 'Solid' }
  const qualityOptions = [
    { value: 'auto', label: t(locale, 'qualityAuto'), icon: <Sparkles size={15} aria-hidden /> },
    { value: 'low', label: t(locale, 'qualityLow'), icon: <SignalLow size={15} aria-hidden /> },
    { value: 'medium', label: t(locale, 'qualityMedium'), icon: <SignalMedium size={15} aria-hidden /> },
    { value: 'high', label: t(locale, 'qualityHigh'), icon: <SignalHigh size={15} aria-hidden /> }
  ]

  const bgOptions = [
    { value: 'auto', label: t(locale, 'bgAuto'), icon: <Sparkles size={15} aria-hidden /> },
    { value: 'transparent', label: t(locale, 'bgTransparent'), icon: <SquareDashed size={15} aria-hidden /> },
    { value: 'opaque', label: t(locale, 'bgOpaque'), icon: <Square size={15} aria-hidden /> }
  ]

  const countOptions = Array.from({ length: 10 }, (_, idx) => {
    const n = idx + 1
    return {
      value: String(n),
      label: locale === 'zh_CN' ? `${n}${t(locale, 'countSuffix')}` : `×${n}`
    }
  })

  const sizeIcons = [Sparkles, Square, RectangleHorizontal, RectangleVertical]
  const sizeOptions: MenuOption[] = PRESET_SIZES.map((size, i) => {
    const Icon = sizeIcons[i]
    return {
      value: size,
      label: size === 'auto' ? t(locale, 'sizeAuto') : size.replace('x', '×'),
      icon: <Icon size={15} aria-hidden />
    }
  })
  if (!sizeOptions.some((size) => size.value === imageSize)) {
    sizeOptions.push({ value: imageSize, label: imageSize.replace('x', '×'), icon: <Scaling size={15} aria-hidden /> })
  }
  sizeOptions.push({ value: 'custom', label: t(locale, 'sizeCustom'), icon: <Scaling size={15} aria-hidden /> })

  const attachActions = [
    { icon: Upload, label: t(locale, 'attachFile'), run: handlePickLocalFiles },
    ...(isAndroid && window.aritsia.dialog.pickImages
      ? [{ icon: ImageIcon, label: locale === 'zh_CN' ? '从相册添加' : 'Add from Photos', run: handlePickPhotos }]
      : []),
    { icon: FolderOpen, label: t(locale, 'browseWorkspaceFiles'), run: () => setWsFilePickerOpen(true) },
    { icon: Workflow, label: locale === 'zh_CN' ? '工作流' : 'Workflows', run: () => setWorkflowModalOpen(true) },
    ...(!isAndroid
      ? [{ icon: Layers, label: locale === 'zh_CN' ? '批处理' : 'Batch Art', run: () => setBatchModalOpen(true) }]
      : []),
    ...(session
      ? [{ icon: ImageIcon, label: t(locale, 'referenceOriginalBtn'), run: () => referenceOriginalImages(session.id) }]
      : [])
  ]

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
      className="ag-compose-area flex min-h-0 max-h-[68dvh] flex-col px-2.5 sm:px-4 pb-2.5 sm:pb-3.5 pt-1.5 relative"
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
        <div className="ag-compose-stack flex flex-col min-h-0 w-full max-w-[920px] mx-auto">
          {composerMode === 'image' && showAdvancedImgOpts && (
            <div className="ag-advanced-inputs">
              <PromptField
                value={imageNegativePrompt}
                aria-label={locale === 'zh_CN' ? '负向提示词' : 'Negative prompt'}
                onChange={(e) => setImageOptions({ negativePrompt: e.target.value })}
                placeholder={
                  locale === 'zh_CN'
                    ? '负向提示词（例如：低质量、多余手指、模糊、水印...）'
                    : 'Negative prompt (e.g. blurry, extra fingers, watermark...)'
                }
                className="w-full resize-none bg-transparent text-[15px] leading-[1.55] ag-negative-prompt focus:outline-none min-h-[24px] max-h-[min(120px,19dvh)]"
              />
              <div className="flex items-center gap-2.5">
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
                  placeholder={locale === 'zh_CN' ? '随机' : 'Random'}
                  aria-label={locale === 'zh_CN' ? '随机种子' : 'Random seed'}
                  className="w-28 min-w-0 px-2.5 py-1 rounded-md bg-ag-bg border border-ag-border text-[12px] text-ag-text placeholder:text-ag-muted focus:outline-none focus:border-ag-accent/50"
                />
              </div>
            </div>
          )}
          <div
            className={`ag-composer relative flex flex-col min-h-0 ${dragOver ? 'ag-drag-over' : ''}`}
          >
            <div className="ag-attachment-list min-h-0 overflow-y-auto overscroll-contain">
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
            </div>
            <div className="ag-input-row flex items-end">
              <div className="relative shrink-0">
                <button
                  type="button"
                  ref={attachTrigger}
                  aria-haspopup="menu"
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  aria-expanded={attachMenuOpen}
                  className="ag-attach ag-toolbar-action"
                  title={t(locale, 'attachFile')}
                >
                  <Plus className="w-4 h-4" />
                </button>

                {attachMenuOpen && (
                  <AnchoredPopover
                    anchorRef={attachTrigger}
                    label={t(locale, 'attachFile')}
                    role="menu"
                    side="top"
                    width={242}
                    onClose={() => setAttachMenuOpen(false)}
                    className="ag-menu-frame"
                  >
                    <div className="ag-menu-heading">{locale === 'zh_CN' ? '附件与工具' : 'Files & tools'}</div>
                    <div className="ag-menu-list">
                      {attachActions.map(({ icon: Icon, label, run }) => (
                        <button
                          key={label}
                          type="button"
                          role="menuitem"
                          data-menu-row
                          className="ag-menu-item"
                          onClick={() => {
                            setAttachMenuOpen(false)
                            attachTrigger.current!.focus({ preventScroll: true })
                            void run()
                          }}
                        >
                          <Icon size={15} aria-hidden />
                          {label}
                        </button>
                      ))}
                    </div>
                  </AnchoredPopover>
                )}
              </div>
              <div className="ag-prompts min-w-0 flex-1">
                <PromptField
                  value={composerPrompt}
                  aria-label={t(locale, composerMode === 'text' ? 'composerPlaceholderText' : 'composerPlaceholderImage')}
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
                  className="w-full resize-none bg-transparent text-[15px] leading-[1.55] text-ag-text placeholder:text-ag-muted focus:outline-none min-h-[24px] max-h-[min(152px,23dvh)]"
                />
              </div>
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
                  className="ag-stop size-9 rounded-full bg-ag-danger/15 text-ag-danger hover:bg-ag-danger/25 flex items-center justify-center"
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
          <div className="ag-composer-tools flex items-center shrink-0">
            <div className="ag-mode-buttons flex items-center">
              <button
                type="button"
                aria-pressed={composerMode === 'text'}
                onClick={() => setComposerMode('text')}
                className="ag-toolbar-action"
                title={t(locale, 'modeText')}
              >
                <MessageSquare className="size-4" />
                <span className="ag-mode-name">{t(locale, 'modeText')}</span>
              </button>
              <button
                type="button"
                aria-pressed={composerMode === 'image'}
                onClick={() => setComposerMode('image')}
                className="ag-toolbar-action"
                title={t(locale, 'modeImage')}
              >
                <Sparkles className="size-4" />
                <span className="ag-mode-name">{t(locale, 'modeImage')}</span>
              </button>
            </div>
            <div className="ag-model-picker min-w-0">
              <ModelSelectorPopover
                mode={composerMode}
                providers={providers}
                currentProviderId={currentProviderId}
                selectedModel={currentModel}
                onSelect={handleModelSelect}
              />
            </div>
            {reasoning?.supportsReasoning && (
              <MenuSelect
                compact
                side="top"
                className="ag-effort"
                triggerIcon={<Brain size={15} aria-hidden />}
                label={t(locale, 'reasoningMenuTitle')}
                valueClassName="ag-effort-name truncate"
                value={currentEffort}
                options={[
                  { value: '', label: locale === 'zh_CN' ? '自动思考' : 'Auto', detail: t(locale, 'reasoningEffortNone') },
                  ...reasoning.reasoningLevels.map(({ apiValue, label }) => ({ value: apiValue, label }))
                ]}
                onChange={(effort) => void setSessionModels(session?.id ?? null, { selectedReasoningEffort: effort })}
              />
            )}
            <div className="ml-auto">
              <ControlModeSelector
                value={currentControlMode}
                onChange={(mode) => void setControlMode(mode)}
              />
            </div>
          </div>
          {composerMode === 'image' && (
            <div className="ag-image-controls flex items-center gap-x-0.5 shrink-0">
              <MenuSelect
                compact
                side="top"
                label={t(locale, 'sizeLabel')}
                value={imageSize}
                options={sizeOptions}
                onChange={(size) => size === 'custom' ? openCustomSizeModal() : setImageOptions({ size })}
              />
              <MenuSelect
                compact
                side="top"
                label={t(locale, 'qualityLabel')}
                compactLabel={
                  <span className="ag-param-short">
                    <Gem size={14} aria-hidden />{shortQuality[imageQuality]}
                  </span>
                }
                valueClassName="ag-param-name truncate"
                value={imageQuality}
                options={qualityOptions}
                onChange={(quality) => setImageOptions({ quality: quality as ImageGenerationParams['quality'] })}
              />
              <MenuSelect
                compact
                side="top"
                label={t(locale, 'backgroundLabel')}
                compactLabel={
                  <span className="ag-param-short">
                    <Blend size={14} aria-hidden />{shortBackground[imageBackground]}
                  </span>
                }
                valueClassName="ag-param-name truncate"
                value={imageBackground}
                options={bgOptions}
                onChange={(background) => setImageOptions({ background: background as ImageGenerationParams['background'] })}
              />
              <MenuSelect
                compact
                side="top"
                label={t(locale, 'countLabel')}
                value={String(imageCount)}
                options={countOptions}
                onChange={(n) => setImageOptions({ n: Number(n) })}
              />
              <button
                type="button"
                className="ag-toolbar-action"
                aria-expanded={showAdvancedImgOpts}
                title={locale === 'zh_CN' ? '更多设置' : 'More settings'}
                onClick={() => setShowAdvancedImgOpts(!showAdvancedImgOpts)}
              >
                <SlidersHorizontal aria-hidden size={15} />
                <span className="ag-advanced-label">{locale === 'zh_CN' ? '更多设置' : 'More settings'}</span>
                {(imageNegativePrompt || imageSeed !== undefined) && <span className="size-1.5 rounded-full bg-ag-accent" />}
              </button>
            </div>
          )}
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
