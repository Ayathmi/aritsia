import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createConnection, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn() }))
vi.mock('electron', () => ({ dialog }))

type Evaluator = (script: string, done: (result: string) => void) => void
type Panel = Server & { disconnect(): void }
const { listen }: { listen: (code: string, evaluate: Evaluator) => Panel } =
  createRequire(import.meta.url)('../adobe/premiere-cep/server.js')
const source = 'var title = "序列 \\"A\\""\nvar path = "C:\\\\temp"; // 注释'
const evaluate = vi.fn<Evaluator>()
let panel: Panel
let directory: string
let jsx: string
let execute: typeof import('../src/main/premiere-host')['executePremiereScript']

async function openPanel(code: string) {
  panel = listen(code, evaluate)
  await once(panel, 'listening')
}

beforeEach(async () => {
  vi.resetModules()
  evaluate.mockReset()
  dialog.showMessageBox.mockReset().mockImplementation(async ({ message }) => {
    await openPanel(message)
    return { response: 0 }
  })
  directory = await mkdtemp(join(tmpdir(), 'aritsia-cep-'))
  jsx = join(directory, 'action.jsx')
  await writeFile(jsx, source)
  execute = (await import('../src/main/premiere-host')).executePremiereScript
})

afterEach(async () => {
  if (panel?.listening) panel.disconnect()
  await rm(directory, { recursive: true, force: true })
})

describe('Premiere Pro CEP pairing over local IPC', () => {
  it('delivers JSX verbatim, waits for evalScript, and reuses the paired panel', async () => {
    let finish!: (value: string) => void
    const entered = new Promise<void>((resolve) => evaluate.mockImplementation((_script, done) => {
      finish = done
      resolve()
    }))
    let completed = false
    const pending = execute(jsx, 2000).then(() => { completed = true })
    await entered
    expect(completed).toBe(false)
    expect(evaluate.mock.calls[0][0]).toBe(source + '\n;"ARITSIA_CEP_OK";')
    finish('ARITSIA_CEP_OK')
    await pending
    expect(completed).toBe(true)
    evaluate.mockImplementation((_script, done) => done('EvalScript error.'))
    await expect(execute(jsx, 2000)).rejects.toThrow('could not evaluate')
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('respects cancellation and the host execution deadline', async () => {
    dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(execute(jsx, 2000)).rejects.toThrow('cancelled')
    expect(evaluate).not.toHaveBeenCalled()
    await expect(execute(jsx, 250)).rejects.toThrow(/Timed out|disconnected|unavailable/)
    expect(evaluate).toHaveBeenCalledTimes(1)
  })

  it('does not report success after the user disconnects the panel', async () => {
    evaluate.mockImplementation(() => panel.disconnect())
    await expect(execute(jsx, 2000)).rejects.toThrow(/disconnected|unavailable/)
    expect(evaluate).toHaveBeenCalledTimes(1)
  })

  it('never evaluates unpaired, expired or replayed commands', async () => {
    const token = randomBytes(12).toString('hex')
    await openPanel(token)
    const request = randomBytes(16).toString('hex')
    const expires = Date.now() + 10000
    let prior = ''
    const sign = (nonce: string, deadline: number) =>
      createHmac('sha256', token).update(JSON.stringify(['run', request, nonce, deadline, source])).digest('hex')
    for (const attempt of ['unpaired', 'expired', 'replayed']) {
      const socket = createConnection(panel.address() as string)
      await once(socket, 'connect')
      socket.write(JSON.stringify({ request }) + '\n')
      const [data] = await once(socket, 'data')
      const { nonce } = JSON.parse(data.toString())
      const deadline = attempt === 'expired' ? Date.now() - 500 : expires
      const mac = attempt === 'replayed' ? prior : attempt === 'unpaired' ? '0'.repeat(64) : sign(nonce, deadline)
      prior = sign(nonce, expires)
      socket.write(JSON.stringify({ source, expires: deadline, mac }) + '\n')
      await once(socket, 'close')
    }
    expect(evaluate).not.toHaveBeenCalled()
  })
})
