const reasons = new Map<string, [string, string]>([
  ['manual_pause', ['用户请求暂停', 'Manual pause']],
  ['tool_budget', ['已到工具调用上限', 'Tool call limit reached']],
  ['image_budget', ['超出生图额度', 'Image budget exceeded']],
  ['token_budget', ['已到 Token 上限', 'Token limit reached']],
  ['cost_budget', ['预计费用超出预算', 'Estimated cost exceeds the budget']],
  ['missing_price', ['请补充预估图像单价', 'Enter the estimated price per image']],
  ['interrupted', ['任务中断，进度已保存', 'Task interrupted, progress saved']],
  ['review_progress', ['请核对剩余步骤', 'Review remaining steps']]
])

export function taskReason(reason: string, zh: boolean): string {
  return reasons.get(reason)?.[zh ? 0 : 1] ?? reason
}
