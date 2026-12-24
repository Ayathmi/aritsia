interface Call { name: string; arguments: string }

// Unknown external effects are ordering barriers. Independent reads share a lane,
// edits to any single working copy or Adobe host must follow submission order.
function lane(call: Call, reads?: ReadonlySet<string>): string | undefined {
  if (reads?.has(call.name)) return ''
  if (/^(list_workspace_files|inspect_art_file|get_office_editing_guide|inspect_office_doc|read_office_structure|list_generated_images|generate_image|spawn_subagent)$/.test(call.name)) return ''
  if (call.name === 'edit_office_document' || call.name.startsWith('adobe_')) {
    let args
    try { args = JSON.parse(call.arguments) } catch { return }
    if (call.name === 'edit_office_document' && typeof args?.working_copy_id === 'string') return 'office:' + args.working_copy_id.toLowerCase()
    if (typeof args?.app === 'string') return 'adobe:' + args.app.toLowerCase()
  }
  if (call.name.startsWith('photoshop_')) return 'adobe:photoshop'
  if (call.name.startsWith('illustrator_')) return 'adobe:illustrator'
}

/** A free slot takes the next independent command immediately, including when a
 * sibling request is awaiting approval. Never send partial call groups upstream. */
export async function scheduleTools<T extends Call, R>(
  calls: T[], width: number, signal: AbortSignal, run: (call: T) => Promise<R>, reads?: ReadonlySet<string>
): Promise<R[]> {
  const results: R[] = []
  const keys = calls.map(c => lane(c, reads))
  for (let start = 0; start < calls.length;) {
    signal.throwIfAborted()
    const first = keys[start]
    let end = start + 1
    while (first !== undefined && end < calls.length && keys[end] !== undefined &&
      !!keys[end] === !!first) end++
    const pending = Array.from({ length: end - start }, (_, i) => start + i)
    const busy = new Set<string>()
    let failed = false
    const worker = async () => {
      while (!failed && pending.length) {
        signal.throwIfAborted()
        const next = pending.findIndex(i => !busy.has(keys[i] || ''))
        if (next < 0) return
        const i = pending.splice(next, 1)[0]
        const key = keys[i]
        if (key) busy.add(key)
        try { results[i] = await run(calls[i]) }
        catch (error) { failed = true; throw error }
        finally { if (key) busy.delete(key) }
      }
    }
    const workers = Array.from({ length: Math.max(1, Math.min(width, pending.length)) }, worker)
    const group = await Promise.allSettled(workers)
    for (const result of group) if (result.status === 'rejected') throw result.reason
    signal.throwIfAborted()
    start = end
  }
  return results
}
