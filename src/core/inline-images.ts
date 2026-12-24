import { recordAsset, taskFor } from './task-run'
import type { GeneratedImageItem, ImageReceipt } from '@shared/types'
import type { TextTurnOptions } from './text-turn'

/** Responses can close between output_item.done and response.completed. Start the file write at the former. */
export class InlineImages {
  private readonly seen = new Set<string>()
  private readonly pending: Array<Promise<GeneratedImageItem | undefined>> = []
  private failure?: unknown
  private published = false

  private readonly price: number | null

  constructor(private readonly options: TextTurnOptions, private readonly attempt: number) {
    this.price = taskFor(options.signal)?.price ?? null
  }

  final(item: Record<string, unknown>, index: number, event: string) {
    if (item.type !== 'image_generation_call' || typeof item.result !== 'string' || !item.result) return false
    const key = String(item.id || index)
    if (!this.seen.has(key)) {
      this.seen.add(key)
      this.write(item.result, 'final', event, this.seen.size, String(item.revised_prompt || '') || undefined)
    }
    return true
  }

  preview(data: string, index: number) {
    this.write(data, 'preview', 'response.image_generation_call.partial_image', index)
  }

  private write(data: string, stage: ImageReceipt['stage'], event: string, index: number, revisedPrompt?: string) {
    const { saveInlineImage, requestId, model } = this.options
    if (!saveInlineImage) return
    const receipt = { requestId, model, event, index, stage, receivedAt: Date.now(), attempt: this.attempt }
    this.pending.push(Promise.resolve().then(async () => {
      const path = await saveInlineImage(data)
      const file = { id: 'img_' + crypto.randomUUID(), path, revisedPrompt, receipt }
      recordAsset(this.options.signal, requestId, file, this.price)
      if (!this.published) {
        const { sessionId, agentId, itemId } = this.options
        this.options.emit({ type: 'partial_image', imagePath: path, partialIndex: index, requestId, sessionId, agentId, itemId,
          imageId: file.id, imageReceipt: receipt, images: [file] })
      }
      return file
    }).catch((error) => { this.failure = error; return undefined }))
  }

  async publish(results: GeneratedImageItem[], failed: boolean) {
    if (this.published) return
    const files = await Promise.all(this.pending)
    this.published = true
    const { requestId, sessionId, agentId, itemId, signal, generatedImages, emit } = this.options
    const interrupted = failed || signal.aborted || !!this.failure
    for (const file of files) {
      if (!file?.receipt || (!interrupted && file.receipt.stage === 'preview')) continue
      if (interrupted) file.receipt.outcome = signal.aborted ? 'aborted' : 'failed'
      results.push(file)
      generatedImages?.set(file.id, file)
      emit({ type: 'inline_image', requestId, sessionId, agentId, itemId, imageId: file.id,
        imagePath: file.path, revisedPrompt: file.revisedPrompt, imageReceipt: file.receipt })
    }
    if (!failed && this.failure) throw this.failure
  }
}
