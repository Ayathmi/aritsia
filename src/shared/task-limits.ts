import type { AppSettings, BudgetLimits } from './types'
import type { TaskPlan } from './agent-task'

/** Empty count fields inherit the parent budget. Only a positive count imposes a ceiling. */
export function taskCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function taskLimits(global?: BudgetLimits, workspace?: BudgetLimits): BudgetLimits {
  return {
    ...global, ...workspace,
    maxToolCallsPerTask: taskCount(workspace?.maxToolCallsPerTask) ?? taskCount(global?.maxToolCallsPerTask),
    maxImagesPerTask: taskCount(workspace?.maxImagesPerTask) ?? taskCount(global?.maxImagesPerTask)
  }
}

export function planLimits(base: BudgetLimits | undefined, plan?: TaskPlan): BudgetLimits {
  return {
    ...base,
    maxTokensPerTask: plan?.maxTokens ?? base?.maxTokensPerTask,
    maxToolCallsPerTask: taskCount(plan?.maxCalls) ?? taskCount(base?.maxToolCallsPerTask),
    maxImagesPerTask: taskCount(plan?.targetImages) ?? taskCount(base?.maxImagesPerTask),
    maxCostPerSession: plan?.maxUSD ?? base?.maxCostPerSession
  }
}

export function validTaskQuotas(plan: TaskPlan) {
  return [plan.targetImages, plan.maxCalls, plan.maxTokens, plan.batchSize].every(n => n === undefined || taskCount(n)) &&
    (plan.batchSize === undefined || plan.batchSize <= 50) &&
    (plan.maxUSD === undefined || (Number.isFinite(plan.maxUSD) && plan.maxUSD > 0)) &&
    (plan.perImageUSD === undefined || (Number.isFinite(plan.perImageUSD) && plan.perImageUSD >= 0))
}

/** Through v1.0.25, desktop wrote these two implicit limits into every new config. */
export function desktopBudgetFromDisk(config: Partial<AppSettings>) {
  const limits = config.budgetLimits
  if (!config.budgetLimitsVersion && limits?.maxToolCallsPerTask === 30 && limits.maxImagesPerTask === 10 &&
      Object.keys(limits).length === 2) return undefined
  return limits
}
