import { setImmediate as yieldToMain } from 'node:timers/promises'
import type { TextSseEvent } from '../core/text-turn'

// A single data line can contain a multi-megabyte image. Only scan new bytes,
// and join the line once when the delimiter arrives, including across CRLF splits.
export async function* iterateSseEvents(
  body: ReadableStream<Uint8Array>, signal?: AbortSignal, drainSignal?: AbortSignal
): AsyncGenerator<TextSseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const fragments: string[] = []
  let event: string | undefined
  let data: string[] = []
  let skipLF = false
  let finished = false
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  drainSignal?.addEventListener('abort', cancel, { once: true })
  const acceptLine = (end: string) => {
    const line = fragments.length ? fragments.join('') + end : end
    fragments.length = 0
    if (line.startsWith('event:')) event = line.slice(6).trim()
    if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5))
    if (line) return
    const frame = data.length ? { event, data: data.join('\n') } : undefined
    data = []
    event = undefined
    return frame
  }

  try {
    let bytes = 0
    let started = performance.now()
    while (!signal?.aborted && !drainSignal?.aborted) {
      const { done, value } = await reader.read()
      if (signal?.aborted || drainSignal?.aborted) break
      if (done) {
        finished = true
        if (fragments.length) acceptLine(decoder.decode())
        const last = acceptLine('')
        if (last) yield last
        break
      }
      // Buffered reads can resolve in consecutive microtasks. Give Electron
      // time for native restore/paint/input events even on a saturated stream.
      bytes += value.byteLength
      if (bytes >= 512 * 1024 || performance.now() - started >= 8) {
        await yieldToMain()
        if (signal?.aborted || drainSignal?.aborted) break
        started = performance.now()
        bytes = 0
      }
      const chunk = decoder.decode(value, { stream: true })
      if (!chunk) continue
      const newline = /\r\n|[\r\n]/g
      let start = skipLF && chunk[0] === '\n' ? 1 : 0
      newline.lastIndex = start
      skipLF = chunk.endsWith('\r')
      for (let match = newline.exec(chunk); match; match = newline.exec(chunk)) {
        const frame = acceptLine(chunk.slice(start, match.index))
        start = newline.lastIndex
        if (frame) {
          yield frame
          if (signal?.aborted || drainSignal?.aborted) return
        }
      }
      if (start < chunk.length) fragments.push(chunk.slice(start))
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    drainSignal?.removeEventListener('abort', cancel)
    if (!finished) cancel()
    reader.releaseLock()
  }
}
