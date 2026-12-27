import { expect, it, vi } from 'vitest'
import { iterateSseEvents } from '../src/main/sse'

function chunked(source: string, size: number) {
  const bytes = new TextEncoder().encode(source)
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close()
      controller.enqueue(bytes.subarray(offset, offset + size))
      offset += size
    }
  })
}

it.each([1, 2, 7, 1024])('frames split UTF-8, CRLF, multiline events and an unterminated final event (%i bytes)', async size => {
  const input = ': ping\r\nevent: preview\r\ndata: 图片\r\ndata:  next\r\n\r\ndata:b\r\rdata: [DONE]'
  const frames = []
  for await (const frame of iterateSseEvents(chunked(input, size))) frames.push(frame)
  expect(frames).toEqual([{ event: 'preview', data: '图片\n next' }, { data: 'b' }, { data: '[DONE]' }])
})

it('lets native window events run before an already-buffered large image frame completes', async () => {
  const b64 = 'A'.repeat(3 * 1024 * 1024)
  const stream = chunked('data: {"partial_image_b64":"' + b64 + '"}\n\n', 4096)
  let processed = false
  setImmediate(() => { processed = true })
  const frames = []
  for await (const frame of iterateSseEvents(stream)) {
    expect(processed).toBe(true)
    frames.push(JSON.parse(frame.data).partial_image_b64)
  }
  expect(frames).toEqual([b64])
  expect(stream.locked).toBe(false)
})

it('stops waiting for a partial frame on abort without treating it as JSON', async () => {
  const controller = new AbortController()
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode('data: {"partial_image_b64":"AAA')) },
    cancel
  })
  const frame = iterateSseEvents(body, controller.signal).next()
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  expect((await frame).done).toBe(true)
  expect(cancel).toHaveBeenCalledOnce()
  expect(body.locked).toBe(false)
})
