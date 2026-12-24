import type {
  BudgetLimits,
  ControlMode,
  McpServerConfig,
  SubAgentMode
} from './types'
import { CONTROL_MODE_ORDER, isOfficeWriteTool, OFFICE_WRITE_TOOLS } from './agent-tools'

// The legacy prompt action is below every writing mode, but is not a selectable tier.
const permissionOrder: readonly ControlMode[] = ['read_only', 'fill_prompt', ...CONTROL_MODE_ORDER.slice(1)]

export function getControlModeRank(mode: ControlMode): number {
  const idx = permissionOrder.indexOf(mode)
  return idx >= 0 ? idx : 0
}

export function isAssistedReviewMode(mode: ControlMode): boolean {
  return mode === 'assisted_review' || mode === 'accelerate'
}

/**
 * S04: SubAgent permission attenuation.
 * - A child SubAgent can NEVER exceed its parent agent's ControlMode.
 * - An 'instant' SubAgent is strictly capped at 'fill_prompt' (read-only inspection, no autonomous
 *   image generation / Adobe writes / unrestricted external filesystem access).
 */
export function attenuateSubAgentMode(
  parentMode: ControlMode,
  subAgentMode: SubAgentMode,
  requestedMode?: ControlMode
): ControlMode {
  const parentRank = getControlModeRank(parentMode)
  let capRank = parentRank

  if (subAgentMode === 'instant') {
    capRank = Math.min(capRank, getControlModeRank('fill_prompt'))
  }
  if (requestedMode) {
    capRank = Math.min(capRank, getControlModeRank(requestedMode))
  }
  return permissionOrder[Math.max(0, capRank)] || 'read_only'
}

export const SENSITIVE_WRITE_TOOLS = new Set([
  'adobe_run_jsx',
  'adobe_invoke_plugin',
  'illustrator_draw_shapes',
  'photoshop_modify_layers',
  'adobe_place_image',
  ...OFFICE_WRITE_TOOLS,
  'copy_generated_image_to_workspace',
  'generate_image'
])

export interface ToolAuthorizationInput {
  toolName: string
  controlMode: ControlMode
  allowedBuiltInTools: string[]
  isMcpTool: boolean
  mcpServer?: McpServerConfig
  mcpRawToolName?: string
  workspaceAllowedMcpTools?: string[]
  taintedByUntrustedData?: boolean
  dryRunHighRiskTools?: boolean
  twoPhaseWorkspaceWrites?: boolean
  budgetLimits?: BudgetLimits
  toolCallsThisTurn: number
  generatedImagesThisTurn: number
  estimatedSessionCost?: number
}

export interface ToolAuthorizationDecision {
  allowed: boolean
  requiresConfirmation: boolean
  reason?: string
  riskLevel: 'low' | 'medium' | 'high'
  circuitBreakerTripped?: boolean
}

/**
 * S04 / S05 / S07: Deterministic, LLM-independent authorization engine evaluated
 * before EVERY built-in or external MCP tool invocation.
 */
export function evaluateToolAuthorization(
  input: ToolAuthorizationInput
): ToolAuthorizationDecision {
  const {
    toolName,
    controlMode,
    allowedBuiltInTools,
    isMcpTool,
    mcpServer,
    mcpRawToolName,
    workspaceAllowedMcpTools,
    taintedByUntrustedData,
    dryRunHighRiskTools,
    twoPhaseWorkspaceWrites,
    budgetLimits,
    toolCallsThisTurn,
    generatedImagesThisTurn,
    estimatedSessionCost
  } = input

  // 1. Read-only mode permits zero tool calls
  if (controlMode === 'read_only' || (controlMode === 'fill_prompt' && isMcpTool)) {
    return {
      allowed: false,
      requiresConfirmation: false,
      riskLevel: 'low',
      reason: controlMode === 'read_only' ? 'All tool invocations are blocked in Read-Only mode.' : 'Prompt preparation cannot call MCP tools.'
    }
  }

  // 2. Circuit breakers (S04 / F10)
  const maxTools = budgetLimits?.maxToolCallsPerTask ?? 0
  if (maxTools > 0 && toolCallsThisTurn >= maxTools) {
    return {
      allowed: false,
      requiresConfirmation: false,
      riskLevel: 'high',
      circuitBreakerTripped: true,
      reason: `Task circuit breaker tripped: reached maximum tool calls (${maxTools}).`
    }
  }

  if (toolName === 'generate_image') {
    const maxImages = budgetLimits?.maxImagesPerTask ?? 0
    if (maxImages > 0 && generatedImagesThisTurn >= maxImages) {
      return {
        allowed: false,
        requiresConfirmation: true,
        riskLevel: 'medium',
        circuitBreakerTripped: true,
        reason: `Image budget limit reached (${maxImages} images in this task). User approval required to continue.`
      }
    }
  }

  if (
    budgetLimits?.maxCostPerSession &&
    budgetLimits.maxCostPerSession > 0 &&
    typeof estimatedSessionCost === 'number' &&
    estimatedSessionCost >= budgetLimits.maxCostPerSession
  ) {
    return {
      allowed: false,
      requiresConfirmation: true,
      riskLevel: 'high',
      circuitBreakerTripped: true,
      reason: `Session financial budget reached ($${estimatedSessionCost.toFixed(3)} >= $${budgetLimits.maxCostPerSession.toFixed(2)}).`
    }
  }

  const assisted = isAssistedReviewMode(controlMode)
  // Unrestricted skips automatic prompts. Explicit write policies and MCP trust
  // restrictions still apply, and external input remains visible in the risk level.
  const promptForExternalInput = controlMode !== 'unrestricted' && taintedByUntrustedData

  // 3. MCP Trust Manager & Workspace Whitelist (S07 / F13)
  if (isMcpTool) {
    if (!mcpServer || !mcpServer.enabled) {
      return {
        allowed: false,
        requiresConfirmation: false,
        riskLevel: 'high',
        reason: `MCP server for tool "${toolName}" is disabled or missing.`
      }
    }
    const trust = mcpServer.trustLevel || 'trusted'
    if (trust === 'untrusted') {
      return {
        allowed: false,
        requiresConfirmation: false,
        riskLevel: 'high',
        reason: `MCP server "${mcpServer.name}" is marked Untrusted. Change trust level in Settings before invoking.`
      }
    }
    if (
      trust === 'restricted' &&
      Array.isArray(mcpServer.allowedTools) &&
      mcpServer.allowedTools.length > 0
    ) {
      const rawName = mcpRawToolName || toolName
      if (!mcpServer.allowedTools.includes(rawName) && !mcpServer.allowedTools.includes(toolName)) {
        return {
          allowed: false,
          requiresConfirmation: false,
          riskLevel: 'high',
          reason: `MCP tool "${rawName}" is not in the Restricted allowlist for server "${mcpServer.name}".`
        }
      }
    }
    if (Array.isArray(workspaceAllowedMcpTools) && workspaceAllowedMcpTools.length > 0) {
      const rawName = mcpRawToolName || toolName
      if (
        !workspaceAllowedMcpTools.includes(toolName) &&
        !workspaceAllowedMcpTools.includes(rawName) &&
        !workspaceAllowedMcpTools.includes(mcpServer.id)
      ) {
        return {
          allowed: false,
          requiresConfirmation: false,
          riskLevel: 'medium',
          reason: `MCP tool "${rawName}" is excluded by the active Workspace MCP whitelist.`
        }
      }
    }

    const needsConfirm = Boolean(assisted || promptForExternalInput || dryRunHighRiskTools || trust === 'restricted')
    return {
      allowed: true,
      requiresConfirmation: needsConfirm,
      riskLevel: taintedByUntrustedData ? 'high' : 'medium',
      reason: promptForExternalInput
        ? 'External MCP tool requested after reading untrusted document/tool data.'
        : undefined
    }
  }

  // 4. Built-in tool gating
  if (!allowedBuiltInTools.includes(toolName)) {
    return {
      allowed: false,
      requiresConfirmation: false,
      riskLevel: 'medium',
      reason: `Tool "${toolName}" is not permitted in control mode "${controlMode}".`
    }
  }

  if (controlMode === 'auto_generate' && isOfficeWriteTool(toolName)) {
    return { allowed: true, requiresConfirmation: false, riskLevel: 'medium' }
  }

  if (assisted && (isOfficeWriteTool(toolName) || ['illustrator_draw_shapes', 'photoshop_modify_layers', 'adobe_place_image'].includes(toolName))) {
    return { allowed: true, requiresConfirmation: true, riskLevel: 'medium', reason: 'Review the planned workspace or document changes.' }
  }

  // 5. Custom JSX and plugins retain their high-risk classification in every mode.
  if (toolName === 'adobe_run_jsx' || toolName === 'adobe_invoke_plugin') {
    const requiresConfirmation = controlMode !== 'unrestricted' || dryRunHighRiskTools === true
    return {
      allowed: true,
      requiresConfirmation,
      riskLevel: 'high',
      reason: requiresConfirmation ? 'Custom Adobe ExtendScript JSX execution requires explicit review and approval.' : undefined
    }
  }

  if ((toolName === 'export_office_document' || toolName === 'copy_generated_image_to_workspace') && twoPhaseWorkspaceWrites) {
    return {
      allowed: true,
      requiresConfirmation: true,
      riskLevel: 'medium',
      reason: toolName === 'export_office_document'
        ? 'Confirm before committing the Office working copy as a separate workspace file.'
        : 'Confirm before saving the generated image as a workspace file.'
    }
  }

  // 6. Sensitive write tools under Prompt Injection taint or Dry Run mode (S05 / F15)
  const isSensitive = SENSITIVE_WRITE_TOOLS.has(toolName)
  if (isSensitive && (promptForExternalInput || dryRunHighRiskTools)) {
    return {
      allowed: true,
      requiresConfirmation: true,
      riskLevel: taintedByUntrustedData ? 'high' : 'medium',
      reason: promptForExternalInput
        ? `Sensitive tool "${toolName}" triggered after reading untrusted external document/MCP content.`
        : `Dry Run confirmation enabled for "${toolName}".`
    }
  }

  return {
    allowed: true,
    requiresConfirmation: false,
    riskLevel: !isSensitive ? 'low' : taintedByUntrustedData ? 'high' : 'medium'
  }
}
