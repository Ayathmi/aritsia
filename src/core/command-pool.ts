interface QueuedCommand {
  resources: string[]
  start: (slot: number) => void
  cancel: (reason: Error) => void
}

/**
 * A worker slot runs at most one command. Two jobs touching the same resources
 * keep arrival order, while an unrelated job may use a free slot immediately.
 * Dispatched native writes hold their resources until the host returns.
 */
export class CommandPool {
  private readonly waiting: QueuedCommand[] = []
  private readonly locked = new Set<string>()
  private readonly idle: number[]

  constructor(size: number) {
    this.idle = Array.from({ length: size }, (_, i) => size - 1 - i)
  }

  run<T>(resources: string[], work: (slot: number) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      signal?.throwIfAborted()
      const abort = () => {
        const index = this.waiting.indexOf(job)
        if (index < 0) return
        this.waiting.splice(index, 1)
        job.cancel(signal!.reason)
        this.drain()
      }
      const job: QueuedCommand = {
        resources,
        cancel: (reason) => {
          signal?.removeEventListener('abort', abort)
          reject(reason)
        },
        start: (slot) => {
          signal?.removeEventListener('abort', abort)
          const execute = async () => {
            try {
              resolve(await work(slot))
            } catch (err) {
              reject(err)
            } finally {
              for (const key of resources) this.locked.delete(key)
              this.idle.push(slot)
              this.drain()
            }
          }
          void execute()
        }
      }
      signal?.addEventListener('abort', abort, { once: true })
      this.waiting.push(job)
      this.drain()
    })
  }

  cancelWaiting(reason: Error): void {
    for (const job of this.waiting.splice(0)) job.cancel(reason)
  }

  private drain(): void {
    const blocked = new Set(this.locked)
    for (let i = 0; i < this.waiting.length && this.idle.length;) {
      const job = this.waiting[i]
      const busy = job.resources.some((key) => blocked.has(key))
      for (const key of job.resources) blocked.add(key)
      if (busy) {
        i++
        continue
      }
      this.waiting.splice(i, 1)
      for (const key of job.resources) this.locked.add(key)
      job.start(this.idle.pop()!)
    }
  }
}

export function pythonCommandResources(
  method: string,
  params: Record<string, unknown>,
  canonicalize: (file: string) => string = (file) => file
): string[] {
  const resources = new Set<string>()
  // A visible strip may contain many 4K originals. Leave the other worker
  // slots free for live generation and editing while decoding the strip.
  if (method === 'render_album_thumbnail') resources.add('album-thumbnail')
  const addFile = (value: unknown) => {
    if (typeof value !== 'string' || !value) return
    const file = canonicalize(value).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase()
    // The editing API identifies a working copy by UUID, readers use its path.
    const working = /(?:^|\/)aritsia office\/([0-9a-f]{32})(?:\/|$)/.exec(file)
    resources.add(working ? 'copy:' + working[1] : file)
  }
  for (const [key, value] of Object.entries(params)) {
    if (key.endsWith('_path') || key === 'output_dir') addFile(value)
    if (key.endsWith('_paths') && Array.isArray(value)) value.forEach(addFile)
    if (key === 'image_sources' && value && typeof value === 'object') Object.values(value).forEach(addFile)
  }
  if (typeof params.working_copy_id === 'string') resources.add('copy:' + params.working_copy_id.toLowerCase())
  if (params.workspace_root) {
    if (params.workspace_file) addFile(String(params.workspace_root) + '/' + params.workspace_file)
    const output = params.output_name || params.target_name
    if (output) addFile(String(params.workspace_root) + '/' + output)
    if (method === 'copy_generated_image_to_workspace' || method === 'export_office_working_document') {
      // The Python worker may derive an output name from the source document.
      resources.add('publish:' + canonicalize(String(params.workspace_root)).toLowerCase())
    }
  }
  return [...resources]
}
