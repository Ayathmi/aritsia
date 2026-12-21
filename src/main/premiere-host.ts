import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { dialog } from 'electron'

let pairing: Promise<string> | undefined

async function pair(): Promise<string> {
  const token = randomBytes(12).toString('hex')
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Aritsia · Premiere Pro',
    message: token.match(/.{4}/g)!.join('-'),
    detail: [
      '在 Premiere Pro 的「窗口 → 扩展 → Aritsia」输入配对码，待面板显示已连接后继续。配对允许 Aritsia 在此主机运行脚本。',
      'Enter this code in Premiere Pro under Window → Extensions → Aritsia. Continue after pairing to allow Aritsia to run scripts in this host.',
      'Installation · resources/adobe/README.md'
    ].join('\n\n'),
    buttons: ['已配对 · Continue', '取消 · Cancel'],
    defaultId: 1,
    cancelId: 1
  })
  if (response !== 0) throw new Error('Premiere Pro pairing cancelled.')
  return token
}

function transmit(source: string, token: string, timeoutMs: number): Promise<void> {
  const suffix = createHash('sha256').update(token).digest('hex').slice(0, 24)
  const endpoint = process.platform === 'win32'
    ? '\\\\.\\pipe\\aritsia-premiere-' + suffix
    : '/tmp/aritsia-premiere-' + suffix + '.sock'
  const request = randomBytes(16).toString('hex')
  const sign = (...values: unknown[]) =>
    createHmac('sha256', token).update(JSON.stringify(values)).digest('hex')

  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint)
    const expires = Date.now() + timeoutMs
    const timer = setTimeout(() => fail('Timed out waiting for Premiere Pro.'), timeoutMs)
    let nonce: string | undefined
    let buffer = ''
    function fail(message: string) {
      socket.destroy()
      reject(new Error(message))
    }
    socket.once('close', () => clearTimeout(timer))
    socket.once('end', () => {
      reject(new Error('Premiere Pro disconnected before confirming script completion.'))
    })
    socket.once('error', (err) => {
      if (!nonce) pairing = undefined
      fail('Premiere Pro panel unavailable. Open Window → Extensions → Aritsia and pair again. ' + err.message)
    })
    socket.once('connect', () => socket.write(JSON.stringify({ request }) + '\n'))
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      buffer += chunk
      if (buffer.length > 4096) return fail('Invalid Premiere Pro reply.')
      if (!buffer.endsWith('\n')) return
      let reply: { nonce?: string; ok?: boolean; proof?: string }
      try { reply = JSON.parse(buffer) } catch { return fail('Invalid Premiere Pro reply.') }
      buffer = ''
      const proof = reply?.proof
      const verify = (expected: string) => typeof proof === 'string' && /^[a-f0-9]{64}$/.test(proof) &&
        timingSafeEqual(Buffer.from(proof), Buffer.from(expected))
      if (!nonce) {
        if (typeof reply?.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(reply.nonce) ||
            !verify(sign('challenge', request, reply.nonce))) {
          pairing = undefined
          return fail('Premiere Pro panel authentication failed.')
        }
        nonce = reply.nonce
        const mac = sign('run', request, nonce, expires, source)
        socket.write(JSON.stringify({ source, expires, mac }) + '\n')
        return
      }
      if (typeof reply?.ok !== 'boolean' || !verify(sign('complete', request, nonce, reply.ok))) {
        return fail('Unauthenticated Premiere Pro completion.')
      }
      if (!reply.ok) return fail('Premiere Pro could not evaluate the submitted script.')
      socket.destroy()
      resolve()
    })
  })
}

/** Pairing is explicit and valid only for this Aritsia process. No code is sent until the panel proves possession. */
export async function executePremiereScript(jsxPath: string, timeoutMs: number): Promise<void> {
  const source = await readFile(jsxPath, 'utf8')
  pairing ??= pair().catch((error) => {
    pairing = undefined
    throw error
  })
  return transmit(source, await pairing, timeoutMs)
}
