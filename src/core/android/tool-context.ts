import type { NetworkRecorder } from '@shared/request-audit'
import type { ReviewUsage } from '../assisted-review'
import type { AritsiaBridge } from '@shared/bridge-types'
import type { AppSettings, ControlMode, GeneratedImageItem, IterationGoal, TimelineItem } from '@shared/types'
import type { SettingsStore } from './settings'

type TextTurn = Parameters<AritsiaBridge['openai']['sendText']>[0]

/** Per turn. A child gets its own history, generated images, budget counters and signal. */
export interface ToolContext {
  logAudit: SettingsStore['logAudit']
  audit?: NetworkRecorder
  recordUsage?: ReviewUsage
  reviewIntent?: string
  requestId: string
  workspaceId: string
  sessionId: string
  agentId: string
  itemId: string
  controlMode: ControlMode
  textProviderId?: string
  textModel: string
  imageProviderId?: string
  imageModel: string
  imageDefaults: NonNullable<TextTurn['imageDefaults']>
  settings: AppSettings
  history: TimelineItem[]
  officeAttachmentHistory?: TimelineItem[]
  generatedImages: Map<string, GeneratedImageItem>
  primaryPsdPath?: string
  currentGoal: IterationGoal | null
  generatedDir: string
  signal: AbortSignal
  generatedCountThisTurn: number
  protectedToolCallsThisTurn?: number
  officeContentRead?: boolean
}

export type ToolArgs = Record<string, unknown>

export interface ToolResult {
  ok: boolean
  summary: string
  payload: Record<string, unknown>
  previewImages?: string[]
}

export type ExecuteTool = (
  callId: string, toolName: string, rawArgs: string, ctx: ToolContext
) => Promise<ToolResult>
