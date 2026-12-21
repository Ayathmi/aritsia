'use strict'

const { createHash, createHmac, randomBytes, timingSafeEqual } = require('crypto')
const { chmodSync } = require('fs')
const { createServer } = require('net')

// Loaded by the panel's CEP Node context. Only the panel can supply evalScript.
exports.listen = function listen(code, evaluate) {
  const token = code.replace(/[\s-]/g, '').toLowerCase()
  if (!/^[a-f0-9]{24}$/.test(token)) throw new Error('Invalid pairing code.')
  const suffix = createHash('sha256').update(token).digest('hex').slice(0, 24)
  const endpoint = process.platform === 'win32'
    ? '\\\\.\\pipe\\aritsia-premiere-' + suffix
    : '/tmp/aritsia-premiere-' + suffix + '.sock'
  const sign = (...values) => createHmac('sha256', token).update(JSON.stringify(values)).digest('hex')
  const sockets = new Set()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.once('error', () => socket.destroy())
    socket.setEncoding('utf8')
    socket.setTimeout(30000, () => socket.destroy())
    let buffer = ''
    let request
    const nonce = randomBytes(16).toString('hex')

    function receive(chunk) {
      buffer += chunk
      if (buffer.length > (request ? 16 * 1024 * 1024 : 128)) return socket.destroy()
      if (!buffer.endsWith('\n')) return
      let frame
      try { frame = JSON.parse(buffer) } catch { return socket.destroy() }
      buffer = ''
      if (!request) {
        if (!frame || typeof frame.request !== 'string' || !/^[a-f0-9]{32}$/.test(frame.request)) return socket.destroy()
        request = frame.request
        socket.write(JSON.stringify({ nonce, proof: sign('challenge', request, nonce) }) + '\n')
        return
      }

      // Each connection authorizes exactly one script with a fresh two-sided challenge.
      socket.removeListener('data', receive)
      const { source, expires, mac } = frame || {}
      if (typeof source !== 'string' || !Number.isSafeInteger(expires) || expires <= Date.now() ||
          typeof mac !== 'string' || !/^[a-f0-9]{64}$/.test(mac) ||
          !timingSafeEqual(Buffer.from(mac), Buffer.from(sign('run', request, nonce, expires, source)))) {
        return socket.destroy()
      }

      socket.setTimeout(Math.max(1, expires - Date.now()))
      function complete(ok) {
        if (!socket.destroyed) socket.end(JSON.stringify({ ok, proof: sign('complete', request, nonce, ok) }) + '\n')
      }
      try {
        evaluate(source + '\n;"ARITSIA_CEP_OK";', (result) => complete(result === 'ARITSIA_CEP_OK'))
      } catch {
        complete(false)
      }
    }
    socket.on('data', receive)
  })
  server.disconnect = () => {
    server.close()
    for (const socket of sockets) socket.destroy()
  }
  if (process.platform !== 'win32') server.once('listening', () => chmodSync(endpoint, 0o600))
  return server.listen(endpoint)
}
