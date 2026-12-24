import type { GeneratedImageItem, ImageGenEvent, TextStreamEvent } from '@shared/types'

/** Tool events contain a cumulative list for one invocation, inline events a single file.
 * Paths remain stable when metadata arrives, even if concurrent tools reuse image indices. */
export function mergeLiveImages(previous: GeneratedImageItem[] = [], event: ImageGenEvent | TextStreamEvent) {
  const images = new Map(previous.map(image => [image.path, image]))
  for (const image of event.images || []) images.set(image.path, image)
  if (event.imagePath && !images.has(event.imagePath)) {
    images.set(event.imagePath, {
      id: 'imageId' in event && event.imageId || event.imagePath,
      path: event.imagePath,
      receipt: 'imageReceipt' in event ? event.imageReceipt : undefined
    })
  }
  return [...images.values()]
}

/** Completing one tool must leave other in-flight previews attached to the same assistant. */
export function removeFinishedImages(previous: GeneratedImageItem[] | undefined, finished: GeneratedImageItem[]) {
  if (!previous?.length) return
  const paths = new Set(finished.map(image => image.path))
  const requests = new Set(finished.map(image => image.receipt?.requestId).filter(Boolean))
  const remaining = previous.filter(image => !paths.has(image.path) &&
    !(image.receipt && requests.has(image.receipt.requestId)))
  return remaining.length ? remaining : undefined
}
