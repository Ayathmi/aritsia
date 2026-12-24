import type { TaskPlan } from '@shared/agent-task'
import { taskFor } from './task-run'

export function saveTaskPlan(signal: AbortSignal | undefined, taskId: string, plan: TaskPlan): boolean {
  if (!signal || signal.aborted) return false
  const run = taskFor(signal)
  // A resumed task keeps its ID. Only its current root request can change the plan.
  if (!run || run.signal !== signal || run.task.id !== taskId) return false
  return run.savePlan(plan)
}
