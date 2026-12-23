import type { GeneratedImageItem } from '@shared/types'

export function imageReceiptLabel(image: GeneratedImageItem, isZh: boolean) {
  const info = image.receipt
  if (!info) return ''
  const stage = info.stage === 'preview' ? (isZh ? '预览帧' : 'Preview') : (isZh ? '成图' : 'Final')
  const outcome = info.outcome && (isZh
    ? { retry: '重试前', aborted: '中止前', failed: '失败前' }[info.outcome]
    : { retry: 'Before retry', aborted: 'Before stop', failed: 'Before failure' }[info.outcome])
  return [isZh ? `第 ${info.attempt} 次请求` : `Attempt ${info.attempt}`, stage + ' ' + info.index, outcome,
    new Date(info.receivedAt).toLocaleTimeString(isZh ? 'zh-CN' : 'en-US')].filter(Boolean).join(' · ')
}
